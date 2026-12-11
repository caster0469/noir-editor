use crate::{
    desktop::windows::{self, Notification},
    error::{Error, Result},
};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::{
    collections::HashMap,
    io::{BufRead, BufReader, Read, Write},
    path::{Path, PathBuf},
    process::{Child, ChildStdin, Command, Stdio},
    sync::{
        Arc, Mutex,
        atomic::{AtomicI64, AtomicBool, Ordering},
        mpsc,
    },
    thread,
    time::Duration,
};
use tauri::{AppHandle, Manager, Webview};
use url::Url;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum LspLanguage {
    Typescript,
}

impl LspLanguage {
    fn binary_name(self) -> &'static str {
        match self {
            Self::Typescript => "typescript-language-server",
        }
    }

    fn args(self) -> &'static [&'static str] {
        match self {
            Self::Typescript => &["--stdio"],
        }
    }
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(tag = "state", rename_all = "camelCase")]
pub enum LspServerStatus {
    Stopped,
    Starting,
    Ready,
    NotInstalled,
    Error { message: String },
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum LspDiagnosticSeverity {
    Error,
    Warning,
    Information,
    Hint,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LspDiagnostic {
    pub start_line: u32,
    pub start_character: u32,
    pub end_line: u32,
    pub end_character: u32,
    pub severity: LspDiagnosticSeverity,
    pub message: String,
    pub source: Option<String>,
    pub code: Option<String>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LspDiagnosticsPayload {
    pub path: String,
    pub diagnostics: Vec<LspDiagnostic>,
}

#[derive(Deserialize)]
#[serde(tag = "operation", rename_all = "camelCase", deny_unknown_fields)]
pub enum Request {
    Start {
        language: LspLanguage,
    },
    Stop {
        language: Option<LspLanguage>,
    },
    Status {
        language: LspLanguage,
    },
    DidOpen {
        language: LspLanguage,
        path: String,
        #[serde(rename = "languageId")]
        language_id: String,
        version: i32,
        text: String,
    },
    DidChange {
        language: LspLanguage,
        path: String,
        version: i32,
        text: String,
    },
    DidSave {
        language: LspLanguage,
        path: String,
        text: Option<String>,
    },
    DidClose {
        language: LspLanguage,
        path: String,
    },
}

#[derive(Serialize)]
#[serde(tag = "type", content = "value", rename_all = "camelCase")]
pub enum Response {
    Status(LspServerStatus),
    Ack,
}

struct ClientInner {
    root: Option<PathBuf>,
    stdin: Mutex<ChildStdin>,
    child: Mutex<Child>,
    next_id: AtomicI64,
    pending: Mutex<HashMap<i64, mpsc::Sender<std::result::Result<Value, String>>>>,
    closed: AtomicBool,
}

impl ClientInner {
    fn send_message(&self, value: &Value) -> Result<()> {
        if self.closed.load(Ordering::Acquire) {
            return Err(Error::Io);
        }
        let body = serde_json::to_vec(value).map_err(|_| Error::Io)?;
        let header = format!("Content-Length: {}\r\n\r\n", body.len());
        let mut stdin = self.stdin.lock().map_err(|_| Error::Io)?;
        stdin.write_all(header.as_bytes()).map_err(|_| Error::Io)?;
        stdin.write_all(&body).map_err(|_| Error::Io)?;
        stdin.flush().map_err(|_| Error::Io)?;
        Ok(())
    }

    fn send_notification(&self, method: &str, params: Value) -> Result<()> {
        self.send_message(&json!({
            "jsonrpc": "2.0",
            "method": method,
            "params": params,
        }))
    }

    fn send_request(&self, method: &str, params: Value, timeout: Duration) -> Result<Value> {
        let id = self.next_id.fetch_add(1, Ordering::Relaxed);
        let (tx, rx) = mpsc::channel();
        {
            let mut pending = self.pending.lock().map_err(|_| Error::Io)?;
            pending.insert(id, tx);
        }
        if let Err(err) = self.send_message(&json!({
            "jsonrpc": "2.0",
            "id": id,
            "method": method,
            "params": params,
        })) {
            if let Ok(mut pending) = self.pending.lock() {
                pending.remove(&id);
            }
            return Err(err);
        }
        match rx.recv_timeout(timeout) {
            Ok(Ok(val)) => Ok(val),
            Ok(Err(_)) | Err(_) => {
                if let Ok(mut pending) = self.pending.lock() {
                    pending.remove(&id);
                }
                Err(Error::Io)
            }
        }
    }

    fn shutdown(&self) {
        if self.closed.swap(true, Ordering::AcqRel) {
            return;
        }
        // Best-effort LSP shutdown + exit sequence.
        let id = self.next_id.fetch_add(1, Ordering::Relaxed);
        let (tx, rx) = mpsc::channel();
        if let Ok(mut pending) = self.pending.lock() {
            pending.insert(id, tx);
        }
        let shutdown_msg = json!({
            "jsonrpc": "2.0",
            "id": id,
            "method": "shutdown",
            "params": Value::Null,
        });
        if let Ok(body) = serde_json::to_vec(&shutdown_msg) {
            let header = format!("Content-Length: {}\r\n\r\n", body.len());
            if let Ok(mut stdin) = self.stdin.lock() {
                let _ = stdin.write_all(header.as_bytes());
                let _ = stdin.write_all(&body);
                let _ = stdin.flush();
            }
        }
        let _ = rx.recv_timeout(Duration::from_millis(500));
        let exit_msg = json!({
            "jsonrpc": "2.0",
            "method": "exit",
            "params": Value::Null,
        });
        if let Ok(body) = serde_json::to_vec(&exit_msg) {
            let header = format!("Content-Length: {}\r\n\r\n", body.len());
            if let Ok(mut stdin) = self.stdin.lock() {
                let _ = stdin.write_all(header.as_bytes());
                let _ = stdin.write_all(&body);
                let _ = stdin.flush();
            }
        }
        if let Ok(mut child) = self.child.lock() {
            for _ in 0..5 {
                if let Ok(Some(_)) = child.try_wait() {
                    return;
                }
                thread::sleep(Duration::from_millis(40));
            }
            let _ = child.kill();
            let _ = child.wait();
        }
    }
}

struct ServerEntry {
    status: LspServerStatus,
    client: Option<Arc<ClientInner>>,
}

#[derive(Default)]
pub struct LspManager {
    servers: Mutex<HashMap<LspLanguage, ServerEntry>>,
}

impl LspManager {
    pub fn status(&self, language: LspLanguage) -> Result<LspServerStatus> {
        let servers = self.servers.lock().map_err(|_| Error::Io)?;
        Ok(servers
            .get(&language)
            .map(|entry| entry.status.clone())
            .unwrap_or(LspServerStatus::Stopped))
    }

    pub fn start(
        &self,
        app: AppHandle,
        window_label: String,
        language: LspLanguage,
        root: Option<PathBuf>,
    ) -> Result<LspServerStatus> {
        {
            let mut servers = self.servers.lock().map_err(|_| Error::Io)?;
            if let Some(entry) = servers.get(&language) {
                if let Some(client) = &entry.client {
                    if !client.closed.load(Ordering::Acquire) && client.root == root {
                        return Ok(entry.status.clone());
                    }
                }
            }
            if let Some(old) = servers.remove(&language) {
                if let Some(client) = old.client {
                    thread::spawn(move || client.shutdown());
                }
            }
            servers.insert(
                language,
                ServerEntry {
                    status: LspServerStatus::Starting,
                    client: None,
                },
            );
        }

        let Some(binary) = find_language_server(language, root.as_deref()) else {
            let mut servers = self.servers.lock().map_err(|_| Error::Io)?;
            servers.insert(
                language,
                ServerEntry {
                    status: LspServerStatus::NotInstalled,
                    client: None,
                },
            );
            return Ok(LspServerStatus::NotInstalled);
        };

        let mut cmd = Command::new(&binary);
        cmd.args(language.args())
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null());
        if let Some(dir) = &root {
            cmd.current_dir(dir);
        }
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            const CREATE_NO_WINDOW: u32 = 0x08000000;
            cmd.creation_flags(CREATE_NO_WINDOW);
        }

        let mut child = match cmd.spawn() {
            Ok(child) => child,
            Err(err) => {
                let status = LspServerStatus::Error {
                    message: err.to_string(),
                };
                let mut servers = self.servers.lock().map_err(|_| Error::Io)?;
                servers.insert(
                    language,
                    ServerEntry {
                        status: status.clone(),
                        client: None,
                    },
                );
                return Ok(status);
            }
        };

        let Some(stdin) = child.stdin.take() else {
            let _ = child.kill();
            return Err(Error::Io);
        };
        let Some(stdout) = child.stdout.take() else {
            let _ = child.kill();
            return Err(Error::Io);
        };

        let client = Arc::new(ClientInner {
            root: root.clone(),
            stdin: Mutex::new(stdin),
            child: Mutex::new(child),
            next_id: AtomicI64::new(1),
            pending: Mutex::new(HashMap::new()),
            closed: AtomicBool::new(false),
        });

        let reader_client = Arc::clone(&client);
        let reader_app = app.clone();
        let reader_label = window_label.clone();
        thread::spawn(move || {
            read_loop(reader_client, stdout, reader_app, reader_label);
        });

        let root_uri = root
            .as_deref()
            .and_then(|path| Url::from_file_path(path).ok())
            .map(|url| url.to_string());
        let workspace_folders = root.as_deref().and_then(|path| {
            let uri = Url::from_file_path(path).ok()?.to_string();
            let name = path
                .file_name()
                .map(|n| n.to_string_lossy().into_owned())
                .unwrap_or_else(|| "workspace".to_string());
            Some(json!([{ "uri": uri, "name": name }]))
        });

        let init_params = json!({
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
                        "tagSupport": { "valueSet": [1, 2] },
                        "versionSupport": false
                    }
                },
                "workspace": {
                    "workspaceFolders": true
                }
            }
        });

        match client.send_request("initialize", init_params, Duration::from_secs(10)) {
            Ok(_) => {
                let _ = client.send_notification("initialized", json!({}));
                let mut servers = self.servers.lock().map_err(|_| Error::Io)?;
                servers.insert(
                    language,
                    ServerEntry {
                        status: LspServerStatus::Ready,
                        client: Some(client),
                    },
                );
                Ok(LspServerStatus::Ready)
            }
            Err(_) => {
                client.shutdown();
                let status = LspServerStatus::Error {
                    message: "Language server initialization failed".to_string(),
                };
                let mut servers = self.servers.lock().map_err(|_| Error::Io)?;
                servers.insert(
                    language,
                    ServerEntry {
                        status: status.clone(),
                        client: None,
                    },
                );
                Ok(status)
            }
        }
    }

    pub fn stop(&self, language: Option<LspLanguage>) -> Result<()> {
        let removed: Vec<Arc<ClientInner>> = {
            let mut servers = self.servers.lock().map_err(|_| Error::Io)?;
            match language {
                Some(lang) => servers
                    .remove(&lang)
                    .and_then(|entry| entry.client)
                    .into_iter()
                    .collect(),
                None => servers
                    .drain()
                    .filter_map(|(_, entry)| entry.client)
                    .collect(),
            }
        };
        for client in removed {
            client.shutdown();
        }
        Ok(())
    }

    pub fn shutdown(&self) {
        let _ = self.stop(None);
    }

    fn client(&self, language: LspLanguage) -> Option<Arc<ClientInner>> {
        let servers = self.servers.lock().ok()?;
        let entry = servers.get(&language)?;
        if entry.status == LspServerStatus::Ready {
            entry.client.clone()
        } else {
            None
        }
    }

    pub fn did_open(
        &self,
        language: LspLanguage,
        path: &str,
        language_id: &str,
        version: i32,
        text: &str,
    ) -> Result<()> {
        let Some(client) = self.client(language) else {
            return Ok(());
        };
        let uri = file_uri(path)?;
        client.send_notification(
            "textDocument/didOpen",
            json!({
                "textDocument": {
                    "uri": uri,
                    "languageId": language_id,
                    "version": version,
                    "text": text,
                }
            }),
        )
    }

    pub fn did_change(
        &self,
        language: LspLanguage,
        path: &str,
        version: i32,
        text: &str,
    ) -> Result<()> {
        let Some(client) = self.client(language) else {
            return Ok(());
        };
        let uri = file_uri(path)?;
        client.send_notification(
            "textDocument/didChange",
            json!({
                "textDocument": {
                    "uri": uri,
                    "version": version,
                },
                "contentChanges": [{ "text": text }]
            }),
        )
    }

    pub fn did_save(&self, language: LspLanguage, path: &str, text: Option<&str>) -> Result<()> {
        let Some(client) = self.client(language) else {
            return Ok(());
        };
        let uri = file_uri(path)?;
        let mut params = json!({
            "textDocument": { "uri": uri }
        });
        if let Some(content) = text {
            params["text"] = json!(content);
        }
        client.send_notification("textDocument/didSave", params)
    }

    pub fn did_close(&self, language: LspLanguage, path: &str) -> Result<()> {
        let Some(client) = self.client(language) else {
            return Ok(());
        };
        let uri = file_uri(path)?;
        client.send_notification(
            "textDocument/didClose",
            json!({
                "textDocument": { "uri": uri }
            }),
        )
    }
}

