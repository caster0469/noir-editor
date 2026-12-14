use serde::{Deserialize, Serialize};
use std::{
    collections::{HashMap, HashSet},
    env, fs,
    path::{Path, PathBuf},
    process::{Command, Stdio},
    sync::{Arc, Mutex, OnceLock},
    thread,
    time::{Duration, Instant},
};

const TIMEOUT: Duration = Duration::from_secs(3);
#[cfg(unix)]
const SHELL_PATH_TIMEOUT: Duration = Duration::from_secs(2);
#[cfg(unix)]
const PATH_MARKER: &str = "__NOIR_PATH__";

#[derive(Clone, Copy, Debug, Deserialize, Serialize, Eq, Hash, PartialEq)]
#[serde(rename_all = "camelCase")]
pub enum Tool {
    Node,
    Npm,
    Pnpm,
    Yarn,
    Bun,
    Git,
    Rust,
    Cargo,
    Python,
    Docker,
}

impl Tool {
    fn names(self) -> &'static [&'static str] {
        match self {
            Self::Node => &["node"],
            Self::Npm => &["npm"],
            Self::Pnpm => &["pnpm"],
            Self::Yarn => &["yarn"],
            Self::Bun => &["bun"],
            Self::Git => &["git"],
            Self::Rust => &["rustc"],
            Self::Cargo => &["cargo"],
            Self::Python => &["python3", "python"],
            Self::Docker => &["docker"],
        }
    }
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Detection {
    tool: Tool,
    installed: bool,
    path: Option<PathBuf>,
    version: Option<String>,
    error: Option<DetectionError>,
    can_install: bool,
}

#[derive(Clone, Copy, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
enum DetectionError {
    Timeout,
    Execution,
    InvalidOutput,
}

type ToolCache = Arc<Mutex<Option<Detection>>>;
#[derive(Default)]
pub struct EnvironmentCache(Mutex<HashMap<Tool, ToolCache>>);

impl EnvironmentCache {
    pub fn detect(&self, tool: Tool, refresh: bool) -> Detection {
        self.detect_with(tool, refresh, || detect(tool, &search_paths(), TIMEOUT))
    }

    fn detect_with(&self, tool: Tool, refresh: bool, run: impl FnOnce() -> Detection) -> Detection {
        let entry = self
            .0
            .lock()
            .unwrap_or_else(|p| p.into_inner())
            .entry(tool)
            .or_default()
            .clone();
        // Serialize only requests for the same tool; never hold the map during execution.
        let mut cache = entry.lock().unwrap_or_else(|p| p.into_inner());
        if !refresh && let Some(result) = cache.as_ref() {
            return result.clone();
        }
        let result = run();
        *cache = Some(result.clone());
        result
    }
}

pub enum InstallPlan {
    Command { command: Command, display: String },
    Url(&'static str),
}

pub fn install_plan(tool: Tool) -> InstallPlan {
    install_plan_with(tool, &search_paths())
}

fn install_command(program: &Path, paths: &[PathBuf]) -> Command {
    let mut command = Command::new(program);
    if let Ok(path) = env::join_paths(paths) {
        command.env("PATH", path);
    }
    command.current_dir(env::temp_dir());
    command
}

fn fallback_url(tool: Tool) -> &'static str {
    match tool {
        Tool::Node | Tool::Npm => "https://nodejs.org/",
        Tool::Pnpm => "https://pnpm.io/installation",
        Tool::Yarn => "https://yarnpkg.com/getting-started/install",
        Tool::Bun => "https://bun.sh/",
        Tool::Rust | Tool::Cargo => "https://rustup.rs/",
        Tool::Git => "https://git-scm.com/downloads",
        Tool::Python => "https://www.python.org/downloads/",
        Tool::Docker => "https://www.docker.com/get-started/",
    }
}

