use crate::{
    desktop::windows::{self, Notification},
    error::{Error, Result},
};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::{
    collections::HashMap,
    env,
    io::{BufRead, BufReader, BufWriter, Write},
    path::{Path, PathBuf},
    process::{Child, ChildStdin, Command, Stdio},
    sync::{
        Arc, Mutex,
        atomic::{AtomicI64, Ordering},
        mpsc,
    },
    thread::{self, JoinHandle},
    time::Duration,
};
use tauri::{AppHandle, Manager};
use url::Url;

const MAX_CONTENT_LENGTH: usize = 32 * 1024 * 1024;
const INITIALIZE_TIMEOUT: Duration = Duration::from_secs(10);
const REQUEST_TIMEOUT: Duration = Duration::from_secs(5);
const SHUTDOWN_TIMEOUT: Duration = Duration::from_millis(1200);
const MAX_COMPLETION_ITEMS: usize = 100;

#[derive(Clone, Copy, Debug, Deserialize, Serialize, Eq, Hash, PartialEq)]
#[serde(rename_all = "camelCase")]
pub enum LanguageServerKind {
    TypeScript,
    Python,
    Rust,
    Html,
    Css,
    Json,
    Java,
    Go,
}

pub struct ServerCandidate {
    pub binary: &'static str,
    pub args: &'static [&'static str],
}

impl LanguageServerKind {
    pub fn candidates(self) -> &'static [ServerCandidate] {
        match self {
            Self::TypeScript => &[ServerCandidate {
                binary: "typescript-language-server",
                args: &["--stdio"],
            }],
            Self::Python => &[
                ServerCandidate {
                    binary: "pyright-langserver",
                    args: &["--stdio"],
                },
                ServerCandidate {
                    binary: "pylsp",
                    args: &[],
                },
            ],
            Self::Rust => &[ServerCandidate {
                binary: "rust-analyzer",
                args: &[],
            }],
            Self::Html => &[ServerCandidate {
                binary: "vscode-html-language-server",
                args: &["--stdio"],
            }],
            Self::Css => &[ServerCandidate {
                binary: "vscode-css-language-server",
                args: &["--stdio"],
            }],
            Self::Json => &[ServerCandidate {
                binary: "vscode-json-language-server",
                args: &["--stdio"],
            }],
            Self::Java => &[ServerCandidate {
                binary: "jdtls",
                args: &[],
            }],
            Self::Go => &[ServerCandidate {
                binary: "gopls",
                args: &[],
            }],
        }
    }

    pub fn from_path(path: &Path) -> Option<Self> {
        let ext = path.extension()?.to_str()?.to_ascii_lowercase();
        match ext.as_str() {
            "ts" | "tsx" | "mts" | "cts" | "js" | "jsx" | "mjs" | "cjs" => Some(Self::TypeScript),
            "py" => Some(Self::Python),
            "rs" => Some(Self::Rust),
            "html" | "htm" => Some(Self::Html),
            "css" | "scss" => Some(Self::Css),
            "json" => Some(Self::Json),
            "java" => Some(Self::Java),
            "go" => Some(Self::Go),
            _ => None,
        }
    }
}

#[derive(Clone, Copy, Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum LspState {
    NotInstalled,
    Starting,
    Running,
    Stopped,
    Error,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LspStatus {
    pub language: LanguageServerKind,
    pub state: LspState,
    pub executable: Option<String>,
    pub message: Option<String>,
}

impl LspStatus {
    fn not_installed(language: LanguageServerKind) -> Self {
        Self {
            language,
            state: LspState::NotInstalled,
            executable: None,
            message: None,
        }
    }

    fn stopped(language: LanguageServerKind) -> Self {
        Self {
            language,
            state: LspState::Stopped,
            executable: None,
            message: None,
        }
    }
}

#[derive(Clone, Copy, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LspPosition {
    pub line: u32,
    pub character: u32,
}

#[derive(Clone, Copy, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LspRange {
    pub start: LspPosition,
    pub end: LspPosition,
}

#[derive(Clone, Copy, Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum DiagnosticSeverity {
    Error,
    Warning,
    Information,
    Hint,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LspDiagnostic {
    pub range: LspRange,
    pub severity: DiagnosticSeverity,
    pub message: String,
    pub source: Option<String>,
    pub code: Option<String>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LspDiagnosticsEvent {
    pub language: LanguageServerKind,
    pub path: String,
    pub diagnostics: Vec<LspDiagnostic>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LspCompletionItem {
    pub label: String,
    pub kind: Option<u32>,
    pub detail: Option<String>,
    pub documentation: Option<String>,
    pub insert_text: Option<String>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LspHover {
    pub contents: String,
    pub range: Option<LspRange>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LspLocation {
    pub path: String,
    pub line: u32,
    pub column: u32,
}

#[derive(Clone, Copy, Debug, Deserialize, Serialize, Eq, Hash, PartialEq)]
#[serde(rename_all = "camelCase")]
pub enum ManagedServerId {
    Typescript,
    Web,
    Python,
    Rust,
    Go,
    Java,
}

impl ManagedServerId {
    pub const ALL: &'static [Self] = &[
        Self::Typescript,
        Self::Web,
        Self::Python,
        Self::Rust,
        Self::Go,
        Self::Java,
    ];

    pub fn dir_name(self) -> &'static str {
        match self {
            Self::Typescript => "typescript",
            Self::Web => "web",
            Self::Python => "python",
            Self::Rust => "rust",
            Self::Go => "go",
            Self::Java => "java",
        }
    }

    pub fn languages(self) -> &'static [LanguageServerKind] {
        match self {
            Self::Typescript => &[LanguageServerKind::TypeScript],
            Self::Web => &[
                LanguageServerKind::Html,
                LanguageServerKind::Css,
                LanguageServerKind::Json,
            ],
            Self::Python => &[LanguageServerKind::Python],
            Self::Rust => &[LanguageServerKind::Rust],
            Self::Go => &[LanguageServerKind::Go],
            Self::Java => &[LanguageServerKind::Java],
        }
    }

    pub fn npm_packages(self) -> Option<&'static [&'static str]> {
        match self {
            Self::Typescript => Some(&["typescript-language-server", "typescript"]),
            Self::Web => Some(&["vscode-langservers-extracted"]),
            Self::Python => Some(&["pyright"]),
            Self::Rust | Self::Go | Self::Java => None,
        }
    }

    pub fn guide_url(self) -> &'static str {
        match self {
            Self::Typescript => {
                "https://github.com/typescript-language-server/typescript-language-server"
            }
            Self::Web => "https://github.com/hrsh7th/vscode-langservers-extracted",
            Self::Python => "https://github.com/microsoft/pyright",
            Self::Rust => "https://rust-analyzer.github.io/",
            Self::Go => "https://pkg.go.dev/golang.org/x/tools/gopls",
            Self::Java => "https://github.com/eclipse-jdtls/eclipse.jdt.ls",
        }
    }

    pub fn guide_command(self) -> Option<&'static str> {
        match self {
            Self::Typescript => Some("npm install -g typescript-language-server typescript"),
            Self::Web => Some("npm install -g vscode-langservers-extracted"),
            Self::Python => Some("npm install -g pyright"),
            Self::Rust => Some("rustup component add rust-analyzer"),
            Self::Go => Some("go install golang.org/x/tools/gopls@latest"),
            Self::Java => None,
        }
    }
}

