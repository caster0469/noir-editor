mod port;
mod tree;

pub use port::{PortProcessInfo, check_port_in_use, kill_port_process};

use crate::{
    environment,
    error::{Error, Result},
    project_detection::{self, CommandKind, PackageManager},
    scope::Scope,
};
use serde::{Deserialize, Serialize};
use std::{
    collections::{BTreeMap, VecDeque},
    fs::File,
    io,
    path::{Path, PathBuf},
    process::Command,
    sync::{
        Arc, Mutex,
        atomic::{AtomicBool, AtomicU64, Ordering},
    },
    thread::{self, JoinHandle},
    time::{Duration, Instant},
};
use tokio::sync::{Semaphore, watch};
use tree::Tree;

const CHUNK_BYTES: usize = 4096;
const LOG_CHUNKS: usize = 64;
const PROCESS_LIMIT: usize = 16;
const POLL_INTERVAL: Duration = Duration::from_millis(10);
const MAX_POLL_INTERVAL: Duration = Duration::from_millis(80);
static NEXT_ID: AtomicU64 = AtomicU64::new(1);

#[derive(Deserialize)]
#[serde(tag = "operation", rename_all = "camelCase", deny_unknown_fields)]
pub enum Request {
    Run {
        script: Option<RunScript>,
        port: Option<u16>,
    },
    Build {},
    Test {},
    Install {},
    Stop { id: u64 },
    Restart { id: u64 },
    Status { id: u64 },
    Output { id: u64, cursor: u64 },
}

#[derive(Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum RunScript {
    Tauri,
    Dev,
    Start,
}

impl RunScript {
    pub fn name(&self) -> &'static str {
        match self {
            Self::Tauri => "tauri",
            Self::Dev => "dev",
            Self::Start => "start",
        }
    }
}

#[derive(Serialize)]
#[serde(tag = "type", content = "value", rename_all = "camelCase")]
pub enum Response {
    Status(Status),
    Output(Output),
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
enum State {
    Running,
    Stopping,
    Exited,
    Stopped,
    Failed,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Status {
    id: u64,
    pid: u32,
    action: CommandKind,
    state: State,
    exit_code: Option<i32>,
    elapsed_ms: u64,
}

#[derive(Clone, Copy, PartialEq, Eq, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
enum Stream {
    Stdout,
    Stderr,
}

#[derive(Clone, Serialize)]
struct Chunk {
    stream: Stream,
    bytes: Vec<u8>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Output {
    status: Status,
    chunks: Vec<Chunk>,
    next_cursor: u64,
    truncated: bool,
    has_more: bool,
}

#[derive(Debug, PartialEq, Eq)]
pub struct Plan {
    root: PathBuf,
    action: CommandKind,
    command: project_detection::Command,
    manifest_digest: [u8; 32],
    port: Option<u16>,
}

impl Plan {
    #[cfg(test)]
    pub fn detect(scope: &Scope, action: CommandKind) -> Result<Self> {
        Self::detect_run(scope, action, None, None)
    }

    #[cfg(test)]
    pub fn detect_script(scope: &Scope, action: CommandKind, script: Option<&str>) -> Result<Self> {
        Self::detect_run(scope, action, script, None)
    }

    pub fn detect_run(
        scope: &Scope,
        action: CommandKind,
        script: Option<&str>,
        port: Option<u16>,
    ) -> Result<Self> {
        if port == Some(0) || (port.is_some() && action != CommandKind::Run) {
            return Err(Error::Invalid);
        }
        let root = scope.root.as_ref().ok_or(Error::Outside)?;
        let (command, manifest_digest) = project_detection::detect(scope, root)?
            .into_command_with_port(action, script, port)
            .ok_or(Error::Unsupported)?;
        if port.is_some() && command.is_tauri() {
            return Err(Error::Invalid);
        }
        Ok(Self {
            root: root.clone(),
            action,
            command,
            manifest_digest,
            port,
        })
    }

    pub fn root(&self) -> &Path {
        &self.root
    }

    pub fn program(&self) -> PackageManager {
        self.command.program
    }

    pub fn script(&self) -> &str {
        self.command.script_name().unwrap_or("")
    }

    pub fn port(&self) -> Option<u16> {
        self.port
    }

    pub fn args_display(&self) -> String {
        self.command.args.join(" ")
    }

