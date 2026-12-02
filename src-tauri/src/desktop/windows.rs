use crate::{
    error::{Error, Result},
    runner::Runner,
    scope::Scope,
    settings::{Settings, SettingsStore},
    terminal::Terminals,
    watcher::WorkspaceWatcher,
};
use serde::Serialize;
use std::{
    collections::HashMap,
    path::PathBuf,
    sync::{
        Arc, Mutex, MutexGuard,
        atomic::{AtomicBool, AtomicU64, Ordering},
    },
};
use tauri::{
    AppHandle, CloseRequestApi, Manager, Url, WebviewUrl, WebviewWindow, WebviewWindowBuilder,
    Window, ipc::Channel, webview::NewWindowResponse,
};

pub struct State {
    windows: Mutex<HashMap<String, Arc<Session>>>,
    pub settings: Mutex<SettingsStore>,
    pub mutations: Mutex<()>,
    next: AtomicU64,
    quitting: AtomicBool,
    exiting: AtomicBool,
}

impl State {
    pub fn new(settings: SettingsStore) -> Self {
        Self {
            windows: Mutex::new(HashMap::new()),
            settings: Mutex::new(settings),
            mutations: Mutex::new(()),
            next: AtomicU64::new(1),
            quitting: AtomicBool::new(false),
            exiting: AtomicBool::new(false),
        }
    }

    pub fn session(&self, label: &str) -> Result<Arc<Session>> {
        lock(&self.windows)?
            .get(label)
            .cloned()
            .ok_or(Error::Access)
    }
}

pub fn lock<T>(value: &Mutex<T>) -> Result<MutexGuard<'_, T>> {
    value.lock().map_err(|_| Error::Io)
}

#[derive(Default)]
pub struct Session {
    pub files: Mutex<Scope>,
    pub watcher: Mutex<Option<WorkspaceWatcher>>,
    pub runner: Runner,
    pub preview: Mutex<Option<super::preview::Preview>>,
    pub terminals: Terminals,
    pub dialog: Mutex<()>,
    pub zoom: Mutex<i8>,
    pub events: Mutex<Option<Channel<Notification>>>,
    close: Mutex<CloseState>,
    closed: AtomicBool,
}

#[derive(Default)]
struct CloseState {
    ready: bool,
    next_id: u64,
    pending: Option<u64>,
}

impl Session {
    pub fn live(&self) -> Result<()> {
        if self.closed.load(Ordering::Acquire) {
            Err(Error::Access)
        } else {
            Ok(())
        }
    }

    pub fn ready(&self) -> Result<()> {
        if lock(&self.events)?.is_none() {
            return Err(Error::Access);
        }
        lock(&self.close)?.ready = true;
        Ok(())
    }
}

pub fn trusted_url(url: &Url, dev: Option<&Url>) -> bool {
    if dev.is_some_and(|dev| {
        url == dev
            && dev.scheme() == "http"
            && matches!(dev.host_str(), Some("localhost" | "127.0.0.1" | "[::1]"))
    }) {
        return true;
    }
    let local_origin = if cfg!(windows) {
        ("http", Some("tauri.localhost"))
    } else {
        ("tauri", Some("localhost"))
    };
    (url.scheme(), url.host_str()) == local_origin
        && url.port().is_none()
        && url.username().is_empty()
        && url.password().is_none()
        && url.query().is_none()
        && url.fragment().is_none()
        && matches!(url.path(), "" | "/" | "/index.html")
}