#[derive(Clone, Copy, Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum ServerInstallSource {
    NotInstalled,
    Managed,
    System,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LspServerInfo {
    pub id: ManagedServerId,
    pub languages: Vec<LanguageServerKind>,
    pub source: ServerInstallSource,
    pub manageable: bool,
    pub auto_installable: bool,
    pub can_uninstall: bool,
    pub executable: Option<String>,
    pub running: bool,
    pub guide_url: String,
    pub guide_command: Option<String>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(tag = "outcome", rename_all = "camelCase")]
pub enum LspInstallResult {
    Installed {
        server: LspServerInfo,
    },
    Manual {
        server: LspServerInfo,
        url: String,
        command: Option<String>,
        message: String,
    },
    Failed {
        server: LspServerInfo,
        message: String,
    },
}

#[derive(Deserialize)]
#[serde(tag = "operation", rename_all = "camelCase", deny_unknown_fields)]
pub enum LspRequest {
    Ensure {
        language: LanguageServerKind,
    },
    Status {
        language: LanguageServerKind,
    },
    ListServers,
    InstallServer {
        id: ManagedServerId,
    },
    UninstallServer {
        id: ManagedServerId,
    },
    #[serde(rename_all = "camelCase")]
    DidOpen {
        path: PathBuf,
        language_id: String,
        text: String,
    },
    #[serde(rename_all = "camelCase")]
    DidChange {
        path: PathBuf,
        language_id: String,
        text: String,
    },
    #[serde(rename_all = "camelCase")]
    DidSave {
        path: PathBuf,
        text: Option<String>,
    },
    #[serde(rename_all = "camelCase")]
    DidClose {
        path: PathBuf,
    },
    #[serde(rename_all = "camelCase")]
    Completion {
        path: PathBuf,
        line: u32,
        character: u32,
    },
    #[serde(rename_all = "camelCase")]
    Hover {
        path: PathBuf,
        line: u32,
        character: u32,
    },
    #[serde(rename_all = "camelCase")]
    Definition {
        path: PathBuf,
        line: u32,
        character: u32,
    },
    Shutdown,
}

#[derive(Serialize)]
#[serde(tag = "type", content = "value", rename_all = "camelCase")]
pub enum LspResponse {
    Status(LspStatus),
    Servers(Vec<LspServerInfo>),
    Install(LspInstallResult),
    Completion(Vec<LspCompletionItem>),
    Hover(Option<LspHover>),
    Definition(Option<LspLocation>),
    Ack,
}

#[derive(Default)]
pub struct LspManager {
    servers: Mutex<HashMap<LanguageServerKind, Arc<LspClient>>>,
    workspace: Mutex<Option<PathBuf>>,
}

impl LspManager {
    pub fn ensure(
        &self,
        app: &AppHandle,
        label: &str,
        workspace: Option<&Path>,
        language: LanguageServerKind,
    ) -> LspStatus {
        let next_workspace = workspace.map(Path::to_path_buf);
        let workspace_changed = {
            let mut current = self.workspace.lock().unwrap_or_else(|p| p.into_inner());
            if *current != next_workspace {
                *current = next_workspace.clone();
                true
            } else {
                false
            }
        };
        if workspace_changed {
            self.shutdown();
        }

        if let Some(existing) = self
            .servers
            .lock()
            .unwrap_or_else(|p| p.into_inner())
            .get(&language)
            .cloned()
        {
            let status = existing.status();
            if matches!(status.state, LspState::Running | LspState::Starting) {
                return status;
            }
        }

        let app_data_dir = app.path().app_data_dir().ok();
        let Some((executable, args)) =
            resolve_server_candidate(app_data_dir.as_deref(), workspace, language)
        else {
            let status = LspStatus::not_installed(language);
            let _ = windows::emit(app, label, Notification::LspStatus(status.clone()));
            return status;
        };

        let client = match LspClient::start(
            app.clone(),
            label.to_string(),
            language,
            &executable,
            args,
            workspace,
        ) {
            Ok(client) => Arc::new(client),
            Err(message) => {
                let status = LspStatus {
                    language,
                    state: LspState::Error,
                    executable: Some(executable.to_string_lossy().into_owned()),
                    message: Some(message),
                };
                let _ = windows::emit(app, label, Notification::LspStatus(status.clone()));
                return status;
            }
        };

        let status = client.status();
        self.servers
            .lock()
            .unwrap_or_else(|p| p.into_inner())
            .insert(language, client);
        let _ = windows::emit(app, label, Notification::LspStatus(status.clone()));
        status
    }

    pub fn status(
        &self,
        app_data_dir: Option<&Path>,
        workspace: Option<&Path>,
        language: LanguageServerKind,
    ) -> LspStatus {
        if let Some(client) = self
            .servers
            .lock()
            .unwrap_or_else(|p| p.into_inner())
            .get(&language)
            .cloned()
        {
            return client.status();
        }
        if resolve_server_candidate(app_data_dir, workspace, language).is_none() {
            LspStatus::not_installed(language)
        } else {
            LspStatus::stopped(language)
        }
    }