pub fn install_plan_with(tool: Tool, paths: &[PathBuf]) -> InstallPlan {
    if matches!(tool, Tool::Pnpm | Tool::Yarn)
        && let Some(npm) = find(Tool::Npm, paths)
    {
        let pkg = if tool == Tool::Pnpm { "pnpm" } else { "yarn" };
        let mut command = install_command(&npm, paths);
        command.args(["install", "-g", pkg]);
        return InstallPlan::Command {
            command,
            display: format!("npm install -g {pkg}"),
        };
    }

    #[cfg(target_os = "macos")]
    {
        match tool {
            Tool::Node | Tool::Npm => {
                if let Some(brew) = find_names(&["brew"], paths) {
                    let mut command = install_command(&brew, paths);
                    command.args(["install", "node"]);
                    return InstallPlan::Command {
                        command,
                        display: "brew install node".into(),
                    };
                }
            }
            Tool::Git => {
                if let Some(brew) = find_names(&["brew"], paths) {
                    let mut command = install_command(&brew, paths);
                    command.args(["install", "git"]);
                    return InstallPlan::Command {
                        command,
                        display: "brew install git".into(),
                    };
                }
            }
            Tool::Rust | Tool::Cargo => {
                if let Some(sh) = find_names(&["sh"], paths)
                    && find_names(&["curl"], paths).is_some()
                {
                    let script = "curl --proto '=https' --tlsv1.2 -sSf https://sh.rustup.rs | sh -s -- -y";
                    let mut command = install_command(&sh, paths);
                    command.args(["-c", script]);
                    return InstallPlan::Command {
                        command,
                        display: script.into(),
                    };
                }
            }
            Tool::Bun => {
                if let Some(bash) = find_names(&["bash"], paths)
                    && find_names(&["curl"], paths).is_some()
                {
                    let script = "curl -fsSL https://bun.sh/install | bash";
                    let mut command = install_command(&bash, paths);
                    command.args(["-c", script]);
                    return InstallPlan::Command {
                        command,
                        display: script.into(),
                    };
                }
            }
            _ => {}
        }
    }

    #[cfg(target_os = "windows")]
    {
        if let Some(winget) = find_names(&["winget"], paths) {
            let package_id = match tool {
                Tool::Node | Tool::Npm => Some("OpenJS.NodeJS.LTS"),
                Tool::Git => Some("Git.Git"),
                Tool::Rust | Tool::Cargo => Some("Rustlang.Rustup"),
                Tool::Bun => Some("Oven-sh.Bun"),
                _ => None,
            };
            if let Some(id) = package_id {
                let mut command = install_command(&winget, paths);
                command.args([
                    "install",
                    "--id",
                    id,
                    "-e",
                    "--accept-source-agreements",
                    "--accept-package-agreements",
                ]);
                return InstallPlan::Command {
                    command,
                    display: format!("winget install --id {id} -e"),
                };
            }
        }
    }

    #[cfg(not(any(target_os = "macos", target_os = "windows")))]
    {
        match tool {
            Tool::Rust | Tool::Cargo => {
                if let Some(sh) = find_names(&["sh"], paths)
                    && find_names(&["curl"], paths).is_some()
                {
                    let script = "curl --proto '=https' --tlsv1.2 -sSf https://sh.rustup.rs | sh -s -- -y";
                    let mut command = install_command(&sh, paths);
                    command.args(["-c", script]);
                    return InstallPlan::Command {
                        command,
                        display: script.into(),
                    };
                }
            }
            Tool::Bun => {
                if let Some(bash) = find_names(&["bash"], paths)
                    && find_names(&["curl"], paths).is_some()
                {
                    let script = "curl -fsSL https://bun.sh/install | bash";
                    let mut command = install_command(&bash, paths);
                    command.args(["-c", script]);
                    return InstallPlan::Command {
                        command,
                        display: script.into(),
                    };
                }
            }
            _ => {}
        }
    }

    InstallPlan::Url(fallback_url(tool))
}

pub fn project_command(tool: Tool) -> Option<Command> {
    let paths = search_paths();
    let executable = find(tool, &paths)?;
    let path = env::join_paths(paths).ok()?;
    let mut command = Command::new(executable);
    command.env("PATH", path);
    Some(command)
}

