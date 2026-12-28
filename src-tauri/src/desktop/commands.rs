use super::{
    menu, preview,
    windows::{self, Notification, Session, State, lock},
};
use crate::{
    error::{Error, Result},
    files::{self, Kind, Project},
    project_detection::{self, CommandKind},
    runner,
    scope::picked,
    settings::{Locale, Patch, Settings},
    terminal,
    text::Text,
    watcher::WorkspaceWatcher,
};
use serde::{Deserialize, Serialize};
use serde_json::{Value, to_value};
use std::path::{Path, PathBuf};
use tauri::{AppHandle, Manager, Webview, ipc::Channel};
use tauri_plugin_dialog::{
    DialogExt, MessageDialogButtons as Buttons, MessageDialogKind, MessageDialogResult as Answer,
};

#[derive(Deserialize)]
#[serde(
    tag = "operation",
    content = "input",
    rename_all = "camelCase",
    deny_unknown_fields
)]
pub enum Request {
    Bootstrap,
    Project,
    DetectProject,
    TerminalShells,
    TerminalOpen(terminal::Open),
    TerminalRead(u64),
    TerminalWrite(terminal::Input),
    TerminalResize(terminal::Resize),
    TerminalClose(u64),
    OpenFolder,
    OpenRecent(PathBuf),
    OpenFile,
    List(PathBuf),
    WorkspaceFiles,
    SearchWorkspace(SearchWorkspace),
    Read(PathBuf),
    Save(Save),
    SaveAs(SaveAs),
    Create(Create),
    Rename(Rename),
    Trash(PathBuf),
    Watch(Watch),
    Settings(Patch),
    NewWindow,
    CloseDecision(Close),
    ConfirmUnsaved(String),
}

#[tauri::command]
pub async fn detect_environment(
    window: Webview,
    tool: crate::environment::Tool,
    refresh: bool,
) -> Result<crate::environment::Detection> {
    windows::verified_session(&window)?;
    tauri::async_runtime::spawn_blocking(move || {
        window
            .app_handle()
            .state::<crate::environment::EnvironmentCache>()
            .detect(tool, refresh)
    })
    .await
    .map_err(|_| Error::Io)
}

#[tauri::command]
pub fn is_auto_update_supported(window: Webview) -> Result<bool> {
    windows::verified_session(&window)?;
    Ok(if cfg!(target_os = "windows") || cfg!(target_os = "macos") {
        true
    } else if cfg!(target_os = "linux") {
        std::env::var_os("APPIMAGE").is_some_and(|value| !value.is_empty())
    } else {
        false
    })
}

#[tauri::command]
pub async fn format_code(
    window: Webview,
    request: crate::formatter::FormatRequest,
) -> Result<crate::formatter::FormatResponse> {
    if request.path.as_os_str().is_empty()
        || request.path.to_string_lossy().contains('\0')
        || request.text.len() > crate::text::MAX_BYTES
    {
        return Err(Error::Invalid);
    }
    let app_data_dir = window.app_handle().path().app_data_dir().ok();
    tauri::async_runtime::spawn_blocking(move || {
        let session = windows::verified_session(&window)?;
        let root = lock(&session.files)?.root.clone();
        Ok(crate::formatter::format_text(
            app_data_dir.as_deref(),
            root.as_deref(),
            &request.path,
            &request.text,
        ))
    })
    .await
    .map_err(|_| Error::Io)?
}

#[tauri::command]
pub async fn prettier_status(window: Webview) -> Result<crate::formatter::PrettierStatus> {
    let app_data_dir = window.app_handle().path().app_data_dir().ok();
    tauri::async_runtime::spawn_blocking(move || {
        let session = windows::verified_session(&window)?;
        let root = lock(&session.files)?.root.clone();
        Ok(crate::formatter::prettier_status(
            app_data_dir.as_deref(),
            root.as_deref(),
        ))
    })
    .await
    .map_err(|_| Error::Io)?
}

#[tauri::command]
pub async fn install_prettier(
    window: Webview,
) -> Result<crate::formatter::PrettierInstallResult> {
    let app_data_dir = window.app_handle().path().app_data_dir().ok();
    tauri::async_runtime::spawn_blocking(move || {
        let session = windows::verified_session(&window)?;
        let root = lock(&session.files)?.root.clone();
        Ok(crate::formatter::install_prettier(
            app_data_dir.as_deref(),
            root.as_deref(),
        ))
    })
    .await
    .map_err(|_| Error::Io)?
}

#[derive(Serialize)]
#[serde(tag = "type", content = "value", rename_all = "camelCase")]
pub enum InstallToolResponse {
    Started(runner::Status),
    OpenedUrl { url: String },
}