    fn command(&self) -> Result<Command> {
        let mut command =
            environment::project_command(self.program().tool()).ok_or(Error::Missing)?;
        command.current_dir(&self.root).args(&self.command.args);
        if let Some(port) = self.port
            && !self.command.is_tauri()
        {
            command.env("PORT", port.to_string());
        }
        Ok(command)
    }
}

#[derive(Default)]
pub struct Runner(Mutex<Registry>);

#[derive(Default)]
struct Registry {
    closed: bool,
    entries: BTreeMap<u64, Arc<Process>>,
}

impl Runner {
    pub fn launch(
        &self,
        action: CommandKind,
        restart: Option<u64>,
        detect: impl Fn(CommandKind) -> Result<Plan>,
        confirm: impl FnOnce(&Plan) -> bool,
    ) -> Result<Status> {
        let plan = detect(action)?;
        if let Some(id) = restart
            && self.process(id)?.root != plan.root
        {
            return Err(Error::Outside);
        }
        if !confirm(&plan) {
            return Err(Error::Access);
        }
        self.start(plan, restart, Plan::command)
    }

    pub fn launch_command(&self, action: CommandKind, command: Command) -> Result<Status> {
        let mut registry = self.0.lock().map_err(|_| Error::Io)?;
        if registry.closed {
            return Err(Error::Access);
        }
        let replace = if registry.entries.len() == PROCESS_LIMIT {
            Some(
                registry
                    .entries
                    .iter()
                    .find_map(|(&id, process)| process.snapshot().finished.is_some().then_some(id))
                    .ok_or(Error::TooLarge)?,
            )
        } else {
            None
        };
        let process =
            Process::spawn_command(PathBuf::new(), action, String::new(), None, false, command)?;
        if let Some(id) = replace {
            registry.entries.remove(&id);
        }
        let status = process.status();
        registry.entries.insert(process.id, process);
        Ok(status)
    }

    fn start(
        &self,
        plan: Plan,
        restart: Option<u64>,
        command: impl FnOnce(&Plan) -> Result<Command>,
    ) -> Result<Status> {
        let mut registry = self.0.lock().map_err(|_| Error::Io)?;
        if registry.closed {
            return Err(Error::Access);
        }
        let scope = Scope::with_root(Some(plan.root.clone()));
        let script_filter = (plan.action != CommandKind::Install).then(|| plan.script());
        if Plan::detect_run(&scope, plan.action, script_filter, plan.port)? != plan {
            return Err(Error::Conflict);
        }
        let command = command(&plan)?;
        let replace = if let Some(id) = restart {
            let old = registry.entries.get(&id).ok_or(Error::Missing)?;
            old.request_stop();
            old.join()?;
            if old.status().state == State::Failed {
                return Err(Error::Io);
            }
            // Stopping the old tree can take time, so validate again before spawning.
            if Plan::detect_run(&scope, plan.action, script_filter, plan.port)? != plan {
                return Err(Error::Conflict);
            }
            Some(id)
        } else if registry.entries.len() == PROCESS_LIMIT {
            Some(
                registry
                    .entries
                    .iter()
                    .find_map(|(&id, process)| process.snapshot().finished.is_some().then_some(id))
                    .ok_or(Error::TooLarge)?,
            )
        } else {
            None
        };
        let process = Process::spawn(plan, command)?;
        if let Some(id) = replace {
            registry.entries.remove(&id);
        }
        let status = process.status();
        registry.entries.insert(process.id, process);
        Ok(status)
    }

    pub fn process(&self, id: u64) -> Result<Arc<Process>> {
        let registry = self.0.lock().map_err(|_| Error::Io)?;
        if registry.closed {
            return Err(Error::Access);
        }
        registry.entries.get(&id).cloned().ok_or(Error::Missing)
    }