#[cfg(unix)]
pub fn init_process_path() {
    static INIT: OnceLock<()> = OnceLock::new();
    INIT.get_or_init(|| {
        let shell = preferred_login_shell();
        let shell_paths = read_login_shell_path(&shell, SHELL_PATH_TIMEOUT);
        let current_paths: Vec<PathBuf> = env::var_os("PATH")
            .map(|value| env::split_paths(&value).collect())
            .unwrap_or_default();
        let home = env::var_os("HOME").map(PathBuf::from);
        let merged = merge_unix_paths(shell_paths, current_paths, home.as_deref());
        if let Ok(joined) = env::join_paths(&merged) {
            // Called once during single-threaded startup before Tauri spawns worker threads.
            unsafe {
                env::set_var("PATH", &joined);
            }
        }
    });
}

#[cfg(not(unix))]
pub fn init_process_path() {}

#[cfg(unix)]
fn preferred_login_shell() -> PathBuf {
    if let Some(shell) = env::var_os("SHELL") {
        let path = PathBuf::from(&shell);
        if !shell.is_empty() && path.is_file() {
            return path;
        }
    }
    if cfg!(target_os = "macos") {
        let zsh = PathBuf::from("/bin/zsh");
        if zsh.is_file() {
            return zsh;
        }
    }
    PathBuf::from("/bin/sh")
}

#[cfg(unix)]
fn extract_marked_path(output: &str) -> Option<&str> {
    let (_, rest) = output.split_once(PATH_MARKER)?;
    let (value, _) = rest.split_once(PATH_MARKER)?;
    let trimmed = value.trim_matches(['\r', '\n']);
    (!trimmed.is_empty()).then_some(trimmed)
}

#[cfg(unix)]
fn read_login_shell_path(shell: &Path, timeout: Duration) -> Vec<PathBuf> {
    use std::io::{Read, Seek, SeekFrom};
    use std::os::unix::process::CommandExt;

    let Ok(output) = tempfile::tempfile() else {
        return Vec::new();
    };
    let Ok(stdout) = output.try_clone() else {
        return Vec::new();
    };

    let is_fish = shell.file_name().and_then(|name| name.to_str()) == Some("fish");
    let script = if is_fish {
        format!("printf \"{PATH_MARKER}%s{PATH_MARKER}\" (string join : $PATH)")
    } else {
        format!("printf \"{PATH_MARKER}%s{PATH_MARKER}\" \"$PATH\"")
    };

    let mut command = Command::new(shell);
    command
        .args(["-lc", &script])
        .stdin(Stdio::null())
        .stdout(Stdio::from(stdout))
        .stderr(Stdio::null())
        .current_dir(env::temp_dir())
        .process_group(0);

    let Ok(mut child) = command.spawn() else {
        return Vec::new();
    };
    let started = Instant::now();
    loop {
        match child.try_wait() {
            Ok(Some(status)) => {
                if !status.success() {
                    return Vec::new();
                }
                let mut output = output;
                if output.seek(SeekFrom::Start(0)).is_err() {
                    return Vec::new();
                }
                let mut bytes = Vec::new();
                if output.take(65536).read_to_end(&mut bytes).is_err() {
                    return Vec::new();
                }
                let text = String::from_utf8_lossy(&bytes);
                let Some(raw_path) = extract_marked_path(&text) else {
                    return Vec::new();
                };
                return env::split_paths(raw_path)
                    .filter(|path| path.is_absolute())
                    .collect();
            }
            Ok(None) if started.elapsed() < timeout => thread::sleep(Duration::from_millis(20)),
            Ok(None) | Err(_) => {
                terminate(&mut child);
                return Vec::new();
            }
        }
    }
}

#[cfg(unix)]
fn standard_unix_user_paths(home: Option<&Path>) -> Vec<PathBuf> {
    let mut dirs = Vec::new();
    if let Some(home) = home {
        for suffix in [
            ".volta/bin",
            ".local/share/mise/shims",
            ".asdf/shims",
            ".cargo/bin",
            "go/bin",
            ".npm-global/bin",
            ".local/bin",
            ".bun/bin",
            ".deno/bin",
            "bin",
        ] {
            dirs.push(home.join(suffix));
        }
        if let Some(latest_nvm) = nvm_node_bin_dirs(home).into_iter().next() {
            dirs.push(latest_nvm);
        }
    }
    dirs.push(PathBuf::from("/opt/homebrew/bin"));
    dirs.push(PathBuf::from("/usr/local/bin"));
    dirs
}