#[tauri::command]
pub async fn install_tool(
    window: Webview,
    tool: crate::environment::Tool,
) -> Result<InstallToolResponse> {
    tauri::async_runtime::spawn_blocking(move || {
        let session = windows::verified_session(&window)?;
        let _dialog = session.dialog.try_lock().map_err(|_| Error::Conflict)?;
        let locale = locale(&window.state::<State>())?;
        match crate::environment::install_plan(tool) {
            crate::environment::InstallPlan::Command { command, display } => {
                let question = menu::text(
                    locale,
                    "Install this development tool?",
                    "この開発ツールをインストールしますか？",
                );
                if !matches!(
                    message(&window, question, &display, Buttons::YesNo),
                    Answer::Yes
                ) {
                    return Err(Error::Access);
                }
                session.live()?;
                let status = session
                    .runner
                    .launch_command(CommandKind::Install, command)?;
                Ok(InstallToolResponse::Started(status))
            }
            crate::environment::InstallPlan::Url(url) => {
                let parsed = tauri::Url::parse(url).map_err(|_| Error::Invalid)?;
                open_in_browser(&parsed)?;
                Ok(InstallToolResponse::OpenedUrl {
                    url: url.to_string(),
                })
            }
        }
    })
    .await
    .map_err(|_| Error::Io)?
}

#[tauri::command]
pub async fn live_preview(window: Webview, request: preview::Request) -> Result<Option<u64>> {
    tauri::async_runtime::spawn_blocking(move || {
        let session = windows::verified_session(&window)?;
        preview::control(&window, &session, request)
    })
    .await
    .map_err(|_| Error::Io)?
}

pub(super) fn run_target(
    session: &Session,
    id: u64,
    input: &str,
) -> Result<(tauri::Url, std::sync::Arc<runner::Process>)> {
    let url = runner::local_url(input)?;
    let process = session.runner.process(id)?;
    if !process.can_open_url() {
        return Err(Error::Access);
    }
    Ok((url, process))
}

#[tauri::command]
pub async fn open_local_url(window: Webview, id: u64, url: String) -> Result<()> {
    tauri::async_runtime::spawn_blocking(move || {
        let session = windows::verified_session(&window)?;
        let (url, _) = run_target(&session, id, &url)?;
        open_in_browser(&url)
    })
    .await
    .map_err(|_| Error::Io)?
}

#[tauri::command]
pub async fn github_auth(
    window: Webview,
    request: crate::github::Request,
) -> std::result::Result<crate::github::Response, crate::github::GitHubError> {
    windows::verified_session(&window).map_err(|_| crate::github::GitHubError::Api {
        message: "Unverified editor session".to_string(),
    })?;
    let state = window.app_handle().state::<crate::github::GitHubState>();
    match request {
        crate::github::Request::Status => {
            let status = crate::github::status().await?;
            Ok(crate::github::Response::Status(status))
        }
        crate::github::Request::StartDeviceFlow => {
            let flow = crate::github::start_device_flow(&state).await?;
            Ok(crate::github::Response::DeviceFlow(flow))
        }
        crate::github::Request::PollDeviceFlow => {
            let result = crate::github::poll_device_flow(&state).await?;
            Ok(crate::github::Response::Poll(result))
        }
        crate::github::Request::CancelDeviceFlow => {
            crate::github::cancel_device_flow(&state);
            Ok(crate::github::Response::Ack)
        }
        crate::github::Request::Logout => {
            let status = crate::github::logout(&state)?;
            Ok(crate::github::Response::Status(status))
        }
        crate::github::Request::OpenVerification { url } => {
            let parsed = crate::github::validate_verification_url(&url)?;
            tauri::async_runtime::spawn_blocking(move || open_in_browser(&parsed))
                .await
                .map_err(|_| crate::github::GitHubError::Api {
                    message: "Failed to launch browser".to_string(),
                })?
                .map_err(|_| crate::github::GitHubError::Api {
                    message: "Failed to open verification URL in browser".to_string(),
                })?;
            Ok(crate::github::Response::Ack)
        }
    }
}

#[tauri::command]
pub async fn github_pr(
    window: Webview,
    request: crate::github::PrRequest,
) -> std::result::Result<crate::github::PrResponse, crate::github::GitHubError> {
    let root = tauri::async_runtime::spawn_blocking(move || {
        let session =
            windows::verified_session(&window).map_err(|_| crate::github::GitHubError::Api {
                message: "Unverified editor session".to_string(),
            })?;
        let scope = lock(&session.files).map_err(|_| crate::github::GitHubError::Api {
            message: "Failed to acquire workspace lock".to_string(),
        })?;
        Ok::<_, crate::github::GitHubError>(scope.root.clone())
    })
    .await
    .map_err(|_| crate::github::GitHubError::Api {
        message: "Task failed".to_string(),
    })??;

    match request {
        crate::github::PrRequest::RepoInfo => {
            let info = crate::github::get_pr_repo_info(root).await?;
            Ok(crate::github::PrResponse::RepoInfo(info))
        }
        crate::github::PrRequest::List => {
            let result = crate::github::list_pull_requests(root).await?;
            Ok(crate::github::PrResponse::List(result))
        }
        crate::github::PrRequest::Create {
            title,
            body,
            base,
            draft,
        } => {
            let created = crate::github::create_pull_request(root, title, body, base, draft).await?;
            Ok(crate::github::PrResponse::Created(created))
        }
        crate::github::PrRequest::Checkout { head_ref } => {
            crate::github::checkout_pull_request(root, head_ref).await?;
            Ok(crate::github::PrResponse::Ack)
        }
        crate::github::PrRequest::OpenUrl { url } => {
            let parsed = crate::github::validate_github_url(&url)?;
            tauri::async_runtime::spawn_blocking(move || open_in_browser(&parsed))
                .await
                .map_err(|_| crate::github::GitHubError::Api {
                    message: "Failed to launch browser".to_string(),
                })?
                .map_err(|_| crate::github::GitHubError::Api {
                    message: "Failed to open URL in browser".to_string(),
                })?;
            Ok(crate::github::PrResponse::Ack)
        }
    }
}

