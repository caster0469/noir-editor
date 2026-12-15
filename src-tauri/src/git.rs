use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};
use std::process::{Command, Output};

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
    command.env("GIT_TERMINAL_PROMPT", "0");
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        command.creation_flags(CREATE_NO_WINDOW);
    }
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
                "echo %~1 | findstr /I \"Username\" >nul\r\n",
                "if %ERRORLEVEL%==0 (\r\n",
                "  echo x-access-token\r\n",
                ") else (\r\n",
                "  echo %NOIR_GIT_TOKEN%\r\n",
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
        Some(secret) if !secret.is_empty() => trimmed.replace(secret, "***"),
        _ => trimmed.to_string(),
    }
}

fn run_git(cwd: &Path, args: &[&str], token: Option<&str>) -> Result<Output, GitError> {
    let mut command = Command::new("git");
    command.current_dir(cwd).args(args);
    configure_command(&mut command);

    let _guard = if let Some(secret) = token.filter(|value| !value.is_empty()) {
        let guard = AskPassGuard::create()?;
        command.env("GIT_ASKPASS", &guard.script_path);
        command.env("NOIR_GIT_TOKEN", secret);
        Some(guard)
    } else {
        None
    };

    command.output().map_err(|error| {
        if error.kind() == std::io::ErrorKind::NotFound {
            GitError::GitNotInstalled
        } else {
            GitError::Io {
                message: error.to_string(),
            }
        }
    })
}

fn run_git_checked(cwd: &Path, args: &[&str], token: Option<&str>) -> Result<Output, GitError> {
    let output = run_git(cwd, args, token)?;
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
    run_git_checked(&toplevel, &["push"], token.as_deref())?;
    Ok(())
}

pub fn pull(workspace_root: Option<&Path>) -> Result<(), GitError> {
    let toplevel = repo_toplevel(workspace_root)?;
    let token = crate::github::load_token().ok().flatten();
    run_git_checked(&toplevel, &["pull"], token.as_deref())?;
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
    run_git_checked(&toplevel, &["push", "-u", "origin", &refspec], token.as_deref())?;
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
    run_git_checked(
        &toplevel,
        &["fetch", "origin", &refspec],
        token.as_deref(),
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

    run_git_checked(
        parent_dir,
        &["clone", "--", parsed_url.as_str(), target_str],
        token.as_deref(),
    )?;

    Ok(target_dir)
}
