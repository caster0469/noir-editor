//! Each editor owns at most one isolated preview WebView.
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
    LogicalPosition, LogicalSize, Manager, PhysicalPosition, PhysicalSize, Rect, Url, Webview,
    WebviewUrl, Window, WindowEvent,
    webview::{NewWindowResponse, PermissionResponse, WebviewBuilder},
    window::WindowBuilder,
};

static NEXT: AtomicU64 = AtomicU64::new(1);

pub struct Preview {
    token: u64,
    run: u64,
    target: Url,
    view: Webview,
    host: Option<Window>,
    width: Option<u8>,
    visible: bool,
    embedded_requested: bool,
    lifetime: tauri::async_runtime::JoinHandle<()>,
}

#[derive(Deserialize)]
#[serde(tag = "operation", rename_all = "camelCase", deny_unknown_fields)]
pub enum Request {
    Show { id: u64, url: String },
    ShowEmbedded { id: u64, url: String, width: u8 },
    Resize { token: u64, width: u8 },
    ResizeWindow { token: u64, width: u32, height: u32 },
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

fn valid_width(width: u8) -> bool {
    (25..=50).contains(&width)
}

fn rect(x: u32, width: u32, height: u32) -> Rect {
    Rect {
        position: PhysicalPosition::new(x as i32, 0).into(),
        size: PhysicalSize::new(width, height).into(),
    }
}

fn split(size: PhysicalSize<u32>, width: u8) -> Result<(Rect, Rect)> {
    if !valid_width(width) || size.width > i32::MAX as u32 || size.height == 0 {
        return Err(Error::Invalid);
    }
    let right = (u64::from(size.width) * u64::from(width) / 100) as u32;
    if right == 0 {
        return Err(Error::Invalid);
    }
    let left = size.width - right;
    Ok((rect(0, left, size.height), rect(left, right, size.height)))
}

fn separate_host(owner: &Window, token: u64, target: &Url) -> Result<Window> {
    WindowBuilder::new(owner.app_handle(), format!("preview-host-{token}"))
        .title(format!("NoirCodeEditor · {}", target.origin().ascii_serialization()))
        .inner_size(760.0, 520.0)
        .visible(false)
        .parent(owner)
        .and_then(|builder| builder.build())
        .map_err(|_| Error::Unsupported)
}

fn child_builder(
    editor: &Webview,
    token: u64,
    target: Url,
    process: Arc<Process>,
    auto_resize: bool,
) -> Result<WebviewBuilder<tauri::Wry>> {
    let blank = Url::parse("about:blank").map_err(|_| Error::Io)?;
    let mut child = WebviewBuilder::new(format!("preview-{token}"), WebviewUrl::External(blank))
        .incognito(true)
        .devtools(false)
        .disable_drag_drop_handler()
        .on_navigation(move |url| process.can_open_url() && allows(&target, url))
        .on_new_window(|_, _| NewWindowResponse::Deny)
        .on_download(|_, _| false)
        .on_permission_request(|_, _| PermissionResponse::Deny);
    if auto_resize {
        child = child.auto_resize();
    }

    // Use a dedicated environment as well as an InPrivate profile.
    #[cfg(windows)]
    let child = child.data_directory(
        editor
            .app_handle()
            .path()
            .app_local_data_dir()
            .map_err(|_| Error::Io)?
            .join("preview")
            .join(editor.label()),
    );
    #[cfg(not(windows))]
    let _ = editor;
    Ok(child)
}

impl Preview {
    fn create(
        editor: &Webview,
        run: u64,
        target: Url,
        process: Arc<Process>,
        requested_width: Option<u8>,
    ) -> Result<Self> {
        if !supported() {
            return Err(Error::Unsupported);
        }
        let token = NEXT.fetch_add(1, Ordering::Relaxed);
        let owner = editor.window();
        let builder =
            |auto_resize| child_builder(editor, token, target.clone(), process.clone(), auto_resize);
        // GTK's default GtkBox ignores child positions. Keep the separate host
        // there and on macOS until the native layout is verified.
        let embedded = requested_width.filter(|_| cfg!(windows)).and_then(|width| {
            let size = owner.inner_size().ok()?;
            split(size, width).ok()?;
            // Keep the native view outside the client area until layout is applied.
            let view = owner
                .add_child(
                    builder(false).ok()?.focused(false),
                    PhysicalPosition::new(size.width as i32, 0),
                    PhysicalSize::new(1, 1),
                )
                .ok()?;
            Some((view, width))
        });
        let (view, host, width) = if let Some((view, width)) = embedded {
            (view, None, Some(width))
        } else {
            let child = builder(true)?;
            let host = separate_host(&owner, token, &target)?;
            let result = host
                .inner_size()
                .and_then(|size| host.add_child(child, LogicalPosition::new(0, 0), size));
            let view = match result {
                Ok(view) => view,
                Err(_) => {
                    host.destroy().map_err(|_| Error::Io)?;
                    return Err(Error::Unsupported);
                }
            };
            (view, Some(host), None)
        };

        // The view has its own label and restrictions before any Run content loads.
        if view.navigate(target.clone()).is_err() {
            if let Some(host) = host {
                host.destroy().map_err(|_| Error::Io)?;
            } else {
                view.close().map_err(|_| Error::Io)?;
            }
            return Err(Error::Unsupported);
        }

        let app = editor.app_handle().clone();
        let owner_label = editor.label().to_owned();
        let lifetime = tauri::async_runtime::spawn(async move {
            process.wait_until_inactive().await;
            ended(app, owner_label, token);
        });
        if let Some(host) = &host {
            let app = editor.app_handle().clone();
            let owner_label = editor.label().to_owned();
            host.on_window_event(move |event| {
                if matches!(event, WindowEvent::Destroyed) {
                    ended(app.clone(), owner_label.clone(), token);
                }
            });
        }
        Ok(Self {
            token,
            run,
            target,
            view,
            host,
            width,
            visible: false,
            embedded_requested: requested_width.is_some(),
            lifetime,
        })
    }