#[tauri::command]
pub async fn github_repos(
    window: Webview,
) -> std::result::Result<Vec<crate::github::GitHubRepository>, crate::github::GitHubError> {
    windows::verified_session(&window).map_err(|_| crate::github::GitHubError::Api {
        message: "Unverified editor session".to_string(),
    })?;
    crate::github::list_repositories().await
}

#[derive(Deserialize)]
#[serde(tag = "operation", rename_all = "camelCase", deny_unknown_fields)]
pub enum CloneRequest {
    PickDestination,
    #[serde(rename_all = "camelCase")]
    Clone {
        clone_url: String,
        name: String,
        parent_dir: PathBuf,
    },
}

#[derive(Serialize)]
#[serde(tag = "type", content = "value", rename_all = "camelCase")]
pub enum CloneResponse {
    Destination(Option<String>),
    Cloned(Value),
}

#[tauri::command]
pub async fn github_clone(
    window: Webview,
    request: CloneRequest,
) -> std::result::Result<CloneResponse, crate::git::GitError> {
    tauri::async_runtime::spawn_blocking(move || {
        let app = window.app_handle();
        let state = app.state::<State>();
        let session = windows::verified_session(&window).map_err(|_| crate::git::GitError::Io {
            message: "Unverified editor session".to_string(),
        })?;

        match request {
            CloneRequest::PickDestination => {
                let _dialog = lock(&session.dialog).map_err(|_| crate::git::GitError::Io {
                    message: "Failed to acquire dialog lock".to_string(),
                })?;
                let loc = locale(&state).map_err(|_| crate::git::GitError::Io {
                    message: "Failed to read locale".to_string(),
                })?;
                let title = match loc {
                    Locale::Ja => "クローン先のフォルダーを選択",
                    Locale::En => "Select Clone Destination",
                };
                let selection = app
                    .dialog()
                    .file()
                    .set_parent(&window.window())
                    .set_title(title)
                    .blocking_pick_folder();
                let path = match selection {
                    Some(selected) => {
                        let resolved = selected.into_path().map_err(|_| {
                            crate::git::GitError::InvalidInput {
                                message: "Invalid destination folder".to_string(),
                            }
                        })?;
                        Some(resolved.to_string_lossy().into_owned())
                    }
                    None => None,
                };
                Ok(CloneResponse::Destination(path))
            }
            CloneRequest::Clone {
                clone_url,
                name,
                parent_dir,
            } => {
                let target_dir = crate::git::clone_repo(&clone_url, &parent_dir, &name)?;
                let project = open_project(&window, &state, &session, &target_dir, false)
                    .map_err(|error| crate::git::GitError::Io {
                        message: format!("Failed to open cloned project: {error:?}"),
                    })?;
                Ok(CloneResponse::Cloned(project))
            }
        }
    })
    .await
    .map_err(|_| crate::git::GitError::Io {
        message: "Clone task failed".to_string(),
    })?
}

#[tauri::command]
pub async fn git(
    window: Webview,
    request: crate::git::Request,
) -> std::result::Result<crate::git::Response, crate::git::GitError> {
    let root = tauri::async_runtime::spawn_blocking(move || {
        let session = windows::verified_session(&window).map_err(|_| crate::git::GitError::Io {
            message: "Unverified editor session".to_string(),
        })?;
        let scope = lock(&session.files).map_err(|_| crate::git::GitError::Io {
            message: "Failed to acquire workspace lock".to_string(),
        })?;
        Ok::<_, crate::git::GitError>(scope.root.clone())
    })
    .await
    .map_err(|_| crate::git::GitError::Io {
        message: "Task failed".to_string(),
    })??;

    tauri::async_runtime::spawn_blocking(move || match request {
        crate::git::Request::Status => {
            crate::git::status(root.as_deref()).map(crate::git::Response::Status)
        }
        crate::git::Request::Branches => {
            crate::git::branches(root.as_deref()).map(crate::git::Response::Branches)
        }
        crate::git::Request::Checkout { branch, create } => {
            crate::git::checkout(root.as_deref(), branch, create)?;
            Ok(crate::git::Response::Ack)
        }
        crate::git::Request::Stage { path } => {
            crate::git::stage(root.as_deref(), path)?;
            Ok(crate::git::Response::Ack)
        }
        crate::git::Request::Unstage { path } => {
            crate::git::unstage(root.as_deref(), path)?;
            Ok(crate::git::Response::Ack)
        }
        crate::git::Request::Commit { message } => {
            crate::git::commit(root.as_deref(), message)?;
            Ok(crate::git::Response::Ack)
        }
        crate::git::Request::Push => {
            crate::git::push(root.as_deref())?;
            Ok(crate::git::Response::Ack)
        }
        crate::git::Request::Pull => {
            crate::git::pull(root.as_deref())?;
            Ok(crate::git::Response::Ack)
        }
    })
    .await
    .map_err(|_| crate::git::GitError::Io {
        message: "Git task failed".to_string(),
    })?
}

