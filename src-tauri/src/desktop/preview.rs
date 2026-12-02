//! Each editor owns at most one preview. A separate native host keeps the editor
//! a single-WebView window (required by WebviewWindow command injection).
use super::windows::{self, Notification, Session, lock};
use crate::{
    error::{Error, Result},
    runner::{self, Process},
};
use serde::Deserialize;
use std::sync::{
    Arc,
    atomic::{AtomicU64, Ordering},
};
use tauri::{
    LogicalPosition, Manager, Url, WebviewUrl, WebviewWindow, Window, WindowEvent,
    webview::{NewWindowResponse, PermissionResponse, WebviewBuilder},
    window::WindowBuilder,
};

static NEXT: AtomicU64 = AtomicU64::new(1);

pub struct Preview {
    token: u64,
    run: u64,
    target: Url,
    host: Window,
}

#[derive(Deserialize)]
#[serde(tag = "operation", rename_all = "camelCase", deny_unknown_fields)]
pub enum Request {
    Show { id: u64, url: String },
    Hide { token: u64 },
    Reload { token: u64 },
    Destroy { token: u64 },
}

fn allows(target: &Url, destination: &Url) -> bool {
    target.origin() == destination.origin() && runner::local_url(destination.as_str()).is_ok()
}

fn supported() -> bool {
    // Older WebView2 silently ignores the request for an InPrivate controller.
    #[cfg(windows)]
    return tauri::webview_version()
        .ok()
        .and_then(|v| v.split('.').next()?.parse::<u32>().ok())
        .is_some_and(|major| major >= 102);
    // WKDownload (11.3) and media-capture permission decisions (12.0).
    #[cfg(target_os = "macos")]
    return objc2::available!(macos = 12.0);
    #[cfg(not(any(windows, target_os = "macos")))]
    cfg!(target_os = "linux")
}

impl Preview {
    fn create(
        editor: &WebviewWindow,
        run: u64,
        target: Url,
        process: Arc<Process>,
    ) -> Result<Self> {
        if !supported() {
            return Err(Error::Unsupported);
        }
        let token = NEXT.fetch_add(1, Ordering::Relaxed);
        let app = editor.app_handle();
        let owner = editor.as_ref().window();
        let initial = target.clone();
        let running = process.clone();
        // Attach the handlers and register the child before loading any project content.
        let blank = Url::parse("about:blank").map_err(|_| Error::Io)?;
        let child = WebviewBuilder::new(format!("preview-{token}"), WebviewUrl::External(blank))
            .incognito(true)
            .devtools(false)
            .disable_drag_drop_handler()
            .auto_resize()
            .on_navigation(move |url| running.can_open_url() && allows(&initial, url))
            .on_new_window(|_, _| NewWindowResponse::Deny)
            .on_download(|_, _| false)
            .on_permission_request(|_, _| PermissionResponse::Deny);

        // Keep the WebView2 environment separate as well as its InPrivate profile.
        #[cfg(windows)]
        let child = child.data_directory(
            app.path()
                .app_local_data_dir()
                .map_err(|_| Error::Io)?
                .join("preview")
                .join(editor.label()),
        );

        let host = WindowBuilder::new(app, format!("preview-host-{token}"))
            .title(format!("Noir · {}", target.origin().ascii_serialization()))
            .inner_size(760.0, 520.0)
            .visible(false)
            .parent(&owner)
            .and_then(|builder| builder.build())
            .map_err(|_| Error::Unsupported)?;
        let result = host
            .inner_size()
            .and_then(|size| host.add_child(child, LogicalPosition::new(0, 0), size))
            .and_then(|view| view.navigate(target.clone()));
        if result.is_err() {
            host.destroy().map_err(|_| Error::Io)?;
            return Err(Error::Unsupported);
        }

        let manager = app.clone();
        let label = host.label().to_owned();
        let lifetime = tauri::async_runtime::spawn(async move {
            process.wait_until_inactive().await;
            if let Some(host) = manager.get_window(&label) {
                let _ = host.destroy();
            }
        });
        let manager = app.clone();
        let owner = owner.label().to_owned();
        host.on_window_event(move |event| {
            if matches!(event, WindowEvent::Destroyed) {
                lifetime.abort();
                let _ = windows::emit(&manager, &owner, Notification::PreviewClosed(token));
                if let Ok(session) = manager.state::<windows::State>().session(&owner) {
                    tauri::async_runtime::spawn_blocking(move || {
                        if let Ok(mut current) = lock(&session.preview)
                            && current.as_ref().is_some_and(|p| p.token == token)
                        {
                            *current = None;
                        }
                    });
                }
            }
        });
        Ok(Self {
            token,
            run,
            target,
            host,
        })
    }