    fn layout(&self, editor: &Webview, width: u8) -> Result<()> {
        let size = editor.window().inner_size().map_err(|_| Error::Io)?;
        let (left, right) = split(size, width)?;
        self.view.set_bounds(right).map_err(|_| Error::Io)?;
        editor.set_bounds(left).map_err(|_| Error::Io)
    }

    fn restore_editor(&self, editor: &Webview) -> Result<()> {
        if self.width.is_some() {
            let size = editor.window().inner_size().map_err(|_| Error::Io)?;
            editor
                .set_bounds(rect(0, size.width, size.height))
                .map_err(|_| Error::Io)?;
        }
        Ok(())
    }

    fn show(&mut self, editor: &Webview) -> Result<()> {
        if let Some(width) = self.width {
            self.layout(editor, width)?;
            self.view.show().map_err(|_| Error::Io)?;
        } else if let Some(host) = &self.host {
            host.show()
                .and_then(|()| host.unminimize())
                .and_then(|()| host.set_focus())
                .map_err(|_| Error::Io)?;
        }
        self.visible = true;
        Ok(())
    }

    fn hide(&mut self, editor: &Webview) -> Result<()> {
        if let Some(host) = &self.host {
            host.hide().map_err(|_| Error::Io)?;
        } else {
            self.view.hide().map_err(|_| Error::Io)?;
            self.restore_editor(editor)?;
        }
        self.visible = false;
        Ok(())
    }

