use crate::error::{Error, Result};
use portable_pty::{Child, MasterPty};
use std::io;

pub(super) struct Tree {
    child: Box<dyn Child + Send + Sync>,
    #[cfg(unix)]
    pid: u32,
    #[cfg(windows)]
    job: std::os::windows::io::OwnedHandle,
    finished: bool,
}

impl Tree {
    pub fn new(mut child: Box<dyn Child + Send + Sync>) -> Result<Self> {
        #[cfg(unix)]
        let pid = child.process_id();
        #[cfg(windows)]
        let job = child.as_raw_handle().and_then(|handle| attach(handle).ok());
        #[cfg(unix)]
        let ready = pid.is_some();
        #[cfg(windows)]
        let ready = job.is_some();
        if !ready {
            let _ = child.kill();
            let _ = child.wait();
            return Err(Error::Io);
        }
        Ok(Self {
            child,
            #[cfg(unix)]
            pid: pid.unwrap(),
            #[cfg(windows)]
            job: job.unwrap(),
            finished: false,
        })
    }

    pub fn exited(&mut self) -> io::Result<bool> {
        #[cfg(unix)]
        {
            exited(self.pid)
        }
        #[cfg(windows)]
        self.child.try_wait().map(|status| status.is_some())
    }

    pub fn finish(&mut self) {
        if self.finished {
            return;
        }
        self.finished = true;
        #[cfg(unix)]
        terminate_session(self.pid as libc::pid_t);
        #[cfg(windows)]
        {
            use std::os::windows::io::AsRawHandle;
            // SAFETY: this tree owns a valid job handle.
            unsafe {
                windows_sys::Win32::System::JobObjects::TerminateJobObject(
                    self.job.as_raw_handle(),
                    1,
                )
            };
        }
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

impl Drop for Tree {
    fn drop(&mut self) {
        self.finish();
    }
}

pub(super) fn prepare(master: &dyn MasterPty) -> Result<()> {
    #[cfg(unix)]
    {
        let fd = master.as_raw_fd().ok_or(Error::Io)?;
        // SAFETY: master owns the descriptor throughout the calls. Its duplicates share the flags.
        unsafe {
            let flags = libc::fcntl(fd, libc::F_GETFL);
            if flags == -1 || libc::fcntl(fd, libc::F_SETFL, flags | libc::O_NONBLOCK) == -1 {
                return Err(Error::Io);
            }
            #[cfg(target_os = "linux")]
            {
                let mut settings: libc::termios = std::mem::zeroed();
                if libc::tcgetattr(fd, &mut settings) == 0 {
                    settings.c_iflag |= libc::IUTF8;
                    libc::tcsetattr(fd, libc::TCSANOW, &settings);
                }
            }
        }
    }
    #[cfg(windows)]
    let _ = master;
    Ok(())
}

#[cfg(unix)]
fn exited(pid: u32) -> io::Result<bool> {
    // Leave the session leader waitable so its PID cannot be recycled before cleanup.
    // SAFETY: the buffer is initialized, writable and pid identifies our child.
    let mut info = unsafe { std::mem::zeroed::<libc::siginfo_t>() };
    loop {
        if unsafe {
            libc::waitid(
                libc::P_PID,
                pid,
                &mut info,
                libc::WEXITED | libc::WNOHANG | libc::WNOWAIT,
            )
        } == 0
        {
            return Ok(unsafe { info.si_pid() } == pid as libc::pid_t);
        }
        let error = io::Error::last_os_error();
        if error.kind() != io::ErrorKind::Interrupted {
            return Err(error);
        }
    }
}

#[cfg(unix)]
fn terminate_session(sid: libc::pid_t) {
    // SAFETY: the unreaped child owns the session ID and initial process-group ID.
    unsafe {
        libc::kill(-sid, libc::SIGKILL);
    }
    // Job-control shells create separate process groups inside the same session.
    for _ in 0..2 {
        for pid in processes() {
            // SAFETY: only positive PIDs are inspected and signalled after matching our session.
            unsafe {
                if pid > 0 && libc::getsid(pid) == sid {
                    libc::kill(pid, libc::SIGKILL);
                }
            }
        }
    }
}

#[cfg(target_os = "linux")]
fn processes() -> impl Iterator<Item = libc::pid_t> {
    std::fs::read_dir("/proc")
        .into_iter()
        .flatten()
        .filter_map(|entry| entry.ok()?.file_name().to_str()?.parse().ok())
}

#[cfg(target_os = "macos")]
fn processes() -> impl Iterator<Item = libc::pid_t> {
    // SAFETY: a null buffer requests the estimated PID count. The second call fills the array.
    unsafe {
        let capacity = libc::proc_listallpids(std::ptr::null_mut(), 0).max(0) as usize + 128;
        let mut pids = vec![0; capacity];
        let count = libc::proc_listallpids(
            pids.as_mut_ptr().cast(),
            std::mem::size_of_val(pids.as_slice()) as libc::c_int,
        );
        pids.truncate(count.max(0) as usize);
        pids.into_iter()
    }
}

#[cfg(windows)]
fn attach(
    process: std::os::windows::io::RawHandle,
) -> io::Result<std::os::windows::io::OwnedHandle> {
    use std::{
        mem::{size_of_val, zeroed},
        os::windows::io::{AsRawHandle, FromRawHandle, OwnedHandle},
        ptr::null,
    };
    use windows_sys::Win32::System::JobObjects::{
        AssignProcessToJobObject, CreateJobObjectW, JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE,
        JOBOBJECT_EXTENDED_LIMIT_INFORMATION, JobObjectExtendedLimitInformation,
        SetInformationJobObject,
    };

    // SAFETY: the new handle is owned here and the other arguments match the job info class.
    unsafe {
        let job = CreateJobObjectW(null(), null());
        if job.is_null() {
            return Err(io::Error::last_os_error());
        }
        let job = OwnedHandle::from_raw_handle(job);
        let mut limits: JOBOBJECT_EXTENDED_LIMIT_INFORMATION = zeroed();
        limits.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
        if SetInformationJobObject(
            job.as_raw_handle(),
            JobObjectExtendedLimitInformation,
            (&raw const limits).cast(),
            size_of_val(&limits) as u32,
        ) == 0
            || AssignProcessToJobObject(job.as_raw_handle(), process) == 0
        {
            return Err(io::Error::last_os_error());
        }
        Ok(job)
    }
}