    fn close(&self) -> Result<()> {
        if self
            .host
            .app_handle()
            .get_window(self.host.label())
            .is_some()
        {
            self.host.destroy().map_err(|_| Error::Io)?;
        }
        Ok(())
    }
}

pub fn control(window: &WebviewWindow, session: &Session, request: Request) -> Result<Option<u64>> {
    let mut current = lock(&session.preview)?;
    session.live()?;
    if let Request::Show { id, url } = request {
        let (target, process) = super::commands::run_target(session, id, &url)?;
        let reuse = current.as_ref().is_some_and(|p| {
            p.run == id && p.target == target && window.get_window(p.host.label()).is_some()
        });
        if !reuse {
            if let Some(old) = current.as_ref() {
                old.close()?;
            }
            *current = Some(Preview::create(window, id, target, process)?);
        }
        let preview = current.as_ref().ok_or(Error::Missing)?;
        session.live()?;
        if preview
            .host
            .show()
            .and_then(|()| preview.host.unminimize())
            .and_then(|()| preview.host.set_focus())
            .is_err()
        {
            preview.close()?;
            *current = None;
            return Err(Error::Io);
        }
        return Ok(Some(preview.token));
    }
    let preview = current.as_ref().ok_or(Error::Missing)?;
    match request {
        Request::Hide { token } if token == preview.token => {
            preview.host.hide().map_err(|_| Error::Io)?
        }
        Request::Reload { token } if token == preview.token => {
            if !session.runner.process(preview.run)?.can_open_url() {
                return Err(Error::Access);
            }
            window
                .get_webview(&format!("preview-{token}"))
                .ok_or(Error::Missing)?
                .reload()
                .map_err(|_| Error::Io)?;
        }
        Request::Destroy { token } if token == preview.token => {
            preview.close()?;
            *current = None;
            return Ok(None);
        }
        _ => return Err(Error::Missing),
    }
    Ok(Some(preview.token))
}

// Native events run on the UI thread. Creation may be waiting for that same thread.
pub fn owner_closed(session: Arc<Session>) {
    tauri::async_runtime::spawn_blocking(move || {
        if let Ok(mut current) = lock(&session.preview)
            && let Some(preview) = current.take()
        {
            let _ = preview.close();
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn navigation_and_redirects_stay_on_the_selected_loopback_origin() {
        let target = Url::parse("http://localhost:5173/app").unwrap();
        for url in [
            "http://localhost:5173/",
            "http://localhost:5173/next?q=1#anchor",
        ] {
            assert!(allows(&target, &Url::parse(url).unwrap()));
        }
        for url in [
            "https://localhost:5173/",
            "http://localhost:5174/",
            "http://user@localhost:5173/",
            "http://127.0.0.1:5173/",
            "https://example.org/",
            "http://tauri.localhost/",
            "tauri://localhost/",
            "file:///tmp/index.html",
            "data:text/html,test",
            "about:blank",
            "blob:http://localhost:5173/id",
        ] {
            assert!(!allows(&target, &Url::parse(url).unwrap()), "{url}");
        }
    }
}
