use crate::{
    error::{Error, Result},
    files::temporary,
    scope::{Scope, is_link},
};
use notify::{Event, RecommendedWatcher, RecursiveMode, Watcher};
use std::{
    collections::HashSet,
    fs,
    path::{Path, PathBuf},
    sync::{
        Arc, Mutex,
        mpsc::{RecvTimeoutError, SyncSender, sync_channel},
    },
    thread,
    time::{Duration, Instant},
};

const DEBOUNCE: Duration = Duration::from_millis(90);

#[derive(Clone, Default)]
struct Paths {
    directories: HashSet<PathBuf>,
    files: HashSet<PathBuf>,
}

impl Paths {
    fn includes(&self, path: &Path) -> bool {
        self.files.contains(path)
            || self.directories.contains(path)
            || path
                .parent()
                .is_some_and(|parent| self.directories.contains(parent))
                && !path
                    .file_name()
                    .and_then(|name| name.to_str())
                    .is_some_and(temporary)
    }
}

type Pending = (HashSet<PathBuf>, bool);

pub struct WorkspaceWatcher {
    watched: HashSet<PathBuf>,
    paths: Arc<Mutex<Paths>>,
    pending: Arc<Mutex<Pending>>,
    wake: SyncSender<()>,
    watcher: RecommendedWatcher,
}

impl WorkspaceWatcher {
    pub fn new(
        emit: impl Fn(Vec<PathBuf>) + Send + 'static,
        failed: impl Fn() + Send + 'static,
    ) -> Result<Self> {
        let (wake, input) = sync_channel::<()>(1);
        let paths = Arc::new(Mutex::new(Paths::default()));
        let pending = Arc::new(Mutex::new(Pending::default()));
        let callback_paths = paths.clone();
        let callback_pending = pending.clone();
        let callback_wake = wake.clone();
        let watcher = notify::recommended_watcher(move |event: notify::Result<Event>| {
            let Ok(paths) = callback_paths.lock() else {
                return;
            };
            let Ok(mut pending) = callback_pending.lock() else {
                return;
            };
            match event {
                Ok(event) if !event.kind.is_access() => {
                    for path in event.paths {
                        if paths.includes(&path) {
                            if path.to_str().is_some() && pending.0.len() < 4096 {
                                pending.0.insert(path);
                            } else {
                                pending.1 = true;
                            }
                        }
                    }
                }
                Err(_) => pending.1 = true,
                _ => {}
            }
            if !pending.0.is_empty() || pending.1 {
                let _ = callback_wake.try_send(());
            }
        })
        .map_err(|_| Error::Io)?;

        let thread_pending = pending.clone();
        let thread_paths = paths.clone();
        thread::Builder::new()
            .name("noir-file-events".into())
            .spawn(move || {
                while input.recv().is_ok() {
                    let end = Instant::now() + DEBOUNCE;
                    loop {
                        match input.recv_timeout(end.saturating_duration_since(Instant::now())) {
                            Ok(()) if Instant::now() < end => {}
                            Err(RecvTimeoutError::Disconnected) => return,
                            _ => break,
                        }
                    }
                    let Ok(paths) = thread_paths.lock() else {
                        return;
                    };
                    let Ok(mut pending) = thread_pending.lock() else {
                        return;
                    };
                    let (changed, error) = std::mem::take(&mut *pending);
                    let mut matching: Vec<_> = changed
                        .into_iter()
                        .filter(|path| paths.includes(path))
                        .collect();
                    drop(pending);
                    drop(paths);
                    if error {
                        failed();
                    }
                    if !matching.is_empty() {
                        matching.sort();
                        emit(matching);
                    }
                }
            })?;
        Ok(Self {
            watched: HashSet::new(),
            paths,
            pending,
            wake,
            watcher,
        })
    }

    pub fn update(
        &mut self,
        scope: &Scope,
        directories: Vec<PathBuf>,
        files: Vec<PathBuf>,
    ) -> Result<()> {
        if directories.len() > 1024 || files.len() > 1000 {
            return Err(Error::Invalid);
        }
        let mut paths = Paths::default();
        let mut wanted = HashSet::new();
        for path in directories {
            match scope.verify(&path, true, false) {
                Ok(()) if fs::symlink_metadata(&path)?.is_dir() => {}
                Ok(()) => return Err(Error::Invalid),
                Err(Error::Missing) => continue,
                Err(error) => return Err(error),
            }
            wanted.insert(path.clone());
            paths.directories.insert(path);
        }
        for path in files {
            match scope.verify(&path, false, true) {
                Ok(()) => {}
                Err(Error::Missing) => continue,
                Err(error) => return Err(error),
            }
            let parent = path.parent().ok_or(Error::Invalid)?;
            match fs::symlink_metadata(&path) {
                Ok(meta) if !meta.is_file() || is_link(&meta) => return Err(Error::Invalid),
                Err(error) if error.kind() != std::io::ErrorKind::NotFound => {
                    return Err(error.into());
                }
                _ => {}
            }
            wanted.insert(parent.to_owned());
            paths.files.insert(path);
        }
        let mut current = self.paths.lock().map_err(|_| Error::Io)?;
        self.pending
            .lock()
            .map_err(|_| Error::Io)?
            .0
            .retain(|path| paths.includes(path));
        let added: Vec<_> = paths.files.difference(&current.files).cloned().collect();
        *current = paths;
        drop(current);
        let removed: Vec<_> = self
            .watched
            .iter()
            .filter(|path| !wanted.contains(*path) || !path.is_dir())
            .cloned()
            .collect();
        for path in removed {
            let _ = self.watcher.unwatch(&path);
            self.watched.remove(&path);
        }
        for path in wanted {
            if !self.watched.contains(&path) {
                self.watcher
                    .watch(&path, RecursiveMode::NonRecursive)
                    .map_err(|_| Error::Io)?;
                self.watched.insert(path);
            }
        }
        if !added.is_empty() {
            self.pending.lock().map_err(|_| Error::Io)?.0.extend(added);
            let _ = self.wake.try_send(());
        }
        Ok(())
    }
}