    pub fn list_servers(
        &self,
        app_data_dir: Option<&Path>,
        workspace: Option<&Path>,
    ) -> Vec<LspServerInfo> {
        ManagedServerId::ALL
            .iter()
            .map(|&id| self.server_info(app_data_dir, workspace, id))
            .collect()
    }

    pub fn server_info(
        &self,
        app_data_dir: Option<&Path>,
        workspace: Option<&Path>,
        id: ManagedServerId,
    ) -> LspServerInfo {
        let mut source = ServerInstallSource::NotInstalled;
        let mut executable = None;
        let mut running = false;

        let map = self.servers.lock().unwrap_or_else(|p| p.into_inner());
        for &lang in id.languages() {
            if let Some(client) = map.get(&lang) {
                let st = client.status();
                if matches!(st.state, LspState::Running | LspState::Starting) {
                    running = true;
                }
            }
            if let Some((path, _, found_source)) =
                resolve_server_with_source(app_data_dir, workspace, lang)
            {
                if executable.is_none() {
                    executable = Some(path.to_string_lossy().into_owned());
                }
                if found_source == ServerInstallSource::Managed
                    || source == ServerInstallSource::NotInstalled
                {
                    source = found_source;
                }
            }
        }
        drop(map);

        let managed_dir_exists = managed_server_dir(app_data_dir, id)
            .map(|dir| dir.is_dir())
            .unwrap_or(false);
        if managed_dir_exists && source == ServerInstallSource::NotInstalled {
            source = ServerInstallSource::Managed;
        }

        let has_npm = id.npm_packages().is_some();
        let has_rustup =
            id == ManagedServerId::Rust && resolve_binary_in_path("rustup").is_some();
        let auto_installable = has_npm || has_rustup;
        let manageable = has_npm || id == ManagedServerId::Rust || managed_dir_exists;
        let can_uninstall = managed_dir_exists && source == ServerInstallSource::Managed;

        LspServerInfo {
            id,
            languages: id.languages().to_vec(),
            source,
            manageable,
            auto_installable,
            can_uninstall,
            executable,
            running,
            guide_url: id.guide_url().to_string(),
            guide_command: id.guide_command().map(ToOwned::to_owned),
        }
    }

    pub fn install_server(
        &self,
        app: &AppHandle,
        label: &str,
        app_data_dir: Option<&Path>,
        workspace: Option<&Path>,
        id: ManagedServerId,
    ) -> LspInstallResult {
        if let Some(packages) = id.npm_packages() {
            let Some(npm) = resolve_binary_in_path("npm") else {
                let server = self.server_info(app_data_dir, workspace, id);
                return LspInstallResult::Manual {
                    server,
                    url: id.guide_url().to_string(),
                    command: id.guide_command().map(ToOwned::to_owned),
                    message: "npm was not found in PATH.".to_string(),
                };
            };

            let Some(target_dir) = managed_server_dir(app_data_dir, id) else {
                let server = self.server_info(app_data_dir, workspace, id);
                return LspInstallResult::Failed {
                    server,
                    message: "Could not resolve Noir application data directory.".to_string(),
                };
            };

            if let Err(error) = std::fs::create_dir_all(&target_dir) {
                let server = self.server_info(app_data_dir, workspace, id);
                return LspInstallResult::Failed {
                    server,
                    message: format!("Failed to create server directory: {error}"),
                };
            }

            let mut command = Command::new(&npm);
            clean_npm_env(&mut command);
            command
                .arg("install")
                .arg("--prefix")
                .arg(&target_dir)
                .arg("--no-audit")
                .arg("--no-fund")
                .args(packages)
                .stdin(Stdio::null())
                .stdout(Stdio::piped())
                .stderr(Stdio::piped());

            #[cfg(windows)]
            {
                use std::os::windows::process::CommandExt;
                const CREATE_NO_WINDOW: u32 = 0x0800_0000;
                command.creation_flags(CREATE_NO_WINDOW);
            }

            match command.output() {
                Ok(output) if output.status.success() => {
                    for &lang in id.languages() {
                        self.ensure(app, label, workspace, lang);
                    }
                    let server = self.server_info(app_data_dir, workspace, id);
                    return LspInstallResult::Installed { server };
                }
                Ok(output) => {
                    let stderr = String::from_utf8_lossy(&output.stderr).trim().to_string();
                    let stdout = String::from_utf8_lossy(&output.stdout).trim().to_string();
                    let detail = if !stderr.is_empty() { stderr } else { stdout };
                    let server = self.server_info(app_data_dir, workspace, id);
                    return LspInstallResult::Failed {
                        server,
                        message: if detail.is_empty() {
                            format!("npm install exited with status {}", output.status)
                        } else {
                            detail
                        },
                    };
                }
                Err(error) => {
                    let server = self.server_info(app_data_dir, workspace, id);
                    return LspInstallResult::Failed {
                        server,
                        message: format!("Failed to run npm install: {error}"),
                    };
                }
            }
        }

        if id == ManagedServerId::Rust
            && let Some(rustup) = resolve_binary_in_path("rustup")
        {
            let mut command = Command::new(&rustup);
            command
                .args(["component", "add", "rust-analyzer"])
                .stdin(Stdio::null())
                .stdout(Stdio::piped())
                .stderr(Stdio::piped());

            #[cfg(windows)]
            {
                use std::os::windows::process::CommandExt;
                const CREATE_NO_WINDOW: u32 = 0x0800_0000;
                command.creation_flags(CREATE_NO_WINDOW);
            }

            match command.output() {
                Ok(output) if output.status.success() => {
                    for &lang in id.languages() {
                        self.ensure(app, label, workspace, lang);
                    }
                    let server = self.server_info(app_data_dir, workspace, id);
                    return LspInstallResult::Installed { server };
                }
                Ok(output) => {
                    let stderr = String::from_utf8_lossy(&output.stderr).trim().to_string();
                    let server = self.server_info(app_data_dir, workspace, id);
                    return LspInstallResult::Failed {
                        server,
                        message: if stderr.is_empty() {
                            format!("rustup exited with status {}", output.status)
                        } else {
                            stderr
                        },
                    };
                }
                Err(error) => {
                    let server = self.server_info(app_data_dir, workspace, id);
                    return LspInstallResult::Failed {
                        server,
                        message: format!("Failed to run rustup: {error}"),
                    };
                }
            }
        }

        let server = self.server_info(app_data_dir, workspace, id);
        LspInstallResult::Manual {
            server,
            url: id.guide_url().to_string(),
            command: id.guide_command().map(ToOwned::to_owned),
            message: "Automatic installation is not available for this language server."
                .to_string(),
        }
    }

