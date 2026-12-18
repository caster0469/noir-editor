use serde::{Deserialize, Serialize};
use std::io::Read;
use std::path::{Path, PathBuf};
use std::process::{Command, Output, Stdio};
use std::sync::{Condvar, LazyLock, Mutex};
use std::time::{Duration, Instant};

const DEFAULT_GIT_TIMEOUT: Duration = Duration::from_secs(30);
const NETWORK_GIT_TIMEOUT: Duration = Duration::from_secs(60);
const CLONE_GIT_TIMEOUT: Duration = Duration::from_secs(120);
const MAX_CONCURRENT_GIT: usize = 3;

struct GitSemaphore {
    active: Mutex<usize>,
    notify: Condvar,
    max: usize,
}

impl GitSemaphore {
    const fn new(max: usize) -> Self {
        Self {
            active: Mutex::new(0),
            notify: Condvar::new(),
            max,
        }
    }

    fn acquire(&self) -> GitPermit<'_> {
        let mut active = self
            .active
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        while *active >= self.max {
            active = self
                .notify
                .wait(active)
                .unwrap_or_else(|poisoned| poisoned.into_inner());
        }
        *active += 1;
        GitPermit(self)
    }
}

struct GitPermit<'a>(&'a GitSemaphore);

impl Drop for GitPermit<'_> {
    fn drop(&mut self) {
        let mut active = self
            .0
            .active
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        *active = active.saturating_sub(1);
        self.0.notify.notify_one();
    }
}

