use serde::{Deserialize, Serialize};
use std::{
    collections::HashMap,
    env, fs,
    path::{Path, PathBuf},
    process::{Command, Stdio},
    sync::Mutex,
    thread,
    time::{Duration, Instant},
};

const TIMEOUT: Duration = Duration::from_secs(3);

#[derive(Clone, Copy, Debug, Deserialize, Serialize, Eq, Hash, PartialEq)]
#[serde(rename_all = "camelCase")]
pub enum Tool {
    Node, Npm, Pnpm, Yarn, Bun, Git, Rust, Cargo, Python, Docker,
}

impl Tool {
    fn names(self) -> &'static [&'static str] {
        match self {
            Self::Node => &["node"], Self::Npm => &["npm"], Self::Pnpm => &["pnpm"],
            Self::Yarn => &["yarn"], Self::Bun => &["bun"], Self::Git => &["git"],
            Self::Rust => &["rustc"], Self::Cargo => &["cargo"],
            Self::Python => &["python3", "python"], Self::Docker => &["docker"],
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
}

#[derive(Clone, Copy, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
enum DetectionError { Timeout, Execution, InvalidOutput }

#[derive(Default)]
pub struct EnvironmentCache(Mutex<HashMap<Tool, Detection>>);

impl EnvironmentCache {
    pub fn detect(&self, tool: Tool, refresh: bool) -> Detection {
        self.detect_with(tool, refresh, || detect(tool, &search_paths(), TIMEOUT))
    }

    fn detect_with(&self, tool: Tool, refresh: bool, run: impl FnOnce() -> Detection) -> Detection {
        // Keep the lock while detecting so concurrent requests share the same result.
        let mut cache = self.0.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
        if !refresh {
            if let Some(result) = cache.get(&tool) { return result.clone(); }
        }
        let result = run();
        cache.insert(tool, result.clone());
        result
    }
}

fn search_paths() -> Vec<PathBuf> {
    let mut paths: Vec<_> = env::var_os("PATH").map(|value| env::split_paths(&value).filter(|p| p.is_absolute()).collect()).unwrap_or_default();
    if let Some(home) = env::var_os(if cfg!(windows) { "USERPROFILE" } else { "HOME" }) {
        let home = PathBuf::from(home);
        for suffix in [".cargo/bin", ".local/bin", ".bun/bin", ".deno/bin", "bin", "Library/pnpm", "AppData/Local/pnpm", "AppData/Roaming/npm"] {
            paths.push(home.join(suffix));
        }
        // nvm installs each version in a separate directory; newest lexical entry first.
        let nvm = home.join(".nvm/versions/node");
        if let Ok(entries) = fs::read_dir(nvm) {
            let mut versions: Vec<_> = entries.filter_map(|entry| entry.ok().map(|e| e.path().join("bin"))).collect();
            versions.sort_by(|a, b| b.cmp(a));
            paths.extend(versions);
        }
    }
    if cfg!(unix) { paths.extend([PathBuf::from("/usr/local/bin"), PathBuf::from("/opt/homebrew/bin"), PathBuf::from("/usr/bin"), PathBuf::from("/bin")]); }
    paths
}

fn find(tool: Tool, paths: &[PathBuf]) -> Option<PathBuf> {
    for dir in paths {
        for name in tool.names() {
            #[cfg(windows)]
            let candidates = [format!("{name}.exe"), format!("{name}.cmd"), format!("{name}.bat")];
            #[cfg(not(windows))]
            let candidates = [name.to_string()];
            for name in candidates {
                let path = dir.join(name);
                if is_executable(&path) { return Some(path); }
            }
        }
    }
    None
}

fn is_executable(path: &Path) -> bool {
    let Ok(metadata) = fs::metadata(path) else { return false; };
    if !metadata.is_file() { return false; }
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        metadata.permissions().mode() & 0o111 != 0
    }
    #[cfg(not(unix))]
    { true }
}

fn detect(tool: Tool, paths: &[PathBuf], timeout: Duration) -> Detection {
    let Some(path) = find(tool, paths) else {
        return Detection { tool, installed: false, path: None, version: None, error: None };
    };
    let version = version(&path, paths, timeout);
    Detection { tool, installed: true, path: Some(path), version: version.as_ref().ok().cloned(), error: version.err() }
}