#[tauri::command]
pub async fn lsp(
    window: Webview,
    request: crate::lsp::LspRequest,
) -> Result<crate::lsp::LspResponse> {
    tauri::async_runtime::spawn_blocking(move || {
        let session = windows::verified_session(&window)?;
        let app = window.app_handle().clone();
        let label = window.label().to_string();
        let workspace = lock(&session.files)?.root.clone();

        let app_data_dir = app.path().app_data_dir().ok();

        match request {
            crate::lsp::LspRequest::Ensure { language } => {
                let status = session
                    .lsp
                    .ensure(&app, &label, workspace.as_deref(), language);
                Ok(crate::lsp::LspResponse::Status(status))
            }
            crate::lsp::LspRequest::Status { language } => {
                let status = session.lsp.status(
                    app_data_dir.as_deref(),
                    workspace.as_deref(),
                    language,
                );
                Ok(crate::lsp::LspResponse::Status(status))
            }
            crate::lsp::LspRequest::ListServers => {
                let servers = session
                    .lsp
                    .list_servers(app_data_dir.as_deref(), workspace.as_deref());
                Ok(crate::lsp::LspResponse::Servers(servers))
            }
            crate::lsp::LspRequest::InstallServer { id } => {
                let result = session.lsp.install_server(
                    &app,
                    &label,
                    app_data_dir.as_deref(),
                    workspace.as_deref(),
                    id,
                );
                Ok(crate::lsp::LspResponse::Install(result))
            }
            crate::lsp::LspRequest::UninstallServer { id } => {
                let server = session.lsp.uninstall_server(
                    &app,
                    &label,
                    app_data_dir.as_deref(),
                    workspace.as_deref(),
                    id,
                )?;
                Ok(crate::lsp::LspResponse::Servers(vec![server]))
            }
            crate::lsp::LspRequest::DidOpen {
                path,
                language_id,
                text,
            } => {
                lock(&session.files)?.verify(&path, false, false)?;
                session.lsp.did_open(
                    &app,
                    &label,
                    workspace.as_deref(),
                    &path,
                    &language_id,
                    &text,
                )?;
                Ok(crate::lsp::LspResponse::Ack)
            }
            crate::lsp::LspRequest::DidChange {
                path,
                language_id,
                text,
            } => {
                lock(&session.files)?.verify(&path, false, false)?;
                session.lsp.did_change(
                    &app,
                    &label,
                    workspace.as_deref(),
                    &path,
                    &language_id,
                    &text,
                )?;
                Ok(crate::lsp::LspResponse::Ack)
            }
            crate::lsp::LspRequest::DidSave { path, text } => {
                lock(&session.files)?.verify(&path, false, false)?;
                session.lsp.did_save(&path, text.as_deref())?;
                Ok(crate::lsp::LspResponse::Ack)
            }
            crate::lsp::LspRequest::DidClose { path } => {
                lock(&session.files)?.verify(&path, false, false)?;
                session.lsp.did_close(&path)?;
                Ok(crate::lsp::LspResponse::Ack)
            }
            crate::lsp::LspRequest::Completion {
                path,
                line,
                character,
            } => {
                lock(&session.files)?.verify(&path, false, false)?;
                let items = session.lsp.completion(&path, line, character)?;
                Ok(crate::lsp::LspResponse::Completion(items))
            }
            crate::lsp::LspRequest::Hover {
                path,
                line,
                character,
            } => {
                lock(&session.files)?.verify(&path, false, false)?;
                let hover = session.lsp.hover(&path, line, character)?;
                Ok(crate::lsp::LspResponse::Hover(hover))
            }
            crate::lsp::LspRequest::Definition {
                path,
                line,
                character,
            } => {
                lock(&session.files)?.verify(&path, false, false)?;
                let location =
                    session
                        .lsp
                        .definition(workspace.as_deref(), &path, line, character)?;
                Ok(crate::lsp::LspResponse::Definition(location))
            }
            crate::lsp::LspRequest::Shutdown => {
                session.lsp.shutdown();
                Ok(crate::lsp::LspResponse::Ack)
            }
        }
    })
    .await
    .map_err(|_| Error::Io)?
}

#[cfg(any(target_os = "macos", target_os = "linux"))]
fn open_in_browser(url: &tauri::Url) -> Result<()> {
    #[cfg(target_os = "macos")]
    let mut command = std::process::Command::new("/usr/bin/open");
    #[cfg(target_os = "linux")]
    let mut command = std::process::Command::new("xdg-open");
    command.arg(url.as_str());
    launch_browser_command(&mut command)
}

