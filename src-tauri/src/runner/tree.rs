use std::{
    fs::File,
    io,
    process::{Child, Command, ExitStatus, Stdio},
};

pub(super) struct Tree {
    child: Child,
    finished: bool,
    #[cfg(windows)]
    job: std::os::windows::io::OwnedHandle,
}

impl Tree {
    pub fn spawn(command: &mut Command) -> io::Result<Self> {
        command
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());
        #[cfg(unix)]
        let child = {
            use std::os::unix::process::CommandExt;
            command.process_group(0).spawn()?
        };
        #[cfg(windows)]
        let (child, job) = platform::spawn(command)?;
        Ok(Self {
            child,
            finished: false,
            #[cfg(windows)]
            job,
        })
    }

    pub fn pid(&self) -> u32 {
        self.child.id()
    }

    pub fn pipes(&mut self) -> io::Result<(File, File)> {
        let stdout = File::from(platform::OwnedPipe::from(self.child.stdout.take().unwrap()));
        let stderr = File::from(platform::OwnedPipe::from(self.child.stderr.take().unwrap()));
        platform::prepare(&stdout)?;
        platform::prepare(&stderr)?;
        Ok((stdout, stderr))
    }

    pub fn exited(&mut self) -> io::Result<bool> {
        platform::exited(&mut self.child)
    }

    pub fn finish(&mut self) -> io::Result<ExitStatus> {
        let termination = platform::terminate(self);
        // Also cover a Unix leader that moved to another group before stopping.
        #[cfg(unix)]
        let _ = self.child.kill();
        #[cfg(windows)]
        if termination.is_err() {
            let _ = self.child.kill();
        }
        let status = self.child.wait();
        self.finished = true;
        termination.and(status)
    }
}

impl Drop for Tree {
    fn drop(&mut self) {
        if !self.finished {
            let _ = self.finish();
        }
    }
}

pub(super) use platform::read_available;

#[cfg(unix)]
mod platform {
    use super::*;
    use std::{io::Read, os::fd::AsRawFd};

    pub type OwnedPipe = std::os::fd::OwnedFd;

    pub fn prepare(file: &File) -> io::Result<()> {
        // SAFETY: the File owns a valid pipe descriptor throughout both calls.
        let result = unsafe {
            let fd = file.as_raw_fd();
            let flags = libc::fcntl(fd, libc::F_GETFL);
            if flags < 0 {
                return Err(io::Error::last_os_error());
            }
            libc::fcntl(fd, libc::F_SETFL, flags | libc::O_NONBLOCK)
        };
        if result < 0 {
            return Err(io::Error::last_os_error());
        }
        Ok(())
    }

    pub fn read_available(file: &mut File, data: &mut [u8]) -> io::Result<usize> {
        match file.read(data) {
            Err(error)
                if matches!(
                    error.kind(),
                    io::ErrorKind::WouldBlock | io::ErrorKind::Interrupted
                ) =>
            {
                Ok(0)
            }
            result => result,
        }
    }

    pub fn exited(child: &mut Child) -> io::Result<bool> {
        exited_pid(child.id())
    }

    fn exited_pid(pid: u32) -> io::Result<bool> {
        // Keep the leader waitable until the group has been signalled. Reaping
        // it first would let the OS reuse the PID (which is also our group ID).
        loop {
            // SAFETY: a zeroed siginfo_t is a valid buffer for waitid.
            let mut info = unsafe { std::mem::zeroed::<libc::siginfo_t>() };
            // SAFETY: info is writable and pid is the owned child's PID.
            let result = unsafe {
                libc::waitid(
                    libc::P_PID,
                    pid,
                    &mut info,
                    libc::WEXITED | libc::WNOHANG | libc::WNOWAIT,
                )
            };
            if result == 0 {
                // SAFETY: the buffer was initialized and waitid may have filled it.
                return Ok(unsafe { info.si_pid() } == pid as libc::pid_t);
            }
            let error = io::Error::last_os_error();
            if error.kind() != io::ErrorKind::Interrupted {
                return Err(error);
            }
        }
    }

    pub fn terminate(tree: &Tree) -> io::Result<()> {
        // SAFETY: the unreaped child owns the group ID set at spawn.
        if unsafe { libc::kill(-(tree.pid() as libc::pid_t), libc::SIGKILL) } == 0 {
            return Ok(());
        }
        let error = io::Error::last_os_error();
        if error.raw_os_error() == Some(libc::ESRCH) {
            // All remaining group members may already have exited.
            Ok(())
        } else {
            #[cfg(target_os = "macos")]
            if error.raw_os_error() == Some(libc::EPERM) && only_exited_leader_remains(tree.pid()) {
                return Ok(());
            }
            Err(error)
        }
    }

    #[cfg(target_os = "macos")]
    fn only_exited_leader_remains(pid: u32) -> bool {
        // Darwin can report EPERM for a group that contains only a zombie.
        // Confirm that the owned leader is waitable and no other PID remains.
        if !matches!(exited_pid(pid), Ok(true)) {
            return false;
        }
        let mut members = [0 as libc::pid_t; 2];
        // SAFETY: members is writable and the length is expressed in bytes.
        let count = unsafe {
            libc::proc_listpgrppids(
                pid as libc::pid_t,
                members.as_mut_ptr().cast(),
                std::mem::size_of_val(&members) as libc::c_int,
            )
        };
        count == 1 && members[0] == pid as libc::pid_t
    }
}