fn version(path: &Path, paths: &[PathBuf], timeout: Duration) -> Result<String, DetectionError> {
    let output = tempfile::tempfile().map_err(|_| DetectionError::Execution)?;
    let stderr = output.try_clone().map_err(|_| DetectionError::Execution)?;
    let mut command = Command::new(path);
    command.arg("--version").stdin(Stdio::null()).stdout(Stdio::from(output.try_clone().map_err(|_| DetectionError::Execution)?)).stderr(Stdio::from(stderr));
    // Do not run from a project directory or search relative PATH entries.
    command.current_dir(env::temp_dir());
    command.env("COREPACK_ENABLE_NETWORK", "0").env("COREPACK_ENABLE_AUTO_PIN", "0");
    if let Ok(path) = env::join_paths(paths) { command.env("PATH", path); }
    #[cfg(windows)]
    { use std::os::windows::process::CommandExt; command.creation_flags(0x08000000); }
    let mut child = command.spawn().map_err(|_| DetectionError::Execution)?;
    let started = Instant::now();
    loop {
        match child.try_wait() {
            Ok(Some(status)) => {
                if !status.success() { return Err(DetectionError::Execution); }
                use std::io::{Read, Seek, SeekFrom};
                let mut output = output;
                output.seek(SeekFrom::Start(0)).map_err(|_| DetectionError::Execution)?;
                let mut bytes = Vec::new();
                output.take(4096).read_to_end(&mut bytes).map_err(|_| DetectionError::Execution)?;
                let text = String::from_utf8_lossy(&bytes);
                return text.lines().find(|line| !line.trim().is_empty()).map(|line| line.trim().to_string()).ok_or(DetectionError::InvalidOutput);
            }
            Ok(None) if started.elapsed() < timeout => thread::sleep(Duration::from_millis(20)),
            Ok(None) => { let _ = child.kill(); let _ = child.wait(); return Err(DetectionError::Timeout); }
            Err(_) => { let _ = child.kill(); let _ = child.wait(); return Err(DetectionError::Execution); }
        }
    }
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;
    use std::os::unix::fs::PermissionsExt;
    fn executable(dir: &Path, name: &str, script: &str) {
        let path = dir.join(name); fs::write(&path, script).unwrap();
        fs::set_permissions(path, fs::Permissions::from_mode(0o755)).unwrap();
    }
    #[test]
    fn detects_versions_and_missing_tools() {
        let dir = tempfile::tempdir().unwrap();
        executable(dir.path(), "node", "#!/bin/sh\necho v22.1.0\n");
        let result = detect(Tool::Node, &[dir.path().to_path_buf()], TIMEOUT);
        assert!(result.installed); assert_eq!(result.version.as_deref(), Some("v22.1.0"));
        assert_eq!(result.path.as_deref(), Some(dir.path().join("node").as_path()));
        assert!(!detect(Tool::Docker, &[dir.path().to_path_buf()], TIMEOUT).installed);
    }
    #[test]
    fn reports_timeout_and_failed_process() {
        let dir = tempfile::tempdir().unwrap();
        executable(dir.path(), "git", "#!/bin/sh\nexec sleep 2\n");
        let result = detect(Tool::Git, &[dir.path().to_path_buf()], Duration::from_millis(50));
        assert!(matches!(result.error, Some(DetectionError::Timeout)));
        executable(dir.path(), "git", "#!/bin/sh\nexit 1\n");
        assert!(matches!(detect(Tool::Git, &[dir.path().to_path_buf()], TIMEOUT).error, Some(DetectionError::Execution)));
    }
    #[test]
    fn caches_until_explicit_refresh() {
        let cache = EnvironmentCache::default();
        let dir = tempfile::tempdir().unwrap();
        let paths = vec![dir.path().to_path_buf()];
        assert!(!cache.detect_with(Tool::Node, false, || detect(Tool::Node, &paths, TIMEOUT)).installed);
        executable(dir.path(), "node", "#!/bin/sh\necho v22\n");
        assert!(!cache.detect_with(Tool::Node, false, || panic!("cached result should be used")).installed);
        assert!(cache.detect_with(Tool::Node, true, || detect(Tool::Node, &paths, TIMEOUT)).installed);
    }

}