// Some launchers stay alive for the browser's lifetime. Detect immediate failures,
// but release the IPC call and reap the child if it continues running.
#[cfg(any(target_os = "macos", target_os = "linux"))]
fn launch_browser_command(command: &mut std::process::Command) -> Result<()> {
    use std::time::{Duration, Instant};
    let mut child = command.spawn().map_err(|_| Error::Io)?;
    let deadline = Instant::now() + Duration::from_secs(2);
    loop {
        match child.try_wait() {
            Ok(Some(status)) => {
                return if status.success() {
                    Ok(())
                } else {
                    Err(Error::Io)
                };
            }
            Err(_) => {
                std::thread::spawn(move || {
                    let _ = child.wait();
                });
                return Err(Error::Io);
            }
            Ok(None) if Instant::now() >= deadline => {
                std::thread::spawn(move || {
                    let _ = child.wait();
                });
                return Ok(());
            }
            Ok(None) => std::thread::sleep(Duration::from_millis(20)),
        }
    }
}

#[cfg(target_os = "windows")]
fn open_in_browser(url: &tauri::Url) -> Result<()> {
    use std::os::windows::ffi::OsStrExt;
    use windows_sys::Win32::UI::{Shell::ShellExecuteW, WindowsAndMessaging::SW_SHOWNORMAL};
    let value: Vec<u16> = std::ffi::OsStr::new(url.as_str())
        .encode_wide()
        .chain(Some(0))
        .collect();
    // ShellExecuteW uses the system's configured URL handler and returns an error code <= 32.
    let result = unsafe {
        ShellExecuteW(
            std::ptr::null_mut(),
            std::ptr::null(),
            value.as_ptr(),
            std::ptr::null(),
            std::ptr::null(),
            SW_SHOWNORMAL,
        )
    };
    if result as isize <= 32 {
        Err(Error::Io)
    } else {
        Ok(())
    }
}

#[cfg(all(test, any(target_os = "macos", target_os = "linux")))]
mod browser_tests {
    use super::*;
    #[test]
    fn launcher_reports_spawn_and_exit_failures() {
        assert!(
            launch_browser_command(&mut std::process::Command::new(
                "/noir-missing-browser-launcher"
            ))
            .is_err()
        );
        assert!(
            launch_browser_command(std::process::Command::new("/bin/sh").args(["-c", "exit 17"]))
                .is_err()
        );
        assert!(
            launch_browser_command(std::process::Command::new("/bin/sh").args(["-c", "exit 0"]))
                .is_ok()
        );
    }
}

#[tauri::command]
pub async fn project_process(
    window: Webview,
    request: runner::Request,
) -> Result<runner::Response> {
    match request {
        runner::Request::Output { id, cursor } => {
            let process = tauri::async_runtime::spawn_blocking(move || {
                windows::verified_session(&window)?.runner.process(id)
            })
            .await
            .map_err(|_| Error::Io)??;
            Ok(runner::Response::Output(process.output(cursor).await?))
        }
        request => tauri::async_runtime::spawn_blocking(move || {
            let session = windows::verified_session(&window)?;
            process_control(&window, &session, request).map(runner::Response::Status)
        })
        .await
        .map_err(|_| Error::Io)?,
    }
}

#[tauri::command]
pub async fn check_port_in_use(
    window: Webview,
    port: u16,
) -> Result<Option<runner::PortProcessInfo>> {
    windows::verified_session(&window)?;
    tauri::async_runtime::spawn_blocking(move || runner::check_port_in_use(port))
        .await
        .map_err(|_| Error::Io)?
}

#[tauri::command]
pub async fn kill_port_process(window: Webview, pid: u32) -> Result<()> {
    windows::verified_session(&window)?;
    tauri::async_runtime::spawn_blocking(move || runner::kill_port_process(pid))
        .await
        .map_err(|_| Error::Io)?
}