pub fn dev_url(app: &AppHandle) -> Option<&Url> {
    if tauri::is_dev() {
        app.config().build.dev_url.as_ref()
    } else {
        None
    }
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase", tag = "type", content = "payload")]
pub enum Notification {
    SettingsChanged(Settings),
    FilesChanged(Vec<PathBuf>),
    WatchFailed(Error),
    Command(String),
    CloseRequested(u64),
    PreviewClosed(u64),
}

pub fn verified_session(window: &WebviewWindow) -> Result<Arc<Session>> {
    let app = window.app_handle();
    let session = app.state::<State>().session(window.label())?;
    session.live()?;
    let url = window.url().map_err(|_| Error::Access)?;
    if !trusted_url(&url, dev_url(app)) {
        return Err(Error::Access);
    }
    Ok(session)
}

pub fn emit(app: &AppHandle, label: &str, notification: Notification) -> Result<()> {
    let session = app.state::<State>().session(label)?;
    let event_channel = lock(&session.events)?.clone().ok_or(Error::Access)?;
    event_channel.send(notification).map_err(|_| Error::Io)
}

pub fn settings_changed(app: &AppHandle, settings: &Settings, previous: crate::settings::Locale) {
    if previous != settings.preferences.locale
        && super::menu::install(app, settings.preferences.locale).is_err()
    {
        tracing::warn!("Could not refresh the native menu");
    }
    for label in app.webview_windows().keys() {
        let _ = emit(app, label, Notification::SettingsChanged(settings.clone()));
    }
}

pub fn create(app: &AppHandle, root: Option<PathBuf>) -> Result<()> {
    let state = app.state::<State>();
    let label = format!("editor-{}", state.next.fetch_add(1, Ordering::Relaxed));
    let session = Arc::new(Session {
        files: Mutex::new(Scope::with_root(root)),
        ..Session::default()
    });
    {
        let mut windows = lock(&state.windows)?;
        if state.exiting.load(Ordering::Acquire) {
            return Err(Error::Access);
        }
        windows.insert(label.clone(), session);
    }
    let dev = dev_url(app).cloned();
    let builder = WebviewWindowBuilder::new(app, &label, WebviewUrl::App("index.html".into()))
        .title("Noir")
        .inner_size(1250.0, 800.0)
        .min_inner_size(580.0, 400.0)
        .disable_drag_drop_handler()
        .devtools(false)
        .on_navigation(move |url| trusted_url(url, dev.as_ref()))
        .on_new_window(|_, _| NewWindowResponse::Deny)
        .on_download(|_, _| false);
    #[cfg(windows)]
    let builder = builder.drag_and_drop(false);
    let window = builder.build();
    if let Err(error) = window {
        lock(&state.windows)?.remove(&label);
        tracing::warn!(%error, "Could not create a Noir window");
        return Err(Error::Io);
    }
    Ok(())
}

pub fn request_close(window: &Window, api: &CloseRequestApi) {
    let app = window.app_handle();
    let state = app.state::<State>();
    let Ok(session) = state.session(window.label()) else {
        return;
    };
    let Ok(mut close) = lock(&session.close) else {
        api.prevent_close();
        return;
    };
    if !close.ready {
        return;
    }
    api.prevent_close();
    if close.pending.is_some() {
        return;
    }
    close.next_id += 1;
    let id = close.next_id;
    close.pending = Some(id);
    if emit(app, window.label(), Notification::CloseRequested(id)).is_err() {
        close.pending = None;
        state.quitting.store(false, Ordering::Release);
    }
}

pub fn close_decision(
    window: &WebviewWindow,
    session: &Session,
    id: u64,
    approved: bool,
) -> Result<()> {
    let mut close = lock(&session.close)?;
    if close.pending != Some(id) {
        return Err(Error::Invalid);
    }
    close.pending = None;
    drop(close);
    if approved {
        let window = window.clone();
        let manager = window.clone();
        manager
            .run_on_main_thread(move || {
                let _ = window.destroy();
            })
            .map_err(|_| Error::Io)?;
    } else {
        window
            .state::<State>()
            .quitting
            .store(false, Ordering::Release);
    }
    Ok(())
}

pub fn quitting(app: &AppHandle) -> bool {
    app.state::<State>().quitting.load(Ordering::Acquire)
}

pub fn request_quit(app: &AppHandle) {
    let state = app.state::<State>();
    if !state.quitting.swap(true, Ordering::AcqRel) {
        close_next(app);
    }
}

fn close_next(app: &AppHandle) {
    if let Some(window) = app.webview_windows().into_values().next() {
        let _ = window.set_focus();
        let _ = window.close();
    } else {
        app.exit(0);
    }
}

pub fn destroyed(window: &Window) {
    let app = window.app_handle();
    let state = app.state::<State>();
    let session = lock(&state.windows)
        .ok()
        .and_then(|mut windows| windows.remove(window.label()));
    if let Some(session) = session {
        session.closed.store(true, Ordering::Release);
        session.terminals.shutdown();
        session.runner.shutdown();
        super::preview::owner_closed(session);
    } else {
        return;
    }
    if quitting(app) {
        let manager = app.clone();
        let _ = app.run_on_main_thread(move || close_next(&manager));
    }
}

pub fn shutdown(app: &AppHandle) {
    let state = app.state::<State>();
    state.exiting.store(true, Ordering::Release);
    let sessions = {
        let mut windows = state
            .windows
            .lock()
            .unwrap_or_else(|error| error.into_inner());
        std::mem::take(&mut *windows)
    };
    for session in sessions.into_values() {
        session.closed.store(true, Ordering::Release);
        session.terminals.shutdown();
        session.runner.shutdown();
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn permits_only_app_pages_or_the_exact_development_origin()
    -> std::result::Result<(), Box<dyn std::error::Error>> {
        let dev = Url::parse("http://localhost:1420/")?;
        let (local, different_platform) = if cfg!(windows) {
            ("http://tauri.localhost/", "tauri://localhost/")
        } else {
            ("tauri://localhost/", "http://tauri.localhost/")
        };
        for allowed in [local, &format!("{local}index.html"), dev.as_str()] {
            assert!(trusted_url(&Url::parse(allowed)?, Some(&dev)));
        }
        for blocked in [
            different_platform,
            "file:///tmp/index.html",
            "https://example.com/",
            "http://localhost:4280/",
            &format!("{local}untrusted.html"),
            &format!("{local}?remote=1"),
        ] {
            assert!(!trusted_url(&Url::parse(blocked)?, Some(&dev)));
        }
        let remote_dev = Url::parse("http://example.com/")?;
        assert!(!trusted_url(&remote_dev, Some(&remote_dev)));
        assert!(!trusted_url(&dev, None));
        Ok(())
    }
}