static GIT_SEMAPHORE: LazyLock<GitSemaphore> =
    LazyLock::new(|| GitSemaphore::new(MAX_CONCURRENT_GIT));

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum GitRepoState {
    Ready,
    NoWorkspace,
    GitNotInstalled,
    NotARepository,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GitChange {
    pub path: String,
    pub full_path: String,
    pub staged: bool,
    pub status: String,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GitStatus {
    pub state: GitRepoState,
    pub branch: Option<String>,
    pub changes: Vec<GitChange>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GitBranch {
    pub name: String,
    pub current: bool,
}

#[derive(Clone, Debug, Serialize)]
#[serde(tag = "code", rename_all = "camelCase")]
pub enum GitError {
    NoWorkspace,
    GitNotInstalled,
    NotARepository,
    InvalidInput { message: String },
    CommandFailed { message: String },
    Io { message: String },
}

#[derive(Deserialize)]
#[serde(tag = "operation", rename_all = "camelCase", deny_unknown_fields)]
pub enum Request {
    Status,
    Branches,
    Checkout { branch: String, create: bool },
    Stage { path: Option<String> },
    Unstage { path: Option<String> },
    Commit { message: String },
    Push,
    Pull,
}

#[derive(Serialize)]
#[serde(tag = "type", content = "value", rename_all = "camelCase")]
pub enum Response {
    Status(GitStatus),
    Branches(Vec<GitBranch>),
    Ack,
}

fn configure_command(command: &mut Command) {
    command
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .env("GIT_TERMINAL_PROMPT", "0")
        .env("GCM_INTERACTIVE", "never");
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        command.creation_flags(CREATE_NO_WINDOW);
    }
}

fn base64_encode(input: &[u8]) -> String {
    const TABLE: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = String::with_capacity(input.len().div_ceil(3) * 4);
    for chunk in input.chunks(3) {
        let b0 = chunk[0] as u32;
        let b1 = chunk.get(1).copied().unwrap_or(0) as u32;
        let b2 = chunk.get(2).copied().unwrap_or(0) as u32;
        let triple = (b0 << 16) | (b1 << 8) | b2;
        out.push(TABLE[((triple >> 18) & 0x3f) as usize] as char);
        out.push(TABLE[((triple >> 12) & 0x3f) as usize] as char);
        out.push(if chunk.len() > 1 {
            TABLE[((triple >> 6) & 0x3f) as usize] as char
        } else {
            '='
        });
        out.push(if chunk.len() > 2 {
            TABLE[(triple & 0x3f) as usize] as char
        } else {
            '='
        });
    }
    out
}

fn basic_auth_token(secret: &str) -> String {
    base64_encode(format!("x-access-token:{secret}").as_bytes())
}

fn apply_github_extraheader(command: &mut Command, secret: &str) {
    let count = std::env::var("GIT_CONFIG_COUNT")
        .ok()
        .and_then(|value| value.parse::<usize>().ok())
        .unwrap_or(0);
    command.env("GIT_CONFIG_COUNT", (count + 1).to_string());
    command.env(
        format!("GIT_CONFIG_KEY_{count}"),
        "http.https://github.com/.extraheader",
    );
    command.env(
        format!("GIT_CONFIG_VALUE_{count}"),
        format!("Authorization: Basic {}", basic_auth_token(secret)),
    );
}

struct AskPassGuard {
    _dir: tempfile::TempDir,
    script_path: PathBuf,
}

impl AskPassGuard {
    fn create() -> Result<Self, GitError> {
        let dir = tempfile::Builder::new()
            .prefix("noir-git-askpass-")
            .tempdir()
            .map_err(|error| GitError::Io {
                message: error.to_string(),
            })?;

        #[cfg(unix)]
        let script_path = {
            use std::os::unix::fs::PermissionsExt;
            let path = dir.path().join("askpass.sh");
            let script = concat!(
                "#!/bin/sh\n",
                "case \"$1\" in\n",
                "  *Username*|*username*) printf '%s\\n' \"x-access-token\" ;;\n",
                "  *) printf '%s\\n' \"$NOIR_GIT_TOKEN\" ;;\n",
                "esac\n"
            );
            std::fs::write(&path, script).map_err(|error| GitError::Io {
                message: error.to_string(),
            })?;
            std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o700)).map_err(
                |error| GitError::Io {
                    message: error.to_string(),
                },
            )?;
            path
        };

        #[cfg(windows)]
        let script_path = {
            let path = dir.path().join("askpass.cmd");
            let script = concat!(
                "@echo off\r\n",
                "setlocal EnableDelayedExpansion\r\n",
                "set \"PROMPT=%~1\"\r\n",
                "if not \"!PROMPT:Username=!\"==\"!PROMPT!\" (\r\n",
                "  echo x-access-token\r\n",
                ") else if not \"!PROMPT:username=!\"==\"!PROMPT!\" (\r\n",
                "  echo x-access-token\r\n",
                ") else (\r\n",
                "  echo !NOIR_GIT_TOKEN!\r\n",
                ")\r\n"
            );
            std::fs::write(&path, script).map_err(|error| GitError::Io {
                message: error.to_string(),
            })?;
            path
        };

        Ok(Self {
            _dir: dir,
            script_path,
        })
    }
}

fn sanitize_output(text: &str, token: Option<&str>) -> String {
    let trimmed = text.trim();
    match token {
        Some(secret) if !secret.is_empty() => {
            let encoded = basic_auth_token(secret);
            trimmed.replace(secret, "***").replace(&encoded, "***")
        }
        _ => trimmed.to_string(),
    }
}