#[cfg(windows)]
mod platform {
    use super::*;
    use std::{
        io::Read,
        mem::{size_of, size_of_val, zeroed},
        os::windows::{
            io::{AsRawHandle, FromRawHandle, OwnedHandle},
            process::CommandExt,
        },
        ptr::{null, null_mut},
    };
    use windows_sys::Win32::{
        Foundation::{ERROR_BROKEN_PIPE, HANDLE, INVALID_HANDLE_VALUE},
        System::{
            Diagnostics::ToolHelp::{
                CreateToolhelp32Snapshot, TH32CS_SNAPTHREAD, THREADENTRY32, Thread32First,
                Thread32Next,
            },
            JobObjects::{
                AssignProcessToJobObject, CreateJobObjectW, JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE,
                JOBOBJECT_EXTENDED_LIMIT_INFORMATION, JobObjectExtendedLimitInformation,
                SetInformationJobObject, TerminateJobObject,
            },
            Pipes::PeekNamedPipe,
            Threading::{
                CREATE_NO_WINDOW, CREATE_SUSPENDED, OpenThread, ResumeThread, THREAD_SUSPEND_RESUME,
            },
        },
    };

    pub type OwnedPipe = OwnedHandle;

    fn owned(handle: HANDLE) -> io::Result<OwnedHandle> {
        if handle.is_null() || handle == INVALID_HANDLE_VALUE {
            return Err(io::Error::last_os_error());
        }
        // SAFETY: the Win32 call returned a new handle and ownership is transferred.
        Ok(unsafe { OwnedHandle::from_raw_handle(handle) })
    }

    fn check(result: i32) -> io::Result<()> {
        if result == 0 {
            Err(io::Error::last_os_error())
        } else {
            Ok(())
        }
    }

    fn resume(pid: u32) -> io::Result<()> {
        // SAFETY: the snapshot is owned. Each call receives a valid, sized entry.
        unsafe {
            let snapshot = owned(CreateToolhelp32Snapshot(TH32CS_SNAPTHREAD, 0))?;
            let mut entry: THREADENTRY32 = zeroed();
            entry.dwSize = size_of::<THREADENTRY32>() as u32;
            let mut result = Thread32First(snapshot.as_raw_handle(), &mut entry);
            while result != 0 {
                if entry.th32OwnerProcessID == pid {
                    let thread = owned(OpenThread(THREAD_SUSPEND_RESUME, 0, entry.th32ThreadID))?;
                    return if ResumeThread(thread.as_raw_handle()) == u32::MAX {
                        Err(io::Error::last_os_error())
                    } else {
                        Ok(())
                    };
                }
                entry.dwSize = size_of::<THREADENTRY32>() as u32;
                result = Thread32Next(snapshot.as_raw_handle(), &mut entry);
            }
            Err(io::Error::last_os_error())
        }
    }

    pub fn spawn(command: &mut Command) -> io::Result<(Child, OwnedHandle)> {
        // SAFETY: handles are owned and the job information matches the class and size.
        unsafe {
            let job = owned(CreateJobObjectW(null(), null()))?;
            let mut limits: JOBOBJECT_EXTENDED_LIMIT_INFORMATION = zeroed();
            limits.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
            check(SetInformationJobObject(
                job.as_raw_handle(),
                JobObjectExtendedLimitInformation,
                (&limits as *const JOBOBJECT_EXTENDED_LIMIT_INFORMATION).cast(),
                size_of_val(&limits) as u32,
            ))?;
            // Assign the process before its initial thread can launch descendants.
            let mut child = command
                .creation_flags(CREATE_NO_WINDOW | CREATE_SUSPENDED)
                .spawn()?;
            let result = check(AssignProcessToJobObject(
                job.as_raw_handle(),
                child.as_raw_handle(),
            ))
            .and_then(|()| resume(child.id()));
            if let Err(error) = result {
                let _ = child.kill();
                let _ = child.wait();
                return Err(error);
            }
            Ok((child, job))
        }
    }

    pub fn prepare(_file: &File) -> io::Result<()> {
        Ok(())
    }

    pub fn read_available(file: &mut File, data: &mut [u8]) -> io::Result<usize> {
        let mut available = 0;
        // SAFETY: file is the sole reader of a valid pipe, and available is writable.
        let result = unsafe {
            PeekNamedPipe(
                file.as_raw_handle(),
                null_mut(),
                0,
                null_mut(),
                &mut available,
                null_mut(),
            )
        };
        if result == 0 {
            let error = io::Error::last_os_error();
            return if error.raw_os_error() == Some(ERROR_BROKEN_PIPE as i32) {
                Ok(0)
            } else {
                Err(error)
            };
        }
        let length = data.len().min(available as usize);
        if length == 0 {
            return Ok(0);
        }
        file.read(&mut data[..length])
    }

    pub fn exited(child: &mut Child) -> io::Result<bool> {
        Ok(child.try_wait()?.is_some())
    }

    pub fn terminate(tree: &Tree) -> io::Result<()> {
        // SAFETY: the tree owns the job handle.
        check(unsafe { TerminateJobObject(tree.job.as_raw_handle(), 1) })
    }
}