#[cfg(unix)]
fn merge_unix_paths(
    shell_paths: Vec<PathBuf>,
    current_paths: Vec<PathBuf>,
    home: Option<&Path>,
) -> Vec<PathBuf> {
    let mut merged = Vec::new();
    let mut seen = HashSet::new();
    let mut push_unique = |path: PathBuf| {
        if path.is_absolute() && seen.insert(path.clone()) {
            merged.push(path);
        }
    };

    for path in shell_paths {
        push_unique(path);
    }
    for path in standard_unix_user_paths(home) {
        if path.is_dir() {
            push_unique(path);
        }
    }
    for path in current_paths {
        push_unique(path);
    }
    for path in [PathBuf::from("/usr/bin"), PathBuf::from("/bin")] {
        if path.is_dir() {
            push_unique(path);
        }
    }
    merged
}

fn nvm_node_bin_dirs(home: &Path) -> Vec<PathBuf> {
    let nvm = home.join(".nvm/versions/node");
    let Ok(entries) = fs::read_dir(nvm) else {
        return Vec::new();
    };
    let mut versions: Vec<_> = entries
        .filter_map(|entry| entry.ok().map(|e| e.path().join("bin")))
        .collect();
    versions.retain(|p| node_version(p).is_some());
    versions.sort_by_key(|p| std::cmp::Reverse(node_version(p)));
    versions
}

fn search_paths() -> Vec<PathBuf> {
    let mut paths: Vec<_> = env::var_os("PATH")
        .map(|value| env::split_paths(&value).collect())
        .unwrap_or_default();
    if let Some(home) = env::var_os(if cfg!(windows) { "USERPROFILE" } else { "HOME" }) {
        let home = PathBuf::from(home);
        for suffix in [
            ".volta/bin",
            ".local/share/mise/shims",
            ".asdf/shims",
            ".cargo/bin",
            "go/bin",
            ".npm-global/bin",
            ".local/bin",
            ".bun/bin",
            ".deno/bin",
            "bin",
            "Library/pnpm",
            "AppData/Local/pnpm",
            "AppData/Roaming/npm",
            "AppData/Local/Microsoft/WindowsApps",
        ] {
            paths.push(home.join(suffix));
        }
        // nvm installs each version in a separate directory; compare numeric components.
        paths.extend(nvm_node_bin_dirs(&home));
    }
    if cfg!(unix) {
        paths.extend([
            PathBuf::from("/opt/homebrew/bin"),
            PathBuf::from("/usr/local/bin"),
            PathBuf::from("/usr/bin"),
            PathBuf::from("/bin"),
        ]);
    }
    let mut seen = HashSet::new();
    paths.retain(|path| path.is_absolute() && seen.insert(path.clone()));
    paths
}

fn node_version(path: &Path) -> Option<(u64, u64, u64)> {
    let name = path.parent()?.file_name()?.to_str()?.strip_prefix('v')?;
    let mut parts = name.split('.');
    let version = (
        parts.next()?.parse().ok()?,
        parts.next()?.parse().ok()?,
        parts.next()?.parse().ok()?,
    );
    if parts.next().is_some() {
        return None;
    }
    Some(version)
}

fn find(tool: Tool, paths: &[PathBuf]) -> Option<PathBuf> {
    find_names(tool.names(), paths)
}

fn find_names(names: &[&str], paths: &[PathBuf]) -> Option<PathBuf> {
    for dir in paths {
        for name in names {
            #[cfg(windows)]
            let candidates = [
                format!("{name}.exe"),
                format!("{name}.cmd"),
                format!("{name}.bat"),
            ];
            #[cfg(not(windows))]
            let candidates = [name.to_string()];
            for name in candidates {
                let path = dir.join(name);
                if is_executable(&path) {
                    return Some(path);
                }
            }
        }
    }
    None
}