fn wait_with_timeout(
    mut child: std::process::Child,
    timeout: Duration,
    label: &str,
) -> Result<Output, GitError> {
    let stdout_pipe = child.stdout.take();
    let stderr_pipe = child.stderr.take();

    let stdout_handle = std::thread::spawn(move || {
        let mut buf = Vec::new();
        if let Some(mut pipe) = stdout_pipe {
            let _ = pipe.read_to_end(&mut buf);
        }
        buf
    });
    let stderr_handle = std::thread::spawn(move || {
        let mut buf = Vec::new();
        if let Some(mut pipe) = stderr_pipe {
            let _ = pipe.read_to_end(&mut buf);
        }
        buf
    });

    let deadline = Instant::now() + timeout;
    let mut poll_ms = 5u64;
    let status = loop {
        match child.try_wait() {
            Ok(Some(status)) => break status,
            Ok(None) => {
                let now = Instant::now();
                if now >= deadline {
                    let _ = child.kill();
                    let _ = child.wait();
                    drop(stdout_handle);
                    drop(stderr_handle);
                    return Err(GitError::CommandFailed {
                        message: format!("git {label} timed out after {}s", timeout.as_secs()),
                    });
                }
                let sleep_for = deadline
                    .saturating_duration_since(now)
                    .min(Duration::from_millis(poll_ms));
                std::thread::sleep(sleep_for);
                poll_ms = (poll_ms * 2).min(25);
            }
            Err(error) => {
                let _ = child.kill();
                let _ = child.wait();
                return Err(GitError::Io {
                    message: error.to_string(),
                });
            }
        }
    };

    let stdout = stdout_handle.join().unwrap_or_default();
    let stderr = stderr_handle.join().unwrap_or_default();

    Ok(Output {
        status,
        stdout,
        stderr,
    })
}

fn command_label(args: &[&str]) -> &'static str {
    for arg in args {
        match *arg {
            "status" => return "status",
            "for-each-ref" => return "branches",
            "checkout" => return "checkout",
            "add" => return "stage",
            "reset" | "rm" => return "unstage",
            "commit" => return "commit",
            "push" => return "push",
            "pull" => return "pull",
            "fetch" => return "fetch",
            "clone" => return "clone",
            _ => {}
        }
    }
    "command"
}

fn run_git_with_timeout(
    cwd: &Path,
    args: &[&str],
    token: Option<&str>,
    timeout: Duration,
) -> Result<Output, GitError> {
    let _permit = GIT_SEMAPHORE.acquire();

    let mut command = Command::new("git");
    command.current_dir(cwd);
    let secret = token.filter(|value| !value.is_empty());
    if secret.is_some() {
        command.args(["-c", "credential.helper="]);
    }
    command.args(args);
    configure_command(&mut command);

    let _guard = if let Some(secret) = secret {
        let guard = AskPassGuard::create()?;
        command.env("GIT_ASKPASS", &guard.script_path);
        command.env("NOIR_GIT_TOKEN", secret);
        apply_github_extraheader(&mut command, secret);
        Some(guard)
    } else {
        None
    };

    let child = command.spawn().map_err(|error| {
        if error.kind() == std::io::ErrorKind::NotFound {
            GitError::GitNotInstalled
        } else {
            GitError::Io {
                message: error.to_string(),
            }
        }
    })?;

    wait_with_timeout(child, timeout, command_label(args))
}

fn run_git(cwd: &Path, args: &[&str], token: Option<&str>) -> Result<Output, GitError> {
    run_git_with_timeout(cwd, args, token, DEFAULT_GIT_TIMEOUT)
}

fn run_git_checked_with_timeout(
    cwd: &Path,
    args: &[&str],
    token: Option<&str>,
    timeout: Duration,
) -> Result<Output, GitError> {
    let output = run_git_with_timeout(cwd, args, token, timeout)?;
    if output.status.success() {
        return Ok(output);
    }

    let stderr = sanitize_output(&String::from_utf8_lossy(&output.stderr), token);
    let stdout = sanitize_output(&String::from_utf8_lossy(&output.stdout), token);
    let message = if !stderr.is_empty() {
        stderr
    } else if !stdout.is_empty() {
        stdout
    } else {
        format!("git exited with status {}", output.status)
    };
    Err(GitError::CommandFailed { message })
}

fn run_git_checked(cwd: &Path, args: &[&str], token: Option<&str>) -> Result<Output, GitError> {
    run_git_checked_with_timeout(cwd, args, token, DEFAULT_GIT_TIMEOUT)
}

