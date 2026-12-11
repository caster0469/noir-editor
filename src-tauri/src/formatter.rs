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

fn find_workspace_prettier(root: Option<&Path>) -> Option<PathBuf> {
    let root = root?;
    #[cfg(windows)]
    let candidates = [
        root.join("node_modules/.bin/prettier.cmd"),
        root.join("node_modules/.bin/prettier.exe"),
    ];
    #[cfg(not(windows))]
    let candidates = [root.join("node_modules/.bin/prettier")];
    candidates.into_iter().find(|path| path.is_file())
}

pub fn format_text(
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
            if let Some(local) = find_workspace_prettier(workspace_root) {
                match run_stdin_formatter(&local, &args, cwd, text) {
                    RunOutcome::Formatted(formatted) => {
                        return FormatResponse::Formatted { text: formatted };
                    }
                    RunOutcome::Failed(message) => {
                        return FormatResponse::SyntaxError { message };
                    }
                    RunOutcome::NotFound => {}
                }
            }
            #[cfg(windows)]
            let global_names = ["prettier.cmd", "prettier"];
            #[cfg(not(windows))]
            let global_names = ["prettier"];

            for name in global_names {
                match run_stdin_formatter(Path::new(name), &args, cwd, text) {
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