fn file_uri(path: &str) -> Result<String> {
    let url = Url::from_file_path(Path::new(path)).map_err(|_| Error::Invalid)?;
    Ok(url.to_string())
}

fn find_language_server(language: LspLanguage, root: Option<&Path>) -> Option<PathBuf> {
    let binary = language.binary_name();
    if let Some(dir) = root {
        let local_bin = dir.join("node_modules").join(".bin");
        #[cfg(windows)]
        let candidates = [
            local_bin.join(format!("{binary}.cmd")),
            local_bin.join(format!("{binary}.exe")),
            local_bin.join(binary),
        ];
        #[cfg(not(windows))]
        let candidates = [local_bin.join(binary)];
        for candidate in candidates {
            if candidate.is_file() {
                return Some(candidate);
            }
        }
    }
    find_in_path(binary)
}

fn find_in_path(binary: &str) -> Option<PathBuf> {
    let path_var = std::env::var_os("PATH")?;
    for dir in std::env::split_paths(&path_var) {
        #[cfg(windows)]
        let candidates = [
            dir.join(format!("{binary}.cmd")),
            dir.join(format!("{binary}.exe")),
            dir.join(binary),
        ];
        #[cfg(not(windows))]
        let candidates = [dir.join(binary)];
        for candidate in candidates {
            if candidate.is_file() {
                return Some(candidate);
            }
        }
    }
    None
}