fn repo_toplevel(workspace_root: Option<&Path>) -> Result<PathBuf, GitError> {
    let root = workspace_root.ok_or(GitError::NoWorkspace)?;
    let output = run_git(root, &["rev-parse", "--show-toplevel"], None)?;
    if !output.status.success() {
        return Err(GitError::NotARepository);
    }
    let path = String::from_utf8_lossy(&output.stdout).trim().to_string();
    if path.is_empty() {
        return Err(GitError::NotARepository);
    }
    Ok(PathBuf::from(path))
}

fn current_branch(toplevel: &Path) -> Option<String> {
    if let Ok(output) = run_git(toplevel, &["symbolic-ref", "--short", "HEAD"], None)
        && output.status.success()
    {
        let name = String::from_utf8_lossy(&output.stdout).trim().to_string();
        if !name.is_empty() {
            return Some(name);
        }
    }
    if let Ok(output) = run_git(toplevel, &["rev-parse", "--short", "HEAD"], None)
        && output.status.success()
    {
        let sha = String::from_utf8_lossy(&output.stdout).trim().to_string();
        if !sha.is_empty() {
            return Some(sha);
        }
    }
    None
}

fn status_label(code: char) -> String {
    match code {
        'M' => "modified",
        'A' => "added",
        'D' => "deleted",
        'R' => "renamed",
        'C' => "copied",
        'U' => "unmerged",
        '?' => "untracked",
        _ => "modified",
    }
    .to_string()
}

pub fn status(workspace_root: Option<&Path>) -> Result<GitStatus, GitError> {
    let toplevel = match repo_toplevel(workspace_root) {
        Ok(path) => path,
        Err(GitError::NoWorkspace) => {
            return Ok(GitStatus {
                state: GitRepoState::NoWorkspace,
                branch: None,
                changes: Vec::new(),
            });
        }
        Err(GitError::GitNotInstalled) => {
            return Ok(GitStatus {
                state: GitRepoState::GitNotInstalled,
                branch: None,
                changes: Vec::new(),
            });
        }
        Err(GitError::NotARepository) => {
            return Ok(GitStatus {
                state: GitRepoState::NotARepository,
                branch: None,
                changes: Vec::new(),
            });
        }
        Err(error) => return Err(error),
    };

    let branch = current_branch(&toplevel);
    let output = run_git_checked(
        &toplevel,
        &["-c", "core.quotepath=false", "status", "--porcelain=v1", "-z", "-uall"],
        None,
    )?;

    let mut changes = Vec::new();
    let records: Vec<&[u8]> = output.stdout.split(|byte| *byte == 0).collect();
    let mut index = 0;
    while index < records.len() {
        let record = records[index];
        index += 1;
        if record.len() < 4 {
            continue;
        }

        let x = record[0] as char;
        let y = record[1] as char;
        let rel_path = String::from_utf8_lossy(&record[3..]).into_owned();
        if x == 'R' || x == 'C' || y == 'R' || y == 'C' {
            index += 1;
        }

        let mut full_path_buf = toplevel.clone();
        for part in rel_path.split('/').filter(|part| !part.is_empty()) {
            full_path_buf.push(part);
        }
        let full_path = full_path_buf.to_string_lossy().into_owned();
        if x == '?' && y == '?' {
            changes.push(GitChange {
                path: rel_path,
                full_path,
                staged: false,
                status: status_label('?'),
            });
            continue;
        }

        if x != ' ' && x != '?' {
            changes.push(GitChange {
                path: rel_path.clone(),
                full_path: full_path.clone(),
                staged: true,
                status: status_label(x),
            });
        }
        if y != ' ' && y != '?' {
            changes.push(GitChange {
                path: rel_path,
                full_path,
                staged: false,
                status: status_label(y),
            });
        }
    }

    Ok(GitStatus {
        state: GitRepoState::Ready,
        branch,
        changes,
    })
}