fn process_control(
    window: &Webview,
    session: &Session,
    request: runner::Request,
) -> Result<runner::Status> {
    use runner::Request::*;
    let (action, restart, script, port) = match request {
        Stop { id } => return session.runner.process(id)?.stop(),
        Status { id } => return Ok(session.runner.process(id)?.status()),
        Restart { id } => {
            let process = session.runner.process(id)?;
            (
                process.action,
                Some(id),
                (process.action != CommandKind::Install).then(|| process.script.clone()),
                process.port,
            )
        }
        Run { script, port } => {
            if port == Some(0) {
                return Err(Error::Invalid);
            }
            (
                CommandKind::Run,
                None,
                script.map(|script| script.name().into()),
                port,
            )
        }
        Build {} => (CommandKind::Build, None, None, None),
        Test {} => (CommandKind::Test, None, None, None),
        Install {} => (CommandKind::Install, None, None, None),
        Output { .. } => return Err(Error::Invalid),
    };
    let _dialog = session.dialog.try_lock().map_err(|_| Error::Conflict)?;
    let locale = locale(&window.state::<State>())?;
    session.runner.launch(
        action,
        restart,
        |action| {
            session.live()?;
            let scope = lock(&session.files)?;
            runner::Plan::detect_run(&scope, action, script.as_deref(), port)
        },
        |plan| {
            let question = menu::text(
                locale,
                "Run code from this workspace?",
                "このワークスペースのコードを実行しますか？",
            );
            // Debug formatting escapes line breaks and other control characters in paths.
            let program = format!("{:?}", plan.program()).to_ascii_lowercase();
            let command_line = match plan.port() {
                Some(port) => format!("PORT={port} {program} {}", plan.args_display()),
                None => format!("{program} {}", plan.args_display()),
            };
            let detail = format!("{command_line}\n{:?}", plan.root());
            matches!(
                message(window, question, &detail, Buttons::YesNo),
                Answer::Yes
            )
        },
    )
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Save {
    path: PathBuf,
    content: Text,
    revision: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SaveAs {
    path: PathBuf,
    content: Text,
    open_paths: Vec<PathBuf>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Create {
    parent: PathBuf,
    name: String,
    kind: Kind,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Rename {
    path: PathBuf,
    name: String,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Watch {
    directories: Vec<PathBuf>,
    files: Vec<PathBuf>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Close {
    id: u64,
    close: bool,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SearchWorkspace {
    query: String,
    case_sensitive: bool,
}

#[derive(Serialize)]
#[serde(untagged)]
pub enum Response {
    Scalar { ok: bool, value: Value },
    Failure { ok: bool, error: Error },
}

#[tauri::command]
pub async fn noir(window: Webview, request: Value) -> Response {
    match dispatch_request(window, request).await {
        Ok(value) => Response::Scalar { ok: true, value },
        Err(error) => Response::Failure { ok: false, error },
    }
}

async fn dispatch_request(window: Webview, request: Value) -> Result<Value> {
    let request = serde_json::from_value(request).map_err(|_| Error::Invalid)?;
    if let Request::TerminalRead(id) = request {
        let reader = tauri::async_runtime::spawn_blocking(move || {
            windows::verified_session(&window)?.terminals.reader(id)
        })
        .await
        .map_err(|_| Error::Io)??;
        return json(reader.await?);
    }
    tauri::async_runtime::spawn_blocking(move || {
        let app = window.app_handle();
        let state = app.state::<State>();
        let session = windows::verified_session(&window)?;
        dispatch(&window, &state, &session, request)
    })
    .await
    .map_err(|_| Error::Io)?
}

#[tauri::command]
pub async fn subscribe(window: Webview, events: Channel<Notification>) -> Result<()> {
    tauri::async_runtime::spawn_blocking(move || {
        let session = windows::verified_session(&window)?;
        *lock(&session.events)? = Some(events);
        Ok(())
    })
    .await
    .map_err(|_| Error::Io)?
}

fn json(value: impl Serialize) -> Result<Value> {
    to_value(value).map_err(|_| Error::Io)
}

fn publish(app: &AppHandle, value: Settings, previous: Locale) -> Result<Value> {
    let snapshot = value.clone();
    let owner = app.clone();
    app.run_on_main_thread(move || windows::settings_changed(&owner, &snapshot, previous))
        .map_err(|_| Error::Io)?;
    json(value)
}

fn dispatch(window: &Webview, state: &State, session: &Session, request: Request) -> Result<Value> {
    let app = window.app_handle();
    match request {
        Request::Bootstrap => {
            session.ready()?;
            json(&lock(&state.settings)?.current)
        }
        Request::Project => {
            let project = lock(&session.files)?.root.as_ref().map(|path| Project {
                path: path.clone(),
                name: path
                    .file_name()
                    .unwrap_or(path.as_os_str())
                    .to_string_lossy()
                    .into_owned(),
            });
            json(project)
        }
        Request::DetectProject => {
            let scope = lock(&session.files)?;
            let root = scope.root.as_deref().ok_or(Error::Outside)?;
            json(project_detection::detect(&scope, root)?)
        }
        Request::TerminalShells => {
            let scope = lock(&session.files)?;
            let root = scope.root.as_deref().ok_or(Error::Outside)?;
            json(terminal::available(root))
        }
        Request::TerminalOpen(input) => {
            let scope = lock(&session.files)?;
            let root = scope.root.as_deref().ok_or(Error::Outside)?;
            scope.verify(root, true, false)?;
            if !root.metadata()?.is_dir() {
                return Err(Error::Missing);
            }
            json(session.terminals.open(root, input)?)
        }
        Request::TerminalRead(_) => Err(Error::Invalid),
        Request::TerminalWrite(input) => json(session.terminals.write(input)?),
        Request::TerminalResize(input) => json(session.terminals.resize(input)?),
        Request::TerminalClose(id) => json(session.terminals.close(id)?),
        Request::OpenFolder => {
            let _dialog = lock(&session.dialog)?;
            let locale = locale(state)?;
            let selection = app
                .dialog()
                .file()
                .set_parent(&window.window())
                .set_title(menu::label(locale, "openFolder"))
                .blocking_pick_folder();
            let Some(selected) = selection else {
                return json(());
            };
            open_project(
                window,
                state,
                session,
                &selected.into_path().map_err(|_| Error::Invalid)?,
                false,
            )
        }
        Request::OpenRecent(path) => {
            if !lock(&state.settings)?
                .current
                .recent
                .iter()
                .any(|recent| recent.path.as_os_str() == path.as_os_str())
            {
                return Err(Error::Outside);
            }
            open_project(window, state, session, &path, true)
        }
        Request::OpenFile => {
            let _dialog = lock(&session.dialog)?;
            let locale = locale(state)?;
            let selection = app
                .dialog()
                .file()
                .set_parent(&window.window())
                .set_title(menu::label(locale, "openFile"))
                .blocking_pick_file();
            let Some(selected) = selection else {
                return json(());
            };
            session.live()?;
            let path = selected.into_path().map_err(|_| Error::Invalid)?;
            json(files::open(&mut *lock(&session.files)?, &path)?)
        }
        Request::List(path) => json(files::list(&*lock(&session.files)?, &path)?),
        Request::WorkspaceFiles => json(files::list_workspace_files(&*lock(&session.files)?)?),
        Request::SearchWorkspace(input) => json(files::search_workspace(
            &*lock(&session.files)?,
            &input.query,
            input.case_sensitive,
        )?),
        Request::Read(path) => json(files::read(&*lock(&session.files)?, &path)?),
        Request::Save(input) => {
            let _mutation = lock(&state.mutations)?;
            session.live()?;
            json(files::save(
                &*lock(&session.files)?,
                &input.path,
                &input.content,
                &input.revision,
            )?)
        }
        Request::SaveAs(input) => save_as(window, state, session, input),
        Request::Create(input) => {
            let _mutation = lock(&state.mutations)?;
            session.live()?;
            json(files::create(
                &*lock(&session.files)?,
                &input.parent,
                input.name,
                input.kind,
            )?)
        }
        Request::Rename(input) => {
            let _mutation = lock(&state.mutations)?;
            session.live()?;
            json(files::rename(
                &mut *lock(&session.files)?,
                &input.path,
                input.name,
            )?)
        }
        Request::Trash(path) => {
            let _dialog = lock(&session.dialog)?;
            files::mutable(&*lock(&session.files)?, &path)?;
            let locale = locale(state)?;
            let title = menu::text(locale, "Move to Trash", "ゴミ箱に移動");
            let question = menu::text(
                locale,
                "Move this item to the Trash?",
                "この項目をゴミ箱に移動しますか？",
            );
            if !confirm(window, locale, question, title, &path) {
                return json(false);
            }
            let _mutation = lock(&state.mutations)?;
            session.live()?;
            files::mutable(&*lock(&session.files)?, &path)?;
            trash::delete(path).map_err(|_| Error::Io)?;
            json(true)
        }
        Request::Watch(input) => {
            let mut watcher = lock(&session.watcher)?;
            if input.directories.is_empty() && input.files.is_empty() {
                *watcher = None;
                return json(());
            }
            if watcher.is_none() {
                let app = window.app_handle().clone();
                let report = app.clone();
                let label = window.label().to_owned();
                let error_label = label.clone();
                *watcher = Some(WorkspaceWatcher::new(
                    move |paths| {
                        let _ = windows::emit(&app, &label, Notification::FilesChanged(paths));
                    },
                    move || {
                        let _ = windows::emit(
                            &report,
                            &error_label,
                            Notification::WatchFailed(Error::Io),
                        );
                    },
                )?);
            }
            watcher.as_mut().ok_or(Error::Io)?.update(
                &*lock(&session.files)?,
                input.directories,
                input.files,
            )?;
            json(())
        }
        Request::Settings(patch) => {
            let mut settings = lock(&state.settings)?;
            let previous = settings.current.preferences.locale;
            publish(app, settings.update(patch)?, previous)
        }
        Request::NewWindow => {
            windows::create(app, None)?;
            json(())
        }
        Request::CloseDecision(input) => {
            windows::close_decision(window, session, input.id, input.close)?;
            json(())
        }
        Request::ConfirmUnsaved(detail) => {
            if detail.encode_utf16().count() > 512 {
                return Err(Error::Invalid);
            }
            let _dialog = lock(&session.dialog)?;
            let locale = locale(state)?;
            let question = menu::text(
                locale,
                "Save changes before closing?",
                "閉じる前に変更を保存しますか？",
            );
            let save = menu::label(locale, "save");
            let discard = menu::text(locale, "Discard", "破棄");
            let cancel = menu::text(locale, "Cancel", "キャンセル");
            let answer = message(
                window,
                question,
                &detail,
                Buttons::YesNoCancelCustom(save.into(), discard.into(), cancel.into()),
            );
            json(match answer {
                Answer::Yes => "save",
                Answer::No => "discard",
                Answer::Custom(label) if label == save => "save",
                Answer::Custom(label) if label == discard => "discard",
                _ => "cancel",
            })
        }
    }
}

fn locale(state: &State) -> Result<Locale> {
    Ok(lock(&state.settings)?.current.preferences.locale)
}

fn open_project(
    window: &Webview,
    state: &State,
    session: &Session,
    path: &Path,
    recent: bool,
) -> Result<Value> {
    let project = Project::from_path(picked(path, false)?)?;
    if recent && project.path.as_os_str() != path.as_os_str() {
        return Err(Error::Outside);
    }
    session.live()?;
    let mut scope = lock(&session.files)?;
    let separate = scope
        .root
        .as_ref()
        .is_some_and(|current| current != &project.path);
    if !separate && scope.root.as_ref() != Some(&project.path) {
        scope.root = Some(project.path.clone());
        drop(scope);
        *lock(&session.watcher)? = None;
        session.lsp.shutdown();
    } else {
        drop(scope);
    }
    if separate {
        windows::create(window.app_handle(), Some(project.path.clone()))?;
    }
    let mut settings = lock(&state.settings)?;
    let previous = settings.current.preferences.locale;
    if let Err(error) = settings
        .remember(project.clone())
        .and_then(|value| publish(window.app_handle(), value, previous))
    {
        tracing::warn!(%error, "Could not update recent projects");
    }
    json(project)
}

fn save_as(window: &Webview, state: &State, session: &Session, input: SaveAs) -> Result<Value> {
    if input.open_paths.len() > 1000 {
        return Err(Error::Invalid);
    }
    lock(&session.files)?.verify(&input.path, false, true)?;
    let _dialog = lock(&session.dialog)?;
    let locale = locale(state)?;
    let path = input.path;
    let suggested = path
        .file_name()
        .and_then(|name| name.to_str())
        .ok_or(Error::Invalid)?;
    let selection = window
        .app_handle()
        .dialog()
        .file()
        .set_parent(&window.window())
        .set_title(menu::label(locale, "saveAs"))
        .set_directory(path.parent().ok_or(Error::Invalid)?)
        .set_file_name(suggested)
        .blocking_save_file();
    let Some(selected) = selection else {
        return json(());
    };
    let selected = selected.into_path().map_err(|_| Error::Invalid)?;
    let (target, revision) = files::target_info(&selected)?;
    if input.open_paths.iter().any(|path| {
        path == &target
            || cfg!(any(target_os = "windows", target_os = "macos"))
                && path.to_string_lossy().to_lowercase() == target.to_string_lossy().to_lowercase()
    }) {
        return Err(Error::OpenTarget);
    }
    if revision.is_some()
        && !confirm(
            window,
            locale,
            menu::text(
                locale,
                "Replace the existing file?",
                "既存のファイルを置き換えますか？",
            ),
            menu::text(locale, "Replace File", "ファイルを置き換える"),
            &target,
        )
    {
        return json(());
    }
    let _mutation = lock(&state.mutations)?;
    session.live()?;
    json(files::save_picked(
        &mut *lock(&session.files)?,
        &target,
        &input.content,
        revision.as_deref(),
    )?)
}

fn message(window: &Webview, question: &str, detail: &str, buttons: Buttons) -> Answer {
    window
        .app_handle()
        .dialog()
        .message(format!("{question}\n\n{detail}"))
        .title("NoirCodeEditor")
        .parent(&window.window())
        .kind(MessageDialogKind::Warning)
        .buttons(buttons)
        .blocking_show_with_result()
}

fn confirm(window: &Webview, locale: Locale, question: &str, action: &str, path: &Path) -> bool {
    let detail = path
        .file_name()
        .unwrap_or(path.as_os_str())
        .to_string_lossy();
    let cancel = menu::text(locale, "Cancel", "キャンセル");
    match message(
        window,
        question,
        &detail,
        Buttons::OkCancelCustom(action.into(), cancel.into()),
    ) {
        Answer::Ok => true,
        Answer::Custom(label) => label == action,
        _ => false,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rejects_unknown_operations_fields_and_mismatched_types() {
        for request in [
            r#"{"operation":"shell","input":"run"}"#,
            r#"{"operation":"terminalOpen","input":{"shell":"/tmp/custom","size":{"cols":80,"rows":24}}}"#,
            r#"{"operation":"terminalOpen","input":{"size":{"cols":80,"rows":24},"cwd":"/tmp"}}"#,
            r#"{"operation":"terminalWrite","input":{"id":1,"bytes":[256]}}"#,
            r#"{"operation":"terminalWrite","input":{"id":1,"bytes":[1],"window":"editor-2"}}"#,
            r#"{"operation":"read","input":5}"#,
            r#"{"operation":"create","input":{"parent":"/demo","name":"item","kind":"file","window":"editor-2"}}"#,
            r#"{"operation":"watch","input":{"directories":[],"files":[],"recursive":true}}"#,
            r#"{"operation":"closeDecision","input":{"id":-1,"close":true}}"#,
        ] {
            assert!(
                serde_json::from_str::<Request>(request).is_err(),
                "{request}"
            );
        }
        assert!(matches!(
            serde_json::from_str::<Request>(r#"{"operation":"bootstrap"}"#),
            Ok(Request::Bootstrap)
        ));
    }
}