    pub fn shutdown(&self) {
        let entries = {
            let mut registry = self.0.lock().unwrap_or_else(|error| error.into_inner());
            registry.closed = true;
            std::mem::take(&mut registry.entries)
        };
        for process in entries.values() {
            process.request_stop();
        }
        for process in entries.values() {
            if process.join().is_err() || process.status().state == State::Failed {
                tracing::warn!(id = process.id, "Could not cleanly reap a project process");
            }
        }
    }
}

impl Drop for Runner {
    fn drop(&mut self) {
        self.shutdown();
    }
}

pub struct Process {
    id: u64,
    pid: u32,
    root: PathBuf,
    pub action: CommandKind,
    pub script: String,
    pub port: Option<u16>,
    desktop_app: bool,
    started: Instant,
    stop: AtomicBool,
    snapshot: Mutex<Snapshot>,
    updates: watch::Sender<()>,
    reader: Semaphore,
    worker: Mutex<Option<JoinHandle<()>>>,
}

#[derive(Default)]
struct Snapshot {
    log: VecDeque<Chunk>,
    cursor: u64,
    finished: Option<Finished>,
}

struct Finished {
    state: State,
    exit_code: Option<i32>,
    elapsed_ms: u64,
}

impl Snapshot {
    fn push(&mut self, stream: Stream, bytes: &[u8]) {
        if self.log.len() == LOG_CHUNKS {
            self.log.pop_front();
        }
        self.log.push_back(Chunk {
            stream,
            bytes: bytes.to_vec(),
        });
        self.cursor += 1;
    }
}

fn is_npm_env_key(key: &std::ffi::OsStr) -> bool {
    let lower = key.to_string_lossy().to_ascii_lowercase();
    lower.starts_with("npm_config_")
        || lower.starts_with("npm_lifecycle_")
        || lower.starts_with("npm_package_")
        || matches!(
            lower.as_str(),
            "npm_execpath"
                | "npm_command"
                | "npm_node_execpath"
                | "pnpm_script_src_dir"
                | "init_cwd"
        )
}

fn clean_npm_env(command: &mut Command) {
    for (key, _) in std::env::vars_os() {
        if is_npm_env_key(&key) {
            command.env_remove(key);
        }
    }
}

impl Process {
    fn spawn(plan: Plan, command: Command) -> Result<Arc<Self>> {
        let script = plan.script().to_owned();
        let desktop_app = plan.command.is_tauri();
        Self::spawn_command(
            plan.root,
            plan.action,
            script,
            plan.port,
            desktop_app,
            command,
        )
    }

    fn spawn_command(
        root: PathBuf,
        action: CommandKind,
        script: String,
        port: Option<u16>,
        desktop_app: bool,
        mut command: Command,
    ) -> Result<Arc<Self>> {
        clean_npm_env(&mut command);
        let mut tree = Tree::spawn(&mut command)?;
        let mut pipes = tree.pipes()?;
        let process = Arc::new(Self {
            id: NEXT_ID.fetch_add(1, Ordering::Relaxed),
            pid: tree.pid(),
            script,
            port,
            desktop_app,
            root,
            action,
            started: Instant::now(),
            stop: AtomicBool::new(false),
            snapshot: Mutex::default(),
            updates: watch::Sender::new(()),
            reader: Semaphore::new(1),
            worker: Mutex::default(),
        });
        let managed = Arc::clone(&process);
        *process.worker.lock().map_err(|_| Error::Io)? = Some(
            thread::Builder::new()
                .name("noir-process".into())
                .spawn(move || managed.supervise(&mut tree, &mut pipes))?,
        );
        Ok(process)
    }

    fn snapshot(&self) -> std::sync::MutexGuard<'_, Snapshot> {
        self.snapshot
            .lock()
            .unwrap_or_else(|error| error.into_inner())
    }

    pub fn status(&self) -> Status {
        self.status_from(&self.snapshot())
    }

    fn elapsed_ms(&self) -> u64 {
        self.started.elapsed().as_millis() as u64
    }

    fn status_from(&self, snapshot: &Snapshot) -> Status {
        let (state, exit_code, elapsed_ms) = match &snapshot.finished {
            Some(finished) => (finished.state, finished.exit_code, finished.elapsed_ms),
            None => (
                if self.stop.load(Ordering::Acquire) {
                    State::Stopping
                } else {
                    State::Running
                },
                None,
                self.elapsed_ms(),
            ),
        };
        Status {
            id: self.id,
            pid: self.pid,
            action: self.action,
            state,
            exit_code,
            elapsed_ms,
        }
    }

    fn request_stop(&self) {
        self.stop.store(true, Ordering::Release);
        if let Ok(worker) = self.worker.lock()
            && let Some(worker) = worker.as_ref()
        {
            worker.thread().unpark();
        }
    }

    fn join(&self) -> Result<()> {
        let mut worker = self.worker.lock().map_err(|_| Error::Io)?;
        if let Some(worker) = worker.take() {
            worker.join().map_err(|_| Error::Io)?;
        }
        Ok(())
    }

