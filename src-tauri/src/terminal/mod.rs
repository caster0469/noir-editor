mod shell;
mod tree;

use crate::error::{Error, Result};
use portable_pty::{MasterPty, PtySize, native_pty_system};
use serde::{Deserialize, Serialize};
pub(crate) use shell::{Shell, available};
use std::{
    collections::{HashMap, VecDeque},
    io::{self, Read, Write},
    path::Path,
    sync::{
        Arc, Mutex, MutexGuard,
        atomic::{AtomicBool, Ordering},
        mpsc::{self, RecvTimeoutError, SyncSender, TrySendError},
    },
    thread::{self, JoinHandle},
    time::Duration,
};
use tokio::sync::{Mutex as AsyncMutex, watch};
use tree::Tree;

const MAX_SESSIONS: usize = 8;
const IO_CHUNK: usize = 8 * 1024;
const OUTPUT_CAPACITY: usize = 256 * 1024;
const IDLE: Duration = Duration::from_millis(12);
const SUPERVISOR_IDLE: Duration = Duration::from_millis(100);

#[derive(Clone, Copy, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Size {
    cols: u16,
    rows: u16,
}

impl Size {
    fn pty(self) -> Result<PtySize> {
        if !(2..=500).contains(&self.cols) || !(1..=300).contains(&self.rows) {
            return Err(Error::Invalid);
        }
        Ok(PtySize {
            cols: self.cols,
            rows: self.rows,
            pixel_width: 0,
            pixel_height: 0,
        })
    }
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Open {
    pub shell: Option<Shell>,
    pub size: Size,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Resize {
    pub id: u64,
    pub size: Size,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Input {
    pub id: u64,
    pub bytes: Vec<u8>,
}

#[derive(Debug, Serialize)]
pub struct Started {
    id: u64,
    shell: Shell,
}

#[derive(Debug, Serialize)]
pub struct Output {
    bytes: Vec<u8>,
    dropped: bool,
    ended: bool,
}

#[derive(Default)]
struct OutputBuffer {
    bytes: VecDeque<u8>,
    dropped: bool,
    reader_done: bool,
}

impl OutputBuffer {
    fn append(&mut self, chunk: &[u8]) {
        let excess = (self.bytes.len() + chunk.len()).saturating_sub(OUTPUT_CAPACITY);
        if excess > 0 {
            self.bytes.drain(..excess);
            self.dropped = true;
        }
        self.bytes.extend(chunk);
    }
}

#[derive(Default)]
struct Shared {
    stop: AtomicBool,
    finished: AtomicBool,
    output: Mutex<OutputBuffer>,
    resize: Mutex<Option<PtySize>>,
    updates: watch::Sender<()>,
    reader: AsyncMutex<()>,
}

impl Shared {
    fn ended(&self, buffer: &OutputBuffer) -> bool {
        buffer.bytes.is_empty() && buffer.reader_done && self.finished.load(Ordering::Acquire)
    }

    fn read(&self) -> Output {
        let mut buffer = lock(&self.output);
        let length = buffer.bytes.len().min(IO_CHUNK * 4);
        let bytes = buffer.bytes.drain(..length).collect();
        Output {
            bytes,
            dropped: std::mem::take(&mut buffer.dropped),
            ended: self.ended(&buffer),
        }
    }

    async fn wait_output(&self) -> Result<Output> {
        let _reader = self.reader.try_lock().map_err(|_| Error::Conflict)?;
        let mut updates = self.updates.subscribe();
        let _ = tokio::time::timeout(
            Duration::from_secs(10),
            updates.wait_for(|()| {
                let buffer = lock(&self.output);
                self.stop.load(Ordering::Acquire) || !buffer.bytes.is_empty() || self.ended(&buffer)
            }),
        )
        .await;
        if self.stop.load(Ordering::Acquire) {
            return Err(Error::Missing);
        }
        Ok(self.read())
    }
}

struct Terminal {
    shared: Arc<Shared>,
    input: SyncSender<Vec<u8>>,
    worker: JoinHandle<()>,
}

impl Terminal {
    fn start(size: PtySize, command: portable_pty::CommandBuilder) -> Result<Self> {
        let pair = native_pty_system().openpty(size).map_err(|_| Error::Io)?;
        tree::prepare(&*pair.master)?;
        let reader = pair.master.try_clone_reader().map_err(|_| Error::Io)?;
        let mut writer = pair.master.take_writer().map_err(|_| Error::Io)?;
        let shared = Arc::new(Shared::default());
        let (input, incoming) = mpsc::sync_channel::<Vec<u8>>(8);
        let reading = thread::Builder::new()
            .name("terminal-output".into())
            .spawn({
                let shared = Arc::clone(&shared);
                move || read_output(reader, &shared)
            })
            .map_err(|_| Error::Io)?;
        let writing = thread::Builder::new()
            .name("terminal-input".into())
            .spawn({
                let shared = Arc::clone(&shared);
                move || {
                    while !shared.stop.load(Ordering::Acquire)
                        && !shared.finished.load(Ordering::Acquire)
                    {
                        match incoming.recv_timeout(SUPERVISOR_IDLE) {
                            Ok(bytes) => {
                                if send_input(&mut *writer, &bytes, &shared).is_err() {
                                    break;
                                }
                            }
                            Err(RecvTimeoutError::Timeout) => {}
                            Err(RecvTimeoutError::Disconnected) => break,
                        }
                    }
                }
            })
            .map_err(|_| Error::Io)?;
        let child = pair.slave.spawn_command(command).map_err(|_| Error::Io);
        drop(pair.slave);
        let tree = match child.and_then(Tree::new) {
            Ok(tree) => tree,
            Err(error) => {
                shared.stop.store(true, Ordering::Release);
                drop(input);
                drop(pair.master);
                let _ = reading.join();
                let _ = writing.join();
                return Err(error);
            }
        };

        let worker = thread::Builder::new()
            .name("terminal-session".into())
            .spawn({
                let shared = Arc::clone(&shared);
                move || {
                    supervise(tree, &*pair.master, &shared);
                    drop(pair.master);
                    let _ = reading.join();
                    let _ = writing.join();
                }
            })
            .map_err(|_| Error::Io)?;

        Ok(Self {
            shared,
            input,
            worker,
        })
    }

    fn request_stop(&self) {
        self.shared.stop.store(true, Ordering::Release);
        self.shared.updates.send_replace(());
        self.worker.thread().unpark();
    }
}

fn supervise(mut tree: Tree, master: &dyn MasterPty, shared: &Shared) {
    while !shared.stop.load(Ordering::Acquire) && matches!(tree.exited(), Ok(false)) {
        if let Some(size) = lock(&shared.resize).take()
            && master.resize(size).is_err()
        {
            break;
        }
        thread::park_timeout(SUPERVISOR_IDLE);
    }
    tree.finish();
    shared.finished.store(true, Ordering::Release);
    shared.updates.send_replace(());
}

fn read_output(mut reader: Box<dyn Read + Send>, shared: &Shared) {
    let mut buffer = [0; IO_CHUNK];
    loop {
        // On Windows the reader must drain the pipe while ClosePseudoConsole runs.
        #[cfg(unix)]
        if shared.stop.load(Ordering::Acquire) {
            break;
        }
        match reader.read(&mut buffer) {
            Ok(0) => break,
            Ok(count) => {
                if !shared.stop.load(Ordering::Acquire) {
                    lock(&shared.output).append(&buffer[..count]);
                    shared.updates.send_replace(());
                }
            }
            Err(error) if error.kind() == io::ErrorKind::Interrupted => {}
            Err(error) if error.kind() == io::ErrorKind::WouldBlock => {
                if shared.finished.load(Ordering::Acquire) {
                    break;
                }
                thread::sleep(IDLE);
            }
            Err(_) => break,
        }
    }
    lock(&shared.output).reader_done = true;
    shared.updates.send_replace(());
}

fn send_input(writer: &mut dyn Write, mut bytes: &[u8], shared: &Shared) -> io::Result<()> {
    while !bytes.is_empty()
        && !shared.stop.load(Ordering::Acquire)
        && !shared.finished.load(Ordering::Acquire)
    {
        match writer.write(bytes) {
            Ok(0) => return Err(io::ErrorKind::WriteZero.into()),
            Ok(count) => bytes = &bytes[count..],
            Err(error) if error.kind() == io::ErrorKind::Interrupted => {}
            Err(error) if error.kind() == io::ErrorKind::WouldBlock => thread::sleep(IDLE),
            Err(error) => return Err(error),
        }
    }
    Ok(())
}

#[derive(Default)]
pub struct Terminals(Mutex<Sessions>);

#[derive(Default)]
struct Sessions {
    closed: bool,
    next: u64,
    terminals: HashMap<u64, Terminal>,
}

fn lock<T>(value: &Mutex<T>) -> MutexGuard<'_, T> {
    value.lock().unwrap_or_else(|error| error.into_inner())
}

impl Terminals {
    pub fn open(&self, root: &Path, request: Open) -> Result<Started> {
        let size = request.size.pty()?;
        let mut sessions = lock(&self.0);
        if sessions.closed {
            return Err(Error::Access);
        }
        if sessions.terminals.len() >= MAX_SESSIONS {
            return Err(Error::TooLarge);
        }
        let (shell, command) = shell::command(root, request.shell).ok_or(Error::Unsupported)?;
        let terminal = Terminal::start(size, command)?;
        sessions.next += 1;
        let id = sessions.next;
        sessions.terminals.insert(id, terminal);
        Ok(Started { id, shell })
    }

    pub fn write(&self, request: Input) -> Result<()> {
        if request.bytes.is_empty() || request.bytes.len() > IO_CHUNK {
            return Err(Error::Invalid);
        }
        let sessions = lock(&self.0);
        let terminal = sessions.terminals.get(&request.id).ok_or(Error::Missing)?;
        if terminal.shared.finished.load(Ordering::Acquire) {
            return Err(Error::Missing);
        }
        terminal
            .input
            .try_send(request.bytes)
            .map_err(|error| match error {
                TrySendError::Full(_) => Error::TooLarge,
                TrySendError::Disconnected(_) => Error::Io,
            })
    }

    pub fn resize(&self, request: Resize) -> Result<()> {
        let size = request.size.pty()?;
        let sessions = lock(&self.0);
        let terminal = sessions.terminals.get(&request.id).ok_or(Error::Missing)?;
        *lock(&terminal.shared.resize) = Some(size);
        terminal.worker.thread().unpark();
        Ok(())
    }

    fn session(&self, id: u64) -> Result<Arc<Shared>> {
        let sessions = lock(&self.0);
        let terminal = sessions.terminals.get(&id).ok_or(Error::Missing)?;
        Ok(Arc::clone(&terminal.shared))
    }

    pub fn reader(&self, id: u64) -> Result<impl Future<Output = Result<Output>> + use<>> {
        let shared = self.session(id)?;
        Ok(async move { shared.wait_output().await })
    }

    pub fn close(&self, id: u64) -> Result<()> {
        // Keep the session registered until cleanup completes so shutdown also waits for it.
        let mut sessions = lock(&self.0);
        let terminal = sessions.terminals.remove(&id).ok_or(Error::Missing)?;
        terminal.request_stop();
        drop(terminal.input);
        terminal.worker.join().map_err(|_| Error::Io)
    }

    pub fn shutdown(&self) {
        let mut sessions = lock(&self.0);
        sessions.closed = true;
        let terminals = std::mem::take(&mut sessions.terminals);
        for terminal in terminals.values() {
            terminal.request_stop();
        }
        for terminal in terminals.into_values() {
            drop(terminal.input);
            let _ = terminal.worker.join();
        }
    }
}

impl Drop for Terminals {
    fn drop(&mut self) {
        self.shutdown();
    }
}

#[cfg(test)]
mod tests;