    fn close(&self, editor: Option<&Webview>) -> Result<()> {
        let app = self.view.app_handle();
        if let Some(host) = &self.host {
            if app.get_window(host.label()).is_some() {
                host.destroy().map_err(|_| Error::Io)?;
            }
        } else {
            if app.get_webview(self.view.label()).is_some() {
                self.view.close().map_err(|_| Error::Io)?;
            }
            if let Some(editor) = editor {
                self.restore_editor(editor)?;
            }
        }
        self.lifetime.abort();
        Ok(())
    }
}

fn ended(app: tauri::AppHandle, owner: String, token: u64) {
    // Both Run termination and native close can arrive during an IPC operation.
    tauri::async_runtime::spawn_blocking(move || {
        if let Ok(session) = app.state::<windows::State>().session(&owner)
            && let Ok(mut current) = lock(&session.preview)
            && let Some(preview) = current.as_ref().filter(|p| p.token == token)
            && preview.close(app.get_webview(&owner).as_ref()).is_ok()
        {
            *current = None;
            let _ = windows::emit(&app, &owner, Notification::PreviewClosed(token));
        }
    });
}

pub fn control(editor: &Webview, session: &Session, request: Request) -> Result<Option<u64>> {
    let mut current = lock(&session.preview)?;
    session.live()?;
    let (id, url, requested_width) = match request {
        Request::Show { id, url } => (id, url, None),
        Request::ShowEmbedded { id, url, width } if valid_width(width) => (id, url, Some(width)),
        Request::ShowEmbedded { .. } => return Err(Error::Invalid),
        request => return update(editor, session, &mut current, request),
    };
    let (target, process) = super::commands::run_target(session, id, &url)?;
    let reuse = current.as_ref().is_some_and(|p| {
        p.run == id
            && p.target == target
            && p.embedded_requested == requested_width.is_some()
            && editor.get_webview(p.view.label()).is_some()
    });
    if !reuse {
        if let Some(old) = current.as_ref() {
            old.close(Some(editor))?;
            *current = None;
        }
        *current = Some(Preview::create(
            editor,
            id,
            target,
            process,
            requested_width,
        )?);
    }
    let preview = current.as_mut().ok_or(Error::Missing)?;
    if preview.width.is_some() {
        preview.width = requested_width;
    }
    if let Err(error) = session.live().and_then(|()| preview.show(editor)) {
        preview.close(Some(editor))?;
        *current = None;
        return Err(error);
    }
    Ok(Some(preview.token))
}

fn update(
    editor: &Webview,
    session: &Session,
    current: &mut Option<Preview>,
    request: Request,
) -> Result<Option<u64>> {
    let preview = current.as_mut().ok_or(Error::Missing)?;
    match request {
        Request::Hide { token } if token == preview.token => preview.hide(editor)?,
        Request::Reload { token } if token == preview.token => {
            if !session.runner.process(preview.run)?.can_open_url() {
                return Err(Error::Access);
            }
            preview.view.reload().map_err(|_| Error::Io)?;
        }
        Request::Resize { token, width } if token == preview.token => {
            if !valid_width(width) {
                return Err(Error::Invalid);
            }
            if preview.width.is_some() {
                if preview.visible {
                    preview.layout(editor, width)?;
                }
                preview.width = Some(width);
            } else if preview.embedded_requested {
                let host = preview.host.as_ref().ok_or(Error::Missing)?;
                let size = editor.window().inner_size().map_err(|_| Error::Io)?;
                let (_, bounds) = split(size, width)?;
                host.set_size(bounds.size).map_err(|_| Error::Io)?;
            } else {
                return Err(Error::Unsupported);
            }
        }
        Request::ResizeWindow {
            token,
            width,
            height,
        } if token == preview.token => {
            if !(1..=4096).contains(&width) || !(1..=4096).contains(&height) {
                return Err(Error::Invalid);
            }
            let host = preview.host.as_ref().ok_or(Error::Unsupported)?;
            host.set_size(LogicalSize::new(width, height))
                .map_err(|_| Error::Io)?;
        }
        Request::Destroy { token } if token == preview.token => {
            preview.close(Some(editor))?;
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
            let _ = preview.close(None);
        }
    });
}

#[cfg(windows)]
pub(super) fn sync_bounds(app: &tauri::AppHandle, label: &str) {
    let Ok(session) = app.state::<windows::State>().session(label) else {
        return;
    };
    let Ok(current) = lock(&session.preview) else {
        return;
    };
    let Some(editor) = app.get_webview(label) else {
        return;
    };
    if let Some(preview) = current.as_ref()
        && let Some(width) = preview.width
    {
        if preview.visible {
            let _ = preview.layout(&editor, width);
        } else {
            let _ = preview.restore_editor(&editor);
        }
        return;
    }
    if let Ok(size) = editor.window().inner_size() {
        let _ = editor.set_bounds(rect(0, size.width, size.height));
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn split_keeps_both_views_inside_the_client_area() {
        let size = PhysicalSize::new(1001, 601);
        for width in [25, 33, 45, 50] {
            let (left, right) = split(size, width).unwrap();
            let left_size = left.size.to_physical::<u32>(1.0);
            let right_size = right.size.to_physical::<u32>(1.0);
            assert_eq!(
                right.position.to_physical::<i32>(1.0).x,
                left_size.width as i32
            );
            assert_eq!(left_size.width + right_size.width, size.width);
            assert_eq!(right_size.height, size.height);
        }
        for width in [0, 24, 51, 100] {
            assert!(split(size, width).is_err());
        }
        assert!(split(PhysicalSize::new(0, 0), 33).is_err());
    }

    #[test]
    fn request_cannot_supply_a_host_or_webview_label() {
        for input in [
            r#"{"operation":"showEmbedded","id":1,"url":"http://localhost:3000","width":33,"host":"editor-2"}"#,
            r#"{"operation":"resize","token":1,"width":40,"webview":"preview-2"}"#,
        ] {
            assert!(serde_json::from_str::<Request>(input).is_err());
        }
    }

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