pub fn branches(workspace_root: Option<&Path>) -> Result<Vec<GitBranch>, GitError> {
    let toplevel = repo_toplevel(workspace_root)?;
    let output = run_git_checked(
        &toplevel,
        &[
            "for-each-ref",
            "--format=%(refname:short)\t%(HEAD)",
            "refs/heads",
        ],
        None,
    )?;

    let stdout = String::from_utf8_lossy(&output.stdout);
    let mut list = Vec::new();
    for line in stdout.lines() {
        if line.trim().is_empty() {
            continue;
        }
        let mut parts = line.splitn(2, '\t');
        let name = parts.next().unwrap_or("").trim().to_string();
        let marker = parts.next().unwrap_or("").trim();
        if !name.is_empty() {
            list.push(GitBranch {
                name,
                current: marker == "*",
            });
        }
    }
    Ok(list)
}

fn validate_ref_or_path(value: &str, label: &str) -> Result<String, GitError> {
    let trimmed = value.trim();
    if trimmed.is_empty()
        || trimmed.starts_with('-')
        || trimmed.chars().any(|ch| ch.is_control())
    {
        return Err(GitError::InvalidInput {
            message: format!("Invalid {label}"),
        });
    }
    Ok(trimmed.to_string())
}

pub fn checkout(workspace_root: Option<&Path>, branch: String, create: bool) -> Result<(), GitError> {
    let toplevel = repo_toplevel(workspace_root)?;
    let branch = validate_ref_or_path(&branch, "branch name")?;
    if create {
        run_git_checked(&toplevel, &["checkout", "-b", &branch], None)?;
    } else {
        run_git_checked(&toplevel, &["checkout", &branch], None)?;
    }
    Ok(())
}

pub fn stage(workspace_root: Option<&Path>, path: Option<String>) -> Result<(), GitError> {
    let toplevel = repo_toplevel(workspace_root)?;
    match path {
        Some(target) => {
            let target = validate_ref_or_path(&target, "file path")?;
            run_git_checked(&toplevel, &["add", "--", &target], None)?;
        }
        None => {
            run_git_checked(&toplevel, &["add", "-A"], None)?;
        }
    }
    Ok(())
}

pub fn unstage(workspace_root: Option<&Path>, path: Option<String>) -> Result<(), GitError> {
    let toplevel = repo_toplevel(workspace_root)?;
    let has_head = run_git(&toplevel, &["rev-parse", "--verify", "HEAD"], None)
        .map(|output| output.status.success())
        .unwrap_or(false);

    if has_head {
        match path {
            Some(target) => {
                let target = validate_ref_or_path(&target, "file path")?;
                run_git_checked(&toplevel, &["reset", "HEAD", "--", &target], None)?;
            }
            None => {
                run_git_checked(&toplevel, &["reset", "HEAD", "--", "."], None)?;
            }
        }
    } else {
        match path {
            Some(target) => {
                let target = validate_ref_or_path(&target, "file path")?;
                run_git_checked(&toplevel, &["rm", "--cached", "--", &target], None)?;
            }
            None => {
                run_git_checked(&toplevel, &["rm", "--cached", "-r", "--", "."], None)?;
            }
        }
    }
    Ok(())
}

pub fn commit(workspace_root: Option<&Path>, message: String) -> Result<(), GitError> {
    let toplevel = repo_toplevel(workspace_root)?;
    let trimmed = message.trim();
    if trimmed.is_empty() {
        return Err(GitError::InvalidInput {
            message: "Commit message is required".to_string(),
        });
    }
    run_git_checked(&toplevel, &["commit", "-m", trimmed], None)?;
    Ok(())
}

pub fn push(workspace_root: Option<&Path>) -> Result<(), GitError> {
    let toplevel = repo_toplevel(workspace_root)?;
    let token = crate::github::load_token().ok().flatten();
    run_git_checked_with_timeout(&toplevel, &["push"], token.as_deref(), NETWORK_GIT_TIMEOUT)?;
    Ok(())
}