fn read_loop(
    client: Arc<ClientInner>,
    stdout: std::process::ChildStdout,
    app: AppHandle,
    window_label: String,
) {
    let mut reader = BufReader::new(stdout);
    loop {
        let Some(len) = read_content_length(&mut reader) else {
            break;
        };
        if len == 0 || len > 32 * 1024 * 1024 {
            break;
        }
        let mut buf = vec![0u8; len];
        if reader.read_exact(&mut buf).is_err() {
            break;
        }
        let Ok(msg) = serde_json::from_slice::<Value>(&buf) else {
            continue;
        };
        if let Some(id) = msg.get("id").and_then(|v| v.as_i64()) {
            let sender = client
                .pending
                .lock()
                .ok()
                .and_then(|mut map| map.remove(&id));
            if let Some(tx) = sender {
                if let Some(err) = msg.get("error") {
                    let _ = tx.send(Err(err.to_string()));
                } else {
                    let _ = tx.send(Ok(msg.get("result").cloned().unwrap_or(Value::Null)));
                }
            }
            continue;
        }
        if let Some(method) = msg.get("method").and_then(|v| v.as_str()) {
            if method == "textDocument/publishDiagnostics" {
                if let Some(payload) = parse_publish_diagnostics(msg.get("params")) {
                    let _ = windows::emit(
                        &app,
                        &window_label,
                        Notification::LspDiagnostics(payload),
                    );
                }
            }
        }
    }
    client.closed.store(true, Ordering::Release);
    if let Ok(mut pending) = client.pending.lock() {
        for (_, tx) in pending.drain() {
            let _ = tx.send(Err("Language server exited".to_string()));
        }
    }
}