fn is_executable(path: &Path) -> bool {
    let Ok(metadata) = fs::metadata(path) else {
        return false;
    };
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        metadata.is_file() && metadata.permissions().mode() & 0o111 != 0
    }
    #[cfg(not(unix))]
    {
        metadata.is_file()
    }
}

fn detect(tool: Tool, paths: &[PathBuf], timeout: Duration) -> Detection {
    let Some(path) = find(tool, paths) else {
        let can_install = matches!(install_plan_with(tool, paths), InstallPlan::Command { .. });
        return Detection {
            tool,
            installed: false,
            path: None,
            version: None,
            error: None,
            can_install,
        };
    };
    let version = version(&path, paths, timeout);
    Detection {
        tool,
        installed: true,
        path: Some(path),
        version: version.as_ref().ok().cloned(),
        error: version.err(),
        can_install: false,
    }
}

fn version(path: &Path, paths: &[PathBuf], timeout: Duration) -> Result<String, DetectionError> {
    let output = tempfile::tempfile().map_err(|_| DetectionError::Execution)?;
    let stderr = output.try_clone().map_err(|_| DetectionError::Execution)?;
    let mut command = Command::new(path);
    command
        .arg("--version")
        .stdin(Stdio::null())
        .stdout(Stdio::from(
            output.try_clone().map_err(|_| DetectionError::Execution)?,
        ))
        .stderr(Stdio::from(stderr));
    // Do not run from a project directory or search relative PATH entries.
    command.current_dir(env::temp_dir());
    command
        .env("COREPACK_ENABLE_NETWORK", "0")
        .env("COREPACK_ENABLE_AUTO_PIN", "0");
    if let Ok(path) = env::join_paths(paths) {
        command.env("PATH", path);
    }
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        command.creation_flags(0x08000000);
    }
    #[cfg(unix)]
    {
        use std::os::unix::process::CommandExt;
        command.process_group(0);
    }
    let mut child = command.spawn().map_err(|_| DetectionError::Execution)?;
    let started = Instant::now();
    loop {
        match child.try_wait() {
            Ok(Some(status)) => {
                if !status.success() {
                    return Err(DetectionError::Execution);
                }
                use std::io::{Read, Seek, SeekFrom};
                let mut output = output;
                output
                    .seek(SeekFrom::Start(0))
                    .map_err(|_| DetectionError::Execution)?;
                let mut bytes = Vec::new();
                output
                    .take(4096)
                    .read_to_end(&mut bytes)
                    .map_err(|_| DetectionError::Execution)?;
                let text = String::from_utf8_lossy(&bytes);
                return text
                    .lines()
                    .find(|line| !line.trim().is_empty())
                    .map(|line| line.trim().to_string())
                    .ok_or(DetectionError::InvalidOutput);
            }
            Ok(None) if started.elapsed() < timeout => thread::sleep(Duration::from_millis(20)),
            Ok(None) => {
                terminate(&mut child);
                return Err(DetectionError::Timeout);
            }
            Err(_) => {
                terminate(&mut child);
                return Err(DetectionError::Execution);
            }
        }
    }
}