    pub fn uninstall_server(
        &self,
        app: &AppHandle,
        label: &str,
        app_data_dir: Option<&Path>,
        workspace: Option<&Path>,
        id: ManagedServerId,
    ) -> Result<LspServerInfo> {
        let mut to_stop = Vec::new();
        {
            let mut map = self.servers.lock().unwrap_or_else(|p| p.into_inner());
            for &lang in id.languages() {
                if let Some(client) = map.remove(&lang) {
                    to_stop.push((lang, client));
                }
            }
        }
        for (_, client) in to_stop {
            client.shutdown();
        }

        if let Some(target_dir) = managed_server_dir(app_data_dir, id)
            && let Ok(meta) = std::fs::symlink_metadata(&target_dir)
        {
            if meta.file_type().is_symlink() {
                return Err(Error::Link);
            }
            if meta.is_dir() {
                std::fs::remove_dir_all(&target_dir).map_err(|_| Error::Io)?;
            }
        }

        for &lang in id.languages() {
            let status = self.status(app_data_dir, workspace, lang);
            let _ = windows::emit(app, label, Notification::LspStatus(status));
        }

        Ok(self.server_info(app_data_dir, workspace, id))
    }

    pub fn did_open(
        &self,
        app: &AppHandle,
        label: &str,
        workspace: Option<&Path>,
        path: &Path,
        language_id: &str,
        text: &str,
    ) -> Result<()> {
        let Some(language) = LanguageServerKind::from_path(path) else {
            return Ok(());
        };
        let status = self.ensure(app, label, workspace, language);
        if status.state != LspState::Running {
            return Ok(());
        }
        if let Some(client) = self.client(language) {
            client.did_open(path, language_id, text)?;
        }
        Ok(())
    }

    pub fn did_change(
        &self,
        app: &AppHandle,
        label: &str,
        workspace: Option<&Path>,
        path: &Path,
        language_id: &str,
        text: &str,
    ) -> Result<()> {
        let Some(language) = LanguageServerKind::from_path(path) else {
            return Ok(());
        };
        let status = self.ensure(app, label, workspace, language);
        if status.state != LspState::Running {
            return Ok(());
        }
        if let Some(client) = self.client(language) {
            client.did_change(path, language_id, text)?;
        }
        Ok(())
    }

    pub fn did_save(&self, path: &Path, text: Option<&str>) -> Result<()> {
        let Some(language) = LanguageServerKind::from_path(path) else {
            return Ok(());
        };
        if let Some(client) = self.client(language) {
            client.did_save(path, text)?;
        }
        Ok(())
    }

    pub fn did_close(&self, path: &Path) -> Result<()> {
        let Some(language) = LanguageServerKind::from_path(path) else {
            return Ok(());
        };
        if let Some(client) = self.client(language) {
            client.did_close(path)?;
        }
        Ok(())
    }

    pub fn completion(
        &self,
        path: &Path,
        line: u32,
        character: u32,
    ) -> Result<Vec<LspCompletionItem>> {
        let Some(language) = LanguageServerKind::from_path(path) else {
            return Ok(Vec::new());
        };
        let Some(client) = self.client(language) else {
            return Ok(Vec::new());
        };
        if client.status().state != LspState::Running {
            return Ok(Vec::new());
        }
        Ok(client.completion(path, line, character))
    }

    pub fn hover(&self, path: &Path, line: u32, character: u32) -> Result<Option<LspHover>> {
        let Some(language) = LanguageServerKind::from_path(path) else {
            return Ok(None);
        };
        let Some(client) = self.client(language) else {
            return Ok(None);
        };
        if client.status().state != LspState::Running {
            return Ok(None);
        }
        Ok(client.hover(path, line, character))
    }

    pub fn definition(
        &self,
        workspace: Option<&Path>,
        path: &Path,
        line: u32,
        character: u32,
    ) -> Result<Option<LspLocation>> {
        let Some(language) = LanguageServerKind::from_path(path) else {
            return Ok(None);
        };
        let Some(client) = self.client(language) else {
            return Ok(None);
        };
        if client.status().state != LspState::Running {
            return Ok(None);
        }
        Ok(client.definition(workspace, path, line, character))
    }

    pub fn shutdown(&self) {
        let clients: Vec<Arc<LspClient>> = {
            let mut map = self.servers.lock().unwrap_or_else(|p| p.into_inner());
            map.drain().map(|(_, client)| client).collect()
        };
        for client in clients {
            client.shutdown();
        }
    }

    fn client(&self, language: LanguageServerKind) -> Option<Arc<LspClient>> {
        self.servers
            .lock()
            .unwrap_or_else(|p| p.into_inner())
            .get(&language)
            .cloned()
    }
}

struct LspClient {
    language: LanguageServerKind,
    child: Mutex<Option<Child>>,
    writer: Arc<Mutex<Option<BufWriter<ChildStdin>>>>,
    next_id: AtomicI64,
    pending: Arc<Mutex<HashMap<i64, mpsc::Sender<Value>>>>,
    documents: Mutex<HashMap<String, i32>>,
    status: Arc<Mutex<LspStatus>>,
    reader_thread: Mutex<Option<JoinHandle<()>>>,
}