fn read_content_length<R: BufRead>(reader: &mut R) -> Option<usize> {
    let mut content_length = None;
    let mut line = String::new();
    loop {
        line.clear();
        let bytes = reader.read_line(&mut line).ok()?;
        if bytes == 0 {
            return None;
        }
        let trimmed = line.trim_end_matches(['\r', '\n']);
        if trimmed.is_empty() {
            return content_length;
        }
        if let Some((name, value)) = trimmed.split_once(':') {
            if name.eq_ignore_ascii_case("Content-Length") {
                content_length = value.trim().parse::<usize>().ok();
            }
        }
    }
}

fn parse_publish_diagnostics(params: Option<&Value>) -> Option<LspDiagnosticsPayload> {
    let params = params?;
    let uri = params.get("uri")?.as_str()?;
    let url = Url::parse(uri).ok()?;
    let path = url.to_file_path().ok()?.to_string_lossy().into_owned();
    let items = params.get("diagnostics")?.as_array()?;
    let mut diagnostics = Vec::with_capacity(items.len());
    for item in items {
        let range = item.get("range")?;
        let start = range.get("start")?;
        let end = range.get("end")?;
        let start_line = start.get("line")?.as_u64()? as u32;
        let start_character = start.get("character")?.as_u64()? as u32;
        let end_line = end.get("line")?.as_u64()? as u32;
        let end_character = end.get("character")?.as_u64()? as u32;
        let severity = match item.get("severity").and_then(|v| v.as_u64()) {
            Some(1) | None => LspDiagnosticSeverity::Error,
            Some(2) => LspDiagnosticSeverity::Warning,
            Some(3) => LspDiagnosticSeverity::Information,
            Some(_) => LspDiagnosticSeverity::Hint,
        };
        let message = item.get("message")?.as_str()?.to_string();
        let source = item
            .get("source")
            .and_then(|v| v.as_str())
            .map(|s| s.to_string());
        let code = item.get("code").and_then(|v| {
            if let Some(s) = v.as_str() {
                Some(s.to_string())
            } else {
                v.as_i64().map(|n| n.to_string())
            }
        });
        diagnostics.push(LspDiagnostic {
            start_line,
            start_character,
            end_line,
            end_character,
            severity,
            message,
            source,
            code,
        });
    }
    Some(LspDiagnosticsPayload { path, diagnostics })
}