// Kill descendants before reaping the direct child, including shell wrappers.
fn terminate(child: &mut std::process::Child) {
    #[cfg(unix)]
    unsafe {
        libc::kill(-(child.id() as i32), libc::SIGKILL);
    }
    #[cfg(windows)]
    if let Some(root) = env::var_os("SystemRoot") {
        use std::os::windows::process::CommandExt;
        let _ = Command::new(PathBuf::from(root).join("System32/taskkill.exe"))
            .args(["/F", "/T", "/PID", &child.id().to_string()])
            .creation_flags(0x08000000)
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status();
    }
    let _ = child.kill();
    let _ = child.wait();
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;
    use std::os::unix::fs::PermissionsExt;
    fn executable(dir: &Path, name: &str, script: &str) {
        let path = dir.join(name);
        fs::write(&path, script).unwrap();
        fs::set_permissions(path, fs::Permissions::from_mode(0o755)).unwrap();
    }
    #[test]
    fn detects_versions_and_missing_tools() {
        let dir = tempfile::tempdir().unwrap();
        executable(dir.path(), "node", "#!/bin/sh\necho v22.1.0\n");
        let result = detect(Tool::Node, &[dir.path().to_path_buf()], TIMEOUT);
        assert!(result.installed);
        assert_eq!(result.version.as_deref(), Some("v22.1.0"));
        assert_eq!(
            result.path.as_deref(),
            Some(dir.path().join("node").as_path())
        );
        assert!(!detect(Tool::Docker, &[dir.path().to_path_buf()], TIMEOUT).installed);
    }
    #[test]
    fn reports_timeout_and_failed_process() {
        let dir = tempfile::tempdir().unwrap();
        executable(dir.path(), "git", "#!/bin/sh\nwhile :; do :; done\n");
        let result = detect(
            Tool::Git,
            &[dir.path().to_path_buf()],
            Duration::from_millis(50),
        );
        assert!(matches!(result.error, Some(DetectionError::Timeout)));
        executable(dir.path(), "git", "#!/bin/sh\nexit 1\n");
        assert!(matches!(
            detect(Tool::Git, &[dir.path().to_path_buf()], TIMEOUT).error,
            Some(DetectionError::Execution)
        ));
    }
    #[test]
    fn timeout_reaps_the_child() {
        let dir = tempfile::tempdir().unwrap();
        let pid_file = dir.path().join("pid");
        executable(
            dir.path(),
            "git",
            &format!(
                "#!/bin/sh\necho $$ > '{}'\nwhile :; do :; done\n",
                pid_file.display()
            ),
        );
        let result = detect(
            Tool::Git,
            &[dir.path().to_path_buf()],
            Duration::from_millis(200),
        );
        assert!(matches!(result.error, Some(DetectionError::Timeout)));
        let pid: i32 = fs::read_to_string(pid_file)
            .unwrap()
            .trim()
            .parse()
            .unwrap();
        assert_eq!(unsafe { libc::kill(pid, 0) }, -1);
        assert_eq!(
            std::io::Error::last_os_error().raw_os_error(),
            Some(libc::ESRCH)
        );
    }

    #[test]
    fn caches_until_explicit_refresh() {
        let cache = EnvironmentCache::default();
        let dir = tempfile::tempdir().unwrap();
        let paths = vec![dir.path().to_path_buf()];
        assert!(
            !cache
                .detect_with(Tool::Node, false, || detect(Tool::Node, &paths, TIMEOUT))
                .installed
        );
        executable(dir.path(), "node", "#!/bin/sh\necho v22\n");
        assert!(
            !cache
                .detect_with(Tool::Node, false, || panic!("cached result should be used"))
                .installed
        );
        assert!(
            cache
                .detect_with(Tool::Node, true, || detect(Tool::Node, &paths, TIMEOUT))
                .installed
        );
    }

    #[test]
    fn extracts_marked_path_ignoring_shell_noise() {
        let output = "Welcome!\n__NOIR_PATH__/opt/homebrew/bin:/usr/bin__NOIR_PATH__\nbye\n";
        assert_eq!(
            extract_marked_path(output),
            Some("/opt/homebrew/bin:/usr/bin")
        );
        assert_eq!(extract_marked_path("__NOIR_PATH____NOIR_PATH__"), None);
        assert_eq!(extract_marked_path("no marker here"), None);
    }

    #[test]
    fn merges_shell_and_standard_unix_paths_without_duplicates() {
        let home = tempfile::tempdir().unwrap();
        let volta = home.path().join(".volta/bin");
        let mise = home.path().join(".local/share/mise/shims");
        let cargo = home.path().join(".cargo/bin");
        let nvm_old = home.path().join(".nvm/versions/node/v20.11.0/bin");
        let nvm_new = home.path().join(".nvm/versions/node/v22.10.0/bin");
        for dir in [&volta, &mise, &cargo, &nvm_old, &nvm_new] {
            fs::create_dir_all(dir).unwrap();
        }

        let shell_custom = home.path().join("custom/bin");
        let merged = merge_unix_paths(
            vec![shell_custom.clone(), volta.clone()],
            vec![PathBuf::from("/usr/bin"), volta.clone(), PathBuf::from("relative/bin")],
            Some(home.path()),
        );

        assert_eq!(merged[0], shell_custom);
        assert_eq!(merged[1], volta);
        assert!(merged.contains(&mise));
        assert!(merged.contains(&cargo));
        assert!(merged.contains(&nvm_new));
        assert!(!merged.contains(&nvm_old));
        assert!(!merged.contains(&PathBuf::from("relative/bin")));
        assert_eq!(merged.iter().filter(|p| *p == &volta).count(), 1);
    }

    #[test]
    fn login_shell_path_probe_handles_success_and_timeout() {
        let dir = tempfile::tempdir().unwrap();
        let fake_shell = dir.path().join("fake-shell.sh");
        executable(
            dir.path(),
            "fake-shell.sh",
            "#!/bin/sh\necho 'banner'\nprintf '__NOIR_PATH__/custom/bin:/usr/local/bin__NOIR_PATH__'\n",
        );
        let paths = read_login_shell_path(&fake_shell, Duration::from_secs(1));
        assert_eq!(
            paths,
            vec![PathBuf::from("/custom/bin"), PathBuf::from("/usr/local/bin")]
        );

        let hanging_shell = dir.path().join("hang-shell.sh");
        executable(
            dir.path(),
            "hang-shell.sh",
            "#!/bin/sh\nwhile :; do :; done\n",
        );
        let timed_out = read_login_shell_path(&hanging_shell, Duration::from_millis(80));
        assert!(timed_out.is_empty());
    }
}