impl LspClient {
    fn start(
        app: AppHandle,
        label: String,
        language: LanguageServerKind,
        executable: &Path,
        args: &[&str],
        workspace: Option<&Path>,
    ) -> std::result::Result<Self, String> {
        let mut command = Command::new(executable);
        command
            .args(args)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null());
        if let Some(root) = workspace {
            command.current_dir(root);
        }
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            const CREATE_NO_WINDOW: u32 = 0x0800_0000;
            command.creation_flags(CREATE_NO_WINDOW);
        }

        let mut child = command
            .spawn()
            .map_err(|error| format!("Failed to start language server: {error}"))?;
        let stdin = child
            .stdin
            .take()
            .ok_or_else(|| "Failed to open language server stdin".to_string())?;
        let stdout = child
            .stdout
            .take()
            .ok_or_else(|| "Failed to open language server stdout".to_string())?;

        let writer = Arc::new(Mutex::new(Some(BufWriter::new(stdin))));
        let pending: Arc<Mutex<HashMap<i64, mpsc::Sender<Value>>>> =
            Arc::new(Mutex::new(HashMap::new()));
        let status = Arc::new(Mutex::new(LspStatus {
            language,
            state: LspState::Starting,
            executable: Some(executable.to_string_lossy().into_owned()),
            message: None,
        }));

        let reader_writer = Arc::clone(&writer);
        let reader_pending = Arc::clone(&pending);
        let reader_status = Arc::clone(&status);
        let reader_app = app.clone();
        let reader_label = label.clone();

        let reader_thread = thread::Builder::new()
            .name(format!("noir-lsp-{language:?}"))
            .spawn(move || {
                let mut reader = BufReader::new(stdout);
                loop {
                    match read_message(&mut reader) {
                        Ok(Some(message)) => handle_incoming_message(
                            &reader_app,
                            &reader_label,
                            language,
                            &reader_writer,
                            &reader_pending,
                            message,
                        ),
                        Ok(None) => break,
                        Err(error) => {
                            tracing::warn!(%error, "LSP reader stopped");
                            break;
                        }
                    }
                }
                let mut guard = reader_status.lock().unwrap_or_else(|p| p.into_inner());
                if guard.state != LspState::Stopped {
                    guard.state = LspState::Stopped;
                    let _ = windows::emit(
                        &reader_app,
                        &reader_label,
                        Notification::LspStatus(guard.clone()),
                    );
                }
            })
            .map_err(|error| format!("Failed to spawn LSP reader thread: {error}"))?;

        let client = Self {
            language,
            child: Mutex::new(Some(child)),
            writer,
            next_id: AtomicI64::new(1),
            pending,
            documents: Mutex::new(HashMap::new()),
            status,
            reader_thread: Mutex::new(Some(reader_thread)),
        };

        if let Err(error) = client.initialize(workspace) {
            client.shutdown();
            return Err(error);
        }

        {
            let mut guard = client.status.lock().unwrap_or_else(|p| p.into_inner());
            guard.state = LspState::Running;
            guard.message = None;
        }

        Ok(client)
    }

    fn status(&self) -> LspStatus {
        self.status.lock().unwrap_or_else(|p| p.into_inner()).clone()
    }

    fn initialize(&self, workspace: Option<&Path>) -> std::result::Result<(), String> {
        let root_uri = workspace
            .and_then(|root| Url::from_file_path(root).ok())
            .map(|url| url.to_string());
        let workspace_folders = workspace.and_then(|root| {
            let uri = Url::from_file_path(root).ok()?.to_string();
            let name = root
                .file_name()
                .and_then(|n| n.to_str())
                .unwrap_or("workspace");
            Some(json!([{ "uri": uri, "name": name }]))
        });

        let params = json!({
            "processId": std::process::id(),
            "rootUri": root_uri,
            "workspaceFolders": workspace_folders,
            "capabilities": {
                "textDocument": {
                    "synchronization": {
                        "dynamicRegistration": false,
                        "willSave": false,
                        "willSaveWaitUntil": false,
                        "didSave": true
                    },
                    "publishDiagnostics": {
                        "relatedInformation": false,
                        "versionSupport": false
                    },
                    "completion": {
                        "dynamicRegistration": false,
                        "completionItem": {
                            "documentationFormat": ["markdown", "plaintext"],
                            "snippetSupport": false
                        }
                    },
                    "hover": {
                        "dynamicRegistration": false,
                        "contentFormat": ["markdown", "plaintext"]
                    },
                    "definition": {
                        "dynamicRegistration": false,
                        "linkSupport": true
                    }
                },
                "workspace": {
                    "workspaceFolders": true
                }
            }
        });

        let response = self.send_request("initialize", params, INITIALIZE_TIMEOUT)?;
        if let Some(error) = response.get("error") {
            return Err(format!("LSP initialize error: {error}"));
        }
        self.send_notification("initialized", json!({}))
            .map_err(|_| "Failed to send initialized notification".to_string())?;
        Ok(())
    }

    fn did_open(&self, path: &Path, language_id: &str, text: &str) -> Result<()> {
        let uri = path_to_uri(path)?;
        let version = {
            let mut docs = self.documents.lock().unwrap_or_else(|p| p.into_inner());
            let version = docs.get(&uri).copied().unwrap_or(0) + 1;
            docs.insert(uri.clone(), version);
            version
        };
        self.send_notification(
            "textDocument/didOpen",
            json!({
                "textDocument": {
                    "uri": uri,
                    "languageId": language_id,
                    "version": version,
                    "text": text
                }
            }),
        )
    }

    fn did_change(&self, path: &Path, language_id: &str, text: &str) -> Result<()> {
        let uri = path_to_uri(path)?;
        let next_version = {
            let mut docs = self.documents.lock().unwrap_or_else(|p| p.into_inner());
            if let Some(current) = docs.get_mut(&uri) {
                *current += 1;
                Some(*current)
            } else {
                None
            }
        };
        let Some(version) = next_version else {
            return self.did_open(path, language_id, text);
        };
        self.send_notification(
            "textDocument/didChange",
            json!({
                "textDocument": {
                    "uri": uri,
                    "version": version
                },
                "contentChanges": [{ "text": text }]
            }),
        )
    }

    fn did_save(&self, path: &Path, text: Option<&str>) -> Result<()> {
        let uri = path_to_uri(path)?;
        let params = match text {
            Some(content) => json!({
                "textDocument": { "uri": uri },
                "text": content
            }),
            None => json!({
                "textDocument": { "uri": uri }
            }),
        };
        self.send_notification("textDocument/didSave", params)
    }

    fn did_close(&self, path: &Path) -> Result<()> {
        let uri = path_to_uri(path)?;
        self.documents
            .lock()
            .unwrap_or_else(|p| p.into_inner())
            .remove(&uri);
        self.send_notification(
            "textDocument/didClose",
            json!({
                "textDocument": { "uri": uri }
            }),
        )
    }

    fn completion(&self, path: &Path, line: u32, character: u32) -> Vec<LspCompletionItem> {
        let Ok(uri) = path_to_uri(path) else {
            return Vec::new();
        };
        let params = json!({
            "textDocument": { "uri": uri },
            "position": { "line": line, "character": character }
        });
        let Ok(response) = self.send_request("textDocument/completion", params, REQUEST_TIMEOUT)
        else {
            return Vec::new();
        };
        if response.get("error").is_some() {
            return Vec::new();
        }
        response
            .get("result")
            .map(parse_completion_items)
            .unwrap_or_default()
    }

    fn hover(&self, path: &Path, line: u32, character: u32) -> Option<LspHover> {
        let uri = path_to_uri(path).ok()?;
        let params = json!({
            "textDocument": { "uri": uri },
            "position": { "line": line, "character": character }
        });
        let response = self
            .send_request("textDocument/hover", params, REQUEST_TIMEOUT)
            .ok()?;
        if response.get("error").is_some() {
            return None;
        }
        response.get("result").and_then(parse_hover)
    }

    fn definition(
        &self,
        workspace: Option<&Path>,
        path: &Path,
        line: u32,
        character: u32,
    ) -> Option<LspLocation> {
        let uri = path_to_uri(path).ok()?;
        let params = json!({
            "textDocument": { "uri": uri },
            "position": { "line": line, "character": character }
        });
        let response = self
            .send_request("textDocument/definition", params, REQUEST_TIMEOUT)
            .ok()?;
        if response.get("error").is_some() {
            return None;
        }
        response
            .get("result")
            .and_then(|result| parse_definition(result, workspace, path))
    }

    fn send_request(
        &self,
        method: &str,
        params: Value,
        timeout: Duration,
    ) -> std::result::Result<Value, String> {
        let id = self.next_id.fetch_add(1, Ordering::Relaxed);
        let (tx, rx) = mpsc::channel();
        self.pending
            .lock()
            .unwrap_or_else(|p| p.into_inner())
            .insert(id, tx);

        let payload = json!({
            "jsonrpc": "2.0",
            "id": id,
            "method": method,
            "params": params
        });

        if let Err(error) = self.write_raw(&payload) {
            self.pending
                .lock()
                .unwrap_or_else(|p| p.into_inner())
                .remove(&id);
            return Err(format!("Failed to write LSP request {method}: {error}"));
        }

        match rx.recv_timeout(timeout) {
            Ok(response) => Ok(response),
            Err(_) => {
                self.pending
                    .lock()
                    .unwrap_or_else(|p| p.into_inner())
                    .remove(&id);
                Err(format!("LSP request {method} timed out"))
            }
        }
    }

    fn send_notification(&self, method: &str, params: Value) -> Result<()> {
        let payload = json!({
            "jsonrpc": "2.0",
            "method": method,
            "params": params
        });
        self.write_raw(&payload).map_err(|_| Error::Io)
    }

    fn write_raw(&self, payload: &Value) -> std::io::Result<()> {
        let mut guard = self.writer.lock().unwrap_or_else(|p| p.into_inner());
        let Some(writer) = guard.as_mut() else {
            return Err(std::io::Error::new(
                std::io::ErrorKind::BrokenPipe,
                "LSP stdin closed",
            ));
        };
        write_message(writer, payload)
    }

    fn shutdown(&self) {
        {
            let mut status = self.status.lock().unwrap_or_else(|p| p.into_inner());
            if status.state == LspState::Stopped {
                return;
            }
            status.state = LspState::Stopped;
        }

        let _ = self.send_request("shutdown", Value::Null, SHUTDOWN_TIMEOUT);
        let _ = self.send_notification("exit", Value::Null);

        if let Ok(mut guard) = self.writer.lock() {
            *guard = None;
        }

        if let Ok(mut child_guard) = self.child.lock()
            && let Some(mut child) = child_guard.take()
        {
            for _ in 0..10 {
                if let Ok(Some(_)) = child.try_wait() {
                    break;
                }
                thread::sleep(Duration::from_millis(30));
            }
            if let Ok(None) = child.try_wait() {
                let _ = child.kill();
                let _ = child.wait();
            }
        }

        if let Ok(mut handle_guard) = self.reader_thread.lock()
            && let Some(handle) = handle_guard.take()
        {
            let _ = handle.join();
        }

        self.documents
            .lock()
            .unwrap_or_else(|p| p.into_inner())
            .clear();
        self.pending
            .lock()
            .unwrap_or_else(|p| p.into_inner())
            .clear();
        let _ = self.language;
    }
}

