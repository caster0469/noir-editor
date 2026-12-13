use serde::{Deserialize, Serialize};
use std::{
    io::{ErrorKind, Write},
    path::{Path, PathBuf},
    process::{Command, Stdio},
};

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FormatRequest {
    pub path: PathBuf,
    pub text: String,
}

#[derive(Debug, Serialize)]
#[serde(tag = "status", rename_all = "camelCase")]
pub enum FormatResponse {
    Formatted { text: String },
    Unsupported,
    NotInstalled { tool: String },
    SyntaxError { message: String },
}

enum FormatterKind {
    Prettier,
    Rustfmt,
    Python,
    Gofmt,
}

fn detect_formatter(path: &Path) -> Option<FormatterKind> {
    let ext = path.extension()?.to_str()?.to_ascii_lowercase();
    match ext.as_str() {
        "js" | "mjs" | "cjs" | "ts" | "mts" | "cts" | "jsx" | "tsx" | "html" | "htm"
        | "css" | "scss" | "json" | "jsonc" | "md" | "markdown" | "yaml" | "yml" => {
            Some(FormatterKind::Prettier)
        }
        "rs" => Some(FormatterKind::Rustfmt),
        "py" => Some(FormatterKind::Python),
        "go" => Some(FormatterKind::Gofmt),
        _ => None,
    }
}

fn configure_command(command: &mut Command, cwd: Option<&Path>) {
    if let Some(dir) = cwd.filter(|dir| dir.is_dir()) {
        command.current_dir(dir);
    }
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        command.creation_flags(CREATE_NO_WINDOW);
    }
}

fn concise_error(stderr: &[u8], stdout: &[u8]) -> String {
    let raw = if !stderr.is_empty() { stderr } else { stdout };
    let text = String::from_utf8_lossy(raw);
    let line = text
        .lines()
        .map(str::trim)
        .find(|line| !line.is_empty())
        .unwrap_or("Formatting failed");
    let mut result: String = line.chars().take(200).collect();
    if line.chars().count() > 200 {
        result.push('…');
    }
    result
}

enum RunOutcome {
    Formatted(String),
    NotFound,
    Failed(String),
}

fn run_stdin_formatter(
    program: &Path,
    args: &[&str],
    cwd: Option<&Path>,
    input: &str,
) -> RunOutcome {
    let mut command = Command::new(program);
    command
        .args(args)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    configure_command(&mut command, cwd);

    let mut child = match command.spawn() {
        Ok(child) => child,
        Err(err) if err.kind() == ErrorKind::NotFound => return RunOutcome::NotFound,
        Err(err) => return RunOutcome::Failed(err.to_string()),
    };

    let bytes = input.as_bytes();
    if let Some(mut stdin) = child.stdin.take() {
        let write_result = std::thread::scope(|scope| {
            let handle = scope.spawn(move || stdin.write_all(bytes));
            let output = child.wait_with_output();
            let write_res = handle.join();
            (output, write_res)
        });
        let (output_res, _) = write_result;
        match output_res {
            Ok(output) if output.status.success() => {
                RunOutcome::Formatted(String::from_utf8_lossy(&output.stdout).into_owned())
            }
            Ok(output) => RunOutcome::Failed(concise_error(&output.stderr, &output.stdout)),
            Err(err) => RunOutcome::Failed(err.to_string()),
        }
    } else {
        match child.wait_with_output() {
            Ok(output) if output.status.success() => {
                RunOutcome::Formatted(String::from_utf8_lossy(&output.stdout).into_owned())
            }
            Ok(output) => RunOutcome::Failed(concise_error(&output.stderr, &output.stdout)),
            Err(err) => RunOutcome::Failed(err.to_string()),
        }
    }
}

#[derive(Debug, Clone, Copy, Serialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum PrettierSource {
    NotInstalled,
    Workspace,
    Managed,
    System,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PrettierStatus {
    pub source: PrettierSource,
    pub executable: Option<String>,
    pub can_install: bool,
}