    pub fn stop(&self) -> Result<Status> {
        self.request_stop();
        self.join()?;
        Ok(self.status())
    }

    // A cursor-based long poll bounds both retained and in-flight output.
    pub async fn output(&self, cursor: u64) -> Result<Output> {
        let _reader = self.reader.try_acquire().map_err(|_| Error::Conflict)?;
        let mut updates = self.updates.subscribe();
        let _ = tokio::time::timeout(
            Duration::from_secs(10),
            updates.wait_for(|()| {
                let snapshot = self.snapshot();
                cursor != snapshot.cursor || snapshot.finished.is_some()
            }),
        )
        .await;
        let snapshot = self.snapshot();
        if cursor > snapshot.cursor {
            return Err(Error::Invalid);
        }
        let oldest = snapshot.cursor - snapshot.log.len() as u64;
        let first = cursor.max(oldest);
        let chunks: Vec<_> = snapshot
            .log
            .iter()
            .skip((first - oldest) as usize)
            .take(8)
            .cloned()
            .collect();
        let next_cursor = first + chunks.len() as u64;
        Ok(Output {
            status: self.status_from(&snapshot),
            next_cursor,
            truncated: cursor < oldest,
            has_more: next_cursor < snapshot.cursor,
            chunks,
        })
    }

    fn drain(&self, pipes: &mut (File, File)) -> io::Result<bool> {
        let mut buffer = [0; CHUNK_BYTES];
        let mut read = false;
        for (stream, file) in [
            (Stream::Stdout, &mut pipes.0),
            (Stream::Stderr, &mut pipes.1),
        ] {
            let count = tree::read_available(file, &mut buffer)?;
            if count != 0 {
                self.snapshot().push(stream, &buffer[..count]);
                read = true;
            }
        }
        if read {
            self.updates.send_replace(());
        }
        Ok(read)
    }

    fn supervise(&self, tree: &mut Tree, pipes: &mut (File, File)) {
        let outcome = self.watch_process(tree, pipes);
        let elapsed_ms = self.elapsed_ms();
        let status = tree.finish();
        let deadline = Instant::now() + Duration::from_millis(100);
        let drain_result = loop {
            match self.drain(pipes) {
                Ok(true) if Instant::now() < deadline => {}
                result => break result,
            }
        };
        let state = match (outcome, status.as_ref(), drain_result) {
            (Ok(true), Ok(_), Ok(_)) => State::Stopped,
            (Ok(false), Ok(_), Ok(_)) => State::Exited,
            _ => State::Failed,
        };
        self.snapshot().finished = Some(Finished {
            state,
            exit_code: status.ok().and_then(|status| status.code()),
            elapsed_ms,
        });
        self.updates.send_replace(());
    }

    fn watch_process(&self, tree: &mut Tree, pipes: &mut (File, File)) -> io::Result<bool> {
        let mut delay = POLL_INTERVAL;
        loop {
            if tree.exited()? {
                return Ok(false);
            }
            if self.stop.load(Ordering::Acquire) {
                return Ok(true);
            }
            if self.drain(pipes)? {
                delay = POLL_INTERVAL;
            } else {
                thread::park_timeout(delay);
                delay = (delay * 2).min(MAX_POLL_INTERVAL);
            }
        }
    }
}

// Only explicit user actions may pass a validated local URL to the OS.
pub fn local_url(input: &str) -> Result<tauri::Url> {
    if input.len() > 4096 || input.chars().any(|c| c.is_control() || c.is_whitespace()) {
        return Err(Error::Invalid);
    }
    let url = tauri::Url::parse(input).map_err(|_| Error::Invalid)?;
    if !matches!(url.scheme(), "http" | "https")
        || !url.username().is_empty()
        || url.password().is_some()
        || !match url.host() {
            Some(url::Host::Domain(host)) => host == "localhost",
            Some(url::Host::Ipv4(address)) => address.is_loopback(),
            Some(url::Host::Ipv6(address)) => address.is_loopback(),
            None => false,
        }
    {
        return Err(Error::Invalid);
    }
    Ok(url)
}

impl Process {
    pub async fn wait_until_inactive(&self) {
        let mut updates = self.updates.subscribe();
        let _ = updates.wait_for(|()| !self.can_open_url()).await;
    }

    pub fn can_open_url(&self) -> bool {
        self.action == CommandKind::Run
            && !self.desktop_app
            && self.status().state == State::Running
    }
}

#[cfg(test)]
mod tests;