impl Drop for LspClient {
    fn drop(&mut self) {
        self.shutdown();
    }
}

fn handle_incoming_message(
    app: &AppHandle,
    label: &str,
    language: LanguageServerKind,
    writer: &Arc<Mutex<Option<BufWriter<ChildStdin>>>>,
    pending: &Arc<Mutex<HashMap<i64, mpsc::Sender<Value>>>>,
    message: Value,
) {
    let id = message.get("id").and_then(Value::as_i64);
    let method = message.get("method").and_then(Value::as_str);

    match (id, method) {
        (Some(req_id), None) => {
            if let Some(tx) = pending
                .lock()
                .unwrap_or_else(|p| p.into_inner())
                .remove(&req_id)
            {
                let _ = tx.send(message);
            }
        }
        (Some(req_id), Some(method_name)) => {
            let result = if method_name == "workspace/configuration" {
                json!([])
            } else {
                Value::Null
            };
            let reply = json!({
                "jsonrpc": "2.0",
                "id": req_id,
                "result": result
            });
            if let Ok(mut guard) = writer.lock()
                && let Some(w) = guard.as_mut()
            {
                let _ = write_message(w, &reply);
            }
        }
        (None, Some("textDocument/publishDiagnostics")) => {
            if let Some(params) = message.get("params")
                && let Some(event) = parse_publish_diagnostics(language, params)
            {
                let _ = windows::emit(app, label, Notification::LspDiagnostics(event));
            }
        }
        _ => {}
    }
}