#[tauri::command]
pub async fn lsp(window: Webview, request: Request) -> Result<Response> {
    tauri::async_runtime::spawn_blocking(move || {
        let session = windows::verified_session(&window)?;
        session.live()?;
        let app = window.app_handle().clone();
        let label = window.label().to_string();
        match request {
            Request::Start { language } => {
                let root = windows::lock(&session.files)?.root.clone();
                let status = session.lsp.start(app, label, language, root)?;
                Ok(Response::Status(status))
            }
            Request::Stop { language } => {
                session.lsp.stop(language)?;
                Ok(Response::Ack)
            }
            Request::Status { language } => {
                let status = session.lsp.status(language)?;
                Ok(Response::Status(status))
            }
            Request::DidOpen {
                language,
                path,
                language_id,
                version,
                text,
            } => {
                session
                    .lsp
                    .did_open(language, &path, &language_id, version, &text)?;
                Ok(Response::Ack)
            }
            Request::DidChange {
                language,
                path,
                version,
                text,
            } => {
                session.lsp.did_change(language, &path, version, &text)?;
                Ok(Response::Ack)
            }
            Request::DidSave {
                language,
                path,
                text,
            } => {
                session.lsp.did_save(language, &path, text.as_deref())?;
                Ok(Response::Ack)
            }
            Request::DidClose { language, path } => {
                session.lsp.did_close(language, &path)?;
                Ok(Response::Ack)
            }
        }
    })
    .await
    .map_err(|_| Error::Io)?
}