#[derive(Debug, Serialize)]
#[serde(tag = "outcome", rename_all = "camelCase")]
pub enum PrettierInstallResult {
    Installed { status: PrettierStatus },
    NpmNotFound { status: PrettierStatus },
    Failed { status: PrettierStatus, message: String },
}

fn prettier_candidates() -> &'static [&'static str] {
    #[cfg(windows)]
    {
        &["prettier.cmd", "prettier.exe", "prettier"]
    }
    #[cfg(not(windows))]
    {
        &["prettier"]
    }
}

fn find_workspace_prettier(root: Option<&Path>) -> Option<PathBuf> {
    let bin_dir = root?.join("node_modules").join(".bin");
    prettier_candidates()
        .iter()
        .map(|name| bin_dir.join(name))
        .find(|path| path.is_file())
}

fn managed_prettier_dir(app_data_dir: Option<&Path>) -> Option<PathBuf> {
    app_data_dir.map(|dir| dir.join("formatters").join("prettier"))
}

fn find_managed_prettier(app_data_dir: Option<&Path>) -> Option<PathBuf> {
    let bin_dir = managed_prettier_dir(app_data_dir)?
        .join("node_modules")
        .join(".bin");
    prettier_candidates()
        .iter()
        .map(|name| bin_dir.join(name))
        .find(|path| path.is_file())
}

fn resolve_binary_in_path(binary: &str) -> Option<PathBuf> {
    #[cfg(windows)]
    let candidates = [
        format!("{binary}.cmd"),
        format!("{binary}.exe"),
        binary.to_string(),
    ];
    #[cfg(not(windows))]
    let candidates = [binary.to_string()];

    let path_var = std::env::var_os("PATH")?;
    for dir in std::env::split_paths(&path_var) {
        for name in &candidates {
            let candidate = dir.join(name);
            if candidate.is_file() {
                return Some(candidate);
            }
        }
    }
    None
}

fn find_global_prettier() -> Option<PathBuf> {
    resolve_binary_in_path("prettier")
}