fn parse_publish_diagnostics(
    language: LanguageServerKind,
    params: &Value,
) -> Option<LspDiagnosticsEvent> {
    let uri = params.get("uri")?.as_str()?;
    let path = Url::parse(uri).ok()?.to_file_path().ok()?;
    let path_str = path.to_string_lossy().into_owned();
    let raw_diagnostics = params.get("diagnostics")?.as_array()?;

    let mut diagnostics = Vec::with_capacity(raw_diagnostics.len());
    for item in raw_diagnostics {
        let Some(range) = item.get("range") else {
            continue;
        };
        let Some(start) = range.get("start") else {
            continue;
        };
        let Some(end) = range.get("end") else {
            continue;
        };
        let Some(start_line) = start.get("line").and_then(Value::as_u64) else {
            continue;
        };
        let Some(start_char) = start.get("character").and_then(Value::as_u64) else {
            continue;
        };
        let Some(end_line) = end.get("line").and_then(Value::as_u64) else {
            continue;
        };
        let Some(end_char) = end.get("character").and_then(Value::as_u64) else {
            continue;
        };
        let Some(message) = item.get("message").and_then(Value::as_str) else {
            continue;
        };

        let severity = match item.get("severity").and_then(Value::as_u64) {
            Some(1) => DiagnosticSeverity::Error,
            Some(2) => DiagnosticSeverity::Warning,
            Some(4) => DiagnosticSeverity::Hint,
            _ => DiagnosticSeverity::Information,
        };
        let source = item
            .get("source")
            .and_then(Value::as_str)
            .map(ToOwned::to_owned);
        let code = item.get("code").and_then(|value| match value {
            Value::String(text) => Some(text.clone()),
            Value::Number(num) => Some(num.to_string()),
            _ => None,
        });

        diagnostics.push(LspDiagnostic {
            range: LspRange {
                start: LspPosition {
                    line: start_line as u32,
                    character: start_char as u32,
                },
                end: LspPosition {
                    line: end_line as u32,
                    character: end_char as u32,
                },
            },
            severity,
            message: message.to_owned(),
            source,
            code,
        });
    }

    Some(LspDiagnosticsEvent {
        language,
        path: path_str,
        diagnostics,
    })
}

fn parse_range(range: &Value) -> Option<LspRange> {
    let start = range.get("start")?;
    let end = range.get("end")?;
    Some(LspRange {
        start: LspPosition {
            line: start.get("line")?.as_u64()? as u32,
            character: start.get("character")?.as_u64()? as u32,
        },
        end: LspPosition {
            line: end.get("line")?.as_u64()? as u32,
            character: end.get("character")?.as_u64()? as u32,
        },
    })
}

fn extract_markup_or_string(value: &Value) -> Option<String> {
    match value {
        Value::String(text) => {
            let trimmed = text.trim();
            if trimmed.is_empty() {
                None
            } else {
                Some(text.clone())
            }
        }
        Value::Object(obj) => obj
            .get("value")
            .and_then(Value::as_str)
            .filter(|text| !text.trim().is_empty())
            .map(ToOwned::to_owned),
        _ => None,
    }
}

fn parse_completion_items(result: &Value) -> Vec<LspCompletionItem> {
    let raw_items = match result {
        Value::Array(items) => items.as_slice(),
        Value::Object(obj) => match obj.get("items").and_then(Value::as_array) {
            Some(items) => items.as_slice(),
            None => return Vec::new(),
        },
        _ => return Vec::new(),
    };

    raw_items
        .iter()
        .filter_map(|item| {
            let label = item.get("label")?.as_str()?.to_owned();
            let kind = item
                .get("kind")
                .and_then(Value::as_u64)
                .map(|value| value as u32);
            let detail = item
                .get("detail")
                .and_then(Value::as_str)
                .map(ToOwned::to_owned);
            let documentation = item
                .get("documentation")
                .and_then(extract_markup_or_string);
            let insert_text = item
                .get("insertText")
                .and_then(Value::as_str)
                .map(ToOwned::to_owned);
            Some(LspCompletionItem {
                label,
                kind,
                detail,
                documentation,
                insert_text,
            })
        })
        .take(MAX_COMPLETION_ITEMS)
        .collect()
}

fn extract_hover_contents(value: &Value) -> Option<String> {
    match value {
        Value::Array(parts) => {
            let collected: Vec<String> = parts
                .iter()
                .filter_map(extract_markup_or_string)
                .collect();
            if collected.is_empty() {
                None
            } else {
                Some(collected.join("\n\n"))
            }
        }
        _ => extract_markup_or_string(value),
    }
}

fn parse_hover(result: &Value) -> Option<LspHover> {
    if result.is_null() {
        return None;
    }
    let contents = result
        .get("contents")
        .and_then(extract_hover_contents)?;
    let range = result.get("range").and_then(parse_range);
    Some(LspHover { contents, range })
}

fn is_within_workspace(workspace: Option<&Path>, current_path: &Path, target: &Path) -> bool {
    match workspace {
        Some(root) => {
            if let (Ok(canon_root), Ok(canon_target)) = (root.canonicalize(), target.canonicalize())
            {
                canon_target.starts_with(&canon_root)
            } else {
                target.starts_with(root)
            }
        }
        None => target == current_path,
    }
}

fn parse_location_entry(
    entry: &Value,
    workspace: Option<&Path>,
    current_path: &Path,
) -> Option<LspLocation> {
    let uri = entry
        .get("targetUri")
        .or_else(|| entry.get("uri"))
        .and_then(Value::as_str)?;
    let range_val = entry
        .get("targetSelectionRange")
        .or_else(|| entry.get("targetRange"))
        .or_else(|| entry.get("range"))?;
    let range = parse_range(range_val)?;
    let target_path = Url::parse(uri).ok()?.to_file_path().ok()?;
    if !is_within_workspace(workspace, current_path, &target_path) {
        return None;
    }
    Some(LspLocation {
        path: target_path.to_string_lossy().into_owned(),
        line: range.start.line.saturating_add(1),
        column: range.start.character.saturating_add(1),
    })
}