pub fn pull(workspace_root: Option<&Path>) -> Result<(), GitError> {
    let toplevel = repo_toplevel(workspace_root)?;
    let token = crate::github::load_token().ok().flatten();
    run_git_checked_with_timeout(&toplevel, &["pull"], token.as_deref(), NETWORK_GIT_TIMEOUT)?;
    Ok(())
}

pub(crate) fn origin_remote_url(workspace_root: Option<&Path>) -> Result<Option<String>, GitError> {
    let toplevel = repo_toplevel(workspace_root)?;
    let output = run_git(&toplevel, &["remote", "get-url", "origin"], None)?;
    if !output.status.success() {
        return Ok(None);
    }
    let url = String::from_utf8_lossy(&output.stdout).trim().to_string();
    if url.is_empty() {
        Ok(None)
    } else {
        Ok(Some(url))
    }
}

pub(crate) fn current_branch_name(workspace_root: Option<&Path>) -> Result<Option<String>, GitError> {
    let toplevel = repo_toplevel(workspace_root)?;
    let output = run_git(&toplevel, &["symbolic-ref", "--short", "HEAD"], None)?;
    if !output.status.success() {
        return Ok(None);
    }
    let name = String::from_utf8_lossy(&output.stdout).trim().to_string();
    if name.is_empty() {
        Ok(None)
    } else {
        Ok(Some(name))
    }
}

fn validate_branch_ref(branch: &str) -> Result<String, GitError> {
    let trimmed = validate_ref_or_path(branch, "branch name")?;
    if trimmed.contains("..") || trimmed.chars().any(|ch| ch.is_whitespace()) {
        return Err(GitError::InvalidInput {
            message: "Invalid branch name".to_string(),
        });
    }
    Ok(trimmed)
}

pub(crate) fn push_branch(workspace_root: Option<&Path>, branch: &str) -> Result<(), GitError> {
    let toplevel = repo_toplevel(workspace_root)?;
    let branch = validate_branch_ref(branch)?;
    let token = crate::github::load_token().ok().flatten();
    let refspec = format!("refs/heads/{branch}");
    run_git_checked_with_timeout(
        &toplevel,
        &["push", "-u", "origin", &refspec],
        token.as_deref(),
        NETWORK_GIT_TIMEOUT,
    )?;
    Ok(())
}

pub(crate) fn checkout_remote_branch(
    workspace_root: Option<&Path>,
    head_ref: &str,
) -> Result<(), GitError> {
    let toplevel = repo_toplevel(workspace_root)?;
    let branch = validate_branch_ref(head_ref)?;
    let token = crate::github::load_token().ok().flatten();
    let remote_tracking = format!("refs/remotes/origin/{branch}");
    let refspec = format!("+refs/heads/{branch}:{remote_tracking}");
    run_git_checked_with_timeout(
        &toplevel,
        &["fetch", "origin", &refspec],
        token.as_deref(),
        NETWORK_GIT_TIMEOUT,
    )?;

    let local_ref = format!("refs/heads/{branch}");
    let local_exists = run_git(&toplevel, &["show-ref", "--verify", "--quiet", &local_ref], None)
        .map(|output| output.status.success())
        .unwrap_or(false);

    if local_exists {
        run_git_checked(&toplevel, &["checkout", &branch], None)?;
        if let Ok(status_out) = run_git(&toplevel, &["status", "--porcelain"], None)
            && status_out.status.success()
            && status_out.stdout.is_empty()
        {
            let _ = run_git(&toplevel, &["merge", "--ff-only", &remote_tracking], None);
        }
    } else {
        run_git_checked(
            &toplevel,
            &["checkout", "-b", &branch, "--track", &remote_tracking],
            None,
        )?;
    }

    Ok(())
}