fn clean_npm_env(command: &mut Command) {
    for (key, _) in std::env::vars_os() {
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

pub fn prettier_status(
    app_data_dir: Option<&Path>,
    workspace_root: Option<&Path>,
) -> PrettierStatus {
    if let Some(path) = find_workspace_prettier(workspace_root) {
        return PrettierStatus {
            source: PrettierSource::Workspace,
            executable: Some(path.to_string_lossy().into_owned()),
            can_install: false,
        };
    }
    if let Some(path) = find_managed_prettier(app_data_dir) {
        return PrettierStatus {
            source: PrettierSource::Managed,
            executable: Some(path.to_string_lossy().into_owned()),
            can_install: false,
        };
    }
    if let Some(path) = find_global_prettier() {
        return PrettierStatus {
            source: PrettierSource::System,
            executable: Some(path.to_string_lossy().into_owned()),
            can_install: false,
        };
    }
    PrettierStatus {
        source: PrettierSource::NotInstalled,
        executable: None,
        can_install: true,
    }
}

pub fn install_prettier(
    app_data_dir: Option<&Path>,
    workspace_root: Option<&Path>,
) -> PrettierInstallResult {
    let Some(npm) = resolve_binary_in_path("npm") else {
        return PrettierInstallResult::NpmNotFound {
            status: prettier_status(app_data_dir, workspace_root),
        };
    };

    let Some(target_dir) = managed_prettier_dir(app_data_dir) else {
        return PrettierInstallResult::Failed {
            status: prettier_status(app_data_dir, workspace_root),
            message: "Could not resolve Noir application data directory.".to_string(),
        };
    };

    if let Err(error) = std::fs::create_dir_all(&target_dir) {
        return PrettierInstallResult::Failed {
            status: prettier_status(app_data_dir, workspace_root),
            message: format!("Failed to create formatter directory: {error}"),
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
        .arg("prettier")
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    configure_command(&mut command, None);

    match command.output() {
        Ok(output) if output.status.success() => PrettierInstallResult::Installed {
            status: prettier_status(app_data_dir, workspace_root),
        },
        Ok(output) => {
            let detail = concise_error(&output.stderr, &output.stdout);
            PrettierInstallResult::Failed {
                status: prettier_status(app_data_dir, workspace_root),
                message: if detail == "Formatting failed" {
                    format!("npm install exited with status {}", output.status)
                } else {
                    detail
                },
            }
        }
        Err(error) => PrettierInstallResult::Failed {
            status: prettier_status(app_data_dir, workspace_root),
            message: format!("Failed to run npm install: {error}"),
        },
    }
}

pub fn format_text(
    app_data_dir: Option<&Path>,
    workspace_root: Option<&Path>,
    path: &Path,
    text: &str,
) -> FormatResponse {
    let Some(kind) = detect_formatter(path) else {
        return FormatResponse::Unsupported;
    };
    if text.is_empty() {
        return FormatResponse::Formatted {
            text: String::new(),
        };
    }
    let cwd = workspace_root.or_else(|| path.parent());
    let path_str = path.to_string_lossy();

    match kind {
        FormatterKind::Prettier => {
            let args = ["--stdin-filepath", path_str.as_ref()];
            let candidates = [
                find_workspace_prettier(workspace_root),
                find_managed_prettier(app_data_dir),
                find_global_prettier(),
            ];
            for candidate in candidates.into_iter().flatten() {
                match run_stdin_formatter(&candidate, &args, cwd, text) {
                    RunOutcome::Formatted(formatted) => {
                        return FormatResponse::Formatted { text: formatted };
                    }
                    RunOutcome::Failed(message) => {
                        return FormatResponse::SyntaxError { message };
                    }
                    RunOutcome::NotFound => continue,
                }
            }
            FormatResponse::NotInstalled {
                tool: "prettier".to_string(),
            }
        }
        FormatterKind::Rustfmt => {
            match run_stdin_formatter(Path::new("rustfmt"), &["--emit", "stdout"], cwd, text) {
                RunOutcome::Formatted(formatted) => FormatResponse::Formatted { text: formatted },
                RunOutcome::NotFound => FormatResponse::NotInstalled {
                    tool: "rustfmt".to_string(),
                },
                RunOutcome::Failed(message) => FormatResponse::SyntaxError { message },
            }
        }
        FormatterKind::Python => {
            let ruff_args = ["format", "--stdin-filename", path_str.as_ref(), "-"];
            match run_stdin_formatter(Path::new("ruff"), &ruff_args, cwd, text) {
                RunOutcome::Formatted(formatted) => FormatResponse::Formatted { text: formatted },
                RunOutcome::Failed(message) => FormatResponse::SyntaxError { message },
                RunOutcome::NotFound => {
                    match run_stdin_formatter(Path::new("black"), &["-"], cwd, text) {
                        RunOutcome::Formatted(formatted) => {
                            FormatResponse::Formatted { text: formatted }
                        }
                        RunOutcome::Failed(message) => FormatResponse::SyntaxError { message },
                        RunOutcome::NotFound => FormatResponse::NotInstalled {
                            tool: "ruff / black".to_string(),
                        },
                    }
                }
            }
        }
        FormatterKind::Gofmt => {
            match run_stdin_formatter(Path::new("gofmt"), &[], cwd, text) {
                RunOutcome::Formatted(formatted) => FormatResponse::Formatted { text: formatted },
                RunOutcome::NotFound => FormatResponse::NotInstalled {
                    tool: "gofmt".to_string(),
                },
                RunOutcome::Failed(message) => FormatResponse::SyntaxError { message },
            }
        }
    }
}