fn parse_definition(
    result: &Value,
    workspace: Option<&Path>,
    current_path: &Path,
) -> Option<LspLocation> {
    if result.is_null() {
        return None;
    }
    match result {
        Value::Array(items) => items
            .iter()
            .find_map(|item| parse_location_entry(item, workspace, current_path)),
        Value::Object(_) => parse_location_entry(result, workspace, current_path),
        _ => None,
    }
}

fn path_to_uri(path: &Path) -> Result<String> {
    Url::from_file_path(path)
        .map(|url| url.to_string())
        .map_err(|_| Error::Invalid)
}

fn managed_lsp_root(app_data_dir: Option<&Path>) -> Option<PathBuf> {
    app_data_dir.map(|dir| dir.join("lsp"))
}

fn managed_server_dir(app_data_dir: Option<&Path>, id: ManagedServerId) -> Option<PathBuf> {
    managed_lsp_root(app_data_dir).map(|root| root.join(id.dir_name()))
}

fn binary_candidates(binary: &str) -> Vec<String> {
    #[cfg(windows)]
    {
        vec![
            format!("{binary}.cmd"),
            format!("{binary}.exe"),
            binary.to_string(),
        ]
    }
    #[cfg(not(windows))]
    {
        vec![binary.to_string()]
    }
}

fn resolve_binary_in_path(binary: &str) -> Option<PathBuf> {
    let candidates = binary_candidates(binary);
    let path_var = env::var_os("PATH")?;
    for dir in env::split_paths(&path_var) {
        for name in &candidates {
            let candidate = dir.join(name);
            if candidate.is_file() {
                return Some(candidate);
            }
        }
    }
    None
}

fn clean_npm_env(command: &mut Command) {
    for (key, _) in env::vars_os() {
        let lower = key.to_string_lossy().to_ascii_lowercase();
        if lower.starts_with("npm_config_")
            || lower.starts_with("npm_lifecycle_")
            || lower.starts_with("npm_package_")
            || matches!(
                lower.as_str(),
                "npm_execpath" | "npm_command" | "npm_node_execpath" | "pnpm_script_src_dir"
            )
        {
            command.env_remove(&key);
        }
    }
}

fn resolve_server_with_source(
    app_data_dir: Option<&Path>,
    workspace: Option<&Path>,
    language: LanguageServerKind,
) -> Option<(PathBuf, &'static [&'static str], ServerInstallSource)> {
    for candidate in language.candidates() {
        if let Some((path, source)) =
            resolve_server_binary_with_source(app_data_dir, workspace, candidate.binary)
        {
            return Some((path, candidate.args, source));
        }
    }
    None
}

pub fn resolve_server_candidate(
    app_data_dir: Option<&Path>,
    workspace: Option<&Path>,
    language: LanguageServerKind,
) -> Option<(PathBuf, &'static [&'static str])> {
    resolve_server_with_source(app_data_dir, workspace, language)
        .map(|(path, args, _)| (path, args))
}

fn resolve_server_binary_with_source(
    app_data_dir: Option<&Path>,
    workspace: Option<&Path>,
    binary: &str,
) -> Option<(PathBuf, ServerInstallSource)> {
    let candidates = binary_candidates(binary);

    // 1. Workspace node_modules/.bin
    if let Some(root) = workspace {
        let local_bin = root.join("node_modules").join(".bin");
        for name in &candidates {
            let candidate = local_bin.join(name);
            if candidate.is_file() {
                return Some((candidate, ServerInstallSource::System));
            }
        }
    }

    // 2. Noir managed directory (app_data_dir/lsp/<server-id>)
    if let Some(lsp_root) = managed_lsp_root(app_data_dir) {
        for &id in ManagedServerId::ALL {
            let server_dir = lsp_root.join(id.dir_name());
            for bin_dir in [
                server_dir.join("node_modules").join(".bin"),
                server_dir.join("bin"),
                server_dir,
            ] {
                for name in &candidates {
                    let candidate = bin_dir.join(name);
                    if candidate.is_file() {
                        return Some((candidate, ServerInstallSource::Managed));
                    }
                }
            }
        }
    }

    // 3. Global PATH
    resolve_binary_in_path(binary).map(|path| (path, ServerInstallSource::System))
}

fn write_message<W: Write>(writer: &mut W, value: &Value) -> std::io::Result<()> {
    let body = serde_json::to_vec(value)
        .map_err(|error| std::io::Error::new(std::io::ErrorKind::InvalidData, error))?;
    write!(writer, "Content-Length: {}\r\n\r\n", body.len())?;
    writer.write_all(&body)?;
    writer.flush()
}

fn read_message<R: BufRead>(reader: &mut R) -> std::io::Result<Option<Value>> {
    let mut content_length: Option<usize> = None;
    let mut header = String::new();

    loop {
        header.clear();
        let bytes_read = reader.read_line(&mut header)?;
        if bytes_read == 0 {
            return Ok(None);
        }
        let trimmed = header.trim_end_matches(['\r', '\n']);
        if trimmed.is_empty() {
            break;
        }
        if let Some((name, value)) = trimmed.split_once(':')
            && name.trim().eq_ignore_ascii_case("content-length")
        {
            let length = value
                .trim()
                .parse::<usize>()
                .map_err(|error| std::io::Error::new(std::io::ErrorKind::InvalidData, error))?;
            if length > MAX_CONTENT_LENGTH {
                return Err(std::io::Error::new(
                    std::io::ErrorKind::InvalidData,
                    "LSP Content-Length exceeds limit",
                ));
            }
            content_length = Some(length);
        }
    }

    let length = content_length.ok_or_else(|| {
        std::io::Error::new(std::io::ErrorKind::InvalidData, "Missing Content-Length")
    })?;
    let mut body = vec![0u8; length];
    reader.read_exact(&mut body)?;
    let value = serde_json::from_slice(&body)
        .map_err(|error| std::io::Error::new(std::io::ErrorKind::InvalidData, error))?;
    Ok(Some(value))
}