fn validate_repo_dir_name(name: &str) -> Result<String, GitError> {
    let trimmed = name.trim();
    if trimmed.is_empty()
        || trimmed == "."
        || trimmed == ".."
        || trimmed.starts_with('-')
        || trimmed.contains('/')
        || trimmed.contains('\\')
        || trimmed.contains('\0')
        || trimmed.chars().any(|ch| ch.is_control())
    {
        return Err(GitError::InvalidInput {
            message: "Invalid repository name".to_string(),
        });
    }
    Ok(trimmed.to_string())
}

pub fn clone_repo(
    clone_url: &str,
    parent_dir: &Path,
    repo_name: &str,
) -> Result<PathBuf, GitError> {
    let parsed_url =
        crate::github::validate_github_url(clone_url.trim()).map_err(|_| GitError::InvalidInput {
            message: "Invalid GitHub repository URL".to_string(),
        })?;
    if parsed_url.as_str().chars().any(|ch| ch.is_control()) {
        return Err(GitError::InvalidInput {
            message: "Invalid GitHub repository URL".to_string(),
        });
    }

    let clean_name = validate_repo_dir_name(repo_name)?;
    if !parent_dir.is_dir() {
        return Err(GitError::InvalidInput {
            message: "Selected destination is not a directory".to_string(),
        });
    }

    let target_dir = parent_dir.join(&clean_name);
    if target_dir.exists() {
        return Err(GitError::InvalidInput {
            message: format!("Destination already exists: {clean_name}"),
        });
    }

    let target_str = target_dir.to_str().ok_or_else(|| GitError::InvalidInput {
        message: "Invalid destination path".to_string(),
    })?;
    let token = crate::github::load_token().ok().flatten();

    run_git_checked_with_timeout(
        parent_dir,
        &["clone", "--", parsed_url.as_str(), target_str],
        token.as_deref(),
        CLONE_GIT_TIMEOUT,
    )?;

    Ok(target_dir)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sanitize_output_redacts_raw_and_basic_auth_tokens() {
        let secret = "ghp_secretToken123";
        let basic = basic_auth_token(secret);
        let raw = format!("fatal: token {secret} header Authorization: Basic {basic}");
        let sanitized = sanitize_output(&raw, Some(secret));
        assert!(!sanitized.contains(secret));
        assert!(!sanitized.contains(&basic));
        assert_eq!(sanitized, "fatal: token *** header Authorization: Basic ***");
    }

    #[test]
    fn base64_encodes_rfc4648_vectors() {
        assert_eq!(base64_encode(b""), "");
        assert_eq!(base64_encode(b"f"), "Zg==");
        assert_eq!(base64_encode(b"fo"), "Zm8=");
        assert_eq!(base64_encode(b"foo"), "Zm9v");
        assert_eq!(base64_encode(b"x-access-token:abc"), "eC1hY2Nlc3MtdG9rZW46YWJj");
    }

    #[cfg(unix)]
    #[test]
    fn wait_with_timeout_drains_large_streams_and_enforces_deadline() {
        let mut ok_cmd = Command::new("/bin/sh");
        ok_cmd.args(["-c", "head -c 131072 /dev/zero | tr '\\0' 'a'"]);
        configure_command(&mut ok_cmd);
        let out = wait_with_timeout(ok_cmd.spawn().unwrap(), Duration::from_secs(5), "test")
            .expect("large output should not deadlock");
        assert_eq!(out.stdout.len(), 131_072);

        let mut slow_cmd = Command::new("/bin/sh");
        slow_cmd.args(["-c", "sleep 2"]);
        configure_command(&mut slow_cmd);
        let err = wait_with_timeout(slow_cmd.spawn().unwrap(), Duration::from_millis(80), "push")
            .expect_err("slow command should time out");
        assert!(matches!(err, GitError::CommandFailed { message } if message.contains("timed out")));
    }
}