#[cfg(test)]
mod portable_tests {
    use super::*;
    #[test]
    fn nvm_versions_use_numeric_order() {
        let mut paths = ["v9.9.9/bin", "v22.9.0/bin", "v22.10.0/bin"].map(PathBuf::from);
        paths.sort_by_key(|p| std::cmp::Reverse(node_version(p)));
        assert_eq!(paths[0], PathBuf::from("v22.10.0/bin"));
        assert_eq!(node_version(Path::new("invalid/bin")), None);
    }
    #[test]
    fn detection_does_not_lock_other_tools() {
        let cache = EnvironmentCache::default();
        cache.detect_with(Tool::Node, false, || {
            assert!(cache.0.try_lock().is_ok());
            cache.detect_with(Tool::Git, false, || detect(Tool::Git, &[], TIMEOUT));
            detect(Tool::Node, &[], TIMEOUT)
        });
    }
}

#[cfg(all(test, windows))]
mod windows_tests {
    use super::*;
    #[test]
    fn detects_batch_wrappers_with_spaces_and_exe_precedence() {
        let dir = tempfile::Builder::new()
            .prefix("noir tools ")
            .tempdir()
            .unwrap();
        fs::write(dir.path().join("npm.cmd"), "@echo off\r\necho 10.0.0\r\n").unwrap();
        let paths = [dir.path().to_path_buf()];
        let result = detect(Tool::Npm, &paths, TIMEOUT);
        assert_eq!(result.version.as_deref(), Some("10.0.0"));
        fs::write(dir.path().join("npm.exe"), "placeholder").unwrap();
        assert_eq!(find(Tool::Npm, &paths), Some(dir.path().join("npm.exe")));
    }
    #[test]
    fn terminates_batch_on_timeout() {
        let dir = tempfile::tempdir().unwrap();
        fs::write(
            dir.path().join("npm.cmd"),
            "@echo off\r\n:loop\r\ngoto loop\r\n",
        )
        .unwrap();
        let result = detect(
            Tool::Npm,
            &[dir.path().to_path_buf()],
            Duration::from_millis(50),
        );
        assert!(matches!(result.error, Some(DetectionError::Timeout)));
    }
}
