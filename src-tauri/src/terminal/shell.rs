use portable_pty::CommandBuilder;
use serde::{Deserialize, Serialize};
use std::{
    env,
    path::{Path, PathBuf},
};

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Shell {
    #[cfg(unix)]
    Bash,
    #[cfg(unix)]
    Zsh,
    #[cfg(unix)]
    Fish,
    #[cfg(unix)]
    Sh,
    #[cfg(windows)]
    Cmd,
    #[cfg(windows)]
    #[serde(rename = "powerShell")]
    WindowsPs,
    #[cfg(windows)]
    Pwsh,
}

impl Shell {
    fn name(self) -> &'static str {
        match self {
            #[cfg(unix)]
            Self::Bash => "bash",
            #[cfg(unix)]
            Self::Zsh => "zsh",
            #[cfg(unix)]
            Self::Fish => "fish",
            #[cfg(unix)]
            Self::Sh => "sh",
            #[cfg(windows)]
            Self::Cmd => "cmd.exe",
            #[cfg(windows)]
            Self::WindowsPs => "powershell.exe",
            #[cfg(windows)]
            Self::Pwsh => "pwsh.exe",
        }
    }

    fn args(self) -> &'static [&'static str] {
        match self {
            #[cfg(unix)]
            Self::Bash => &["--noprofile", "--norc", "-i"],
            #[cfg(unix)]
            Self::Zsh => &["-f", "-i"],
            #[cfg(unix)]
            // The built-in fish prompt can invoke Git as soon as the shell starts.
            Self::Fish => &[
                "--no-config",
                "--init-command",
                "function fish_vcs_prompt; end",
                "-i",
            ],
            #[cfg(unix)]
            Self::Sh => &["-i"],
            #[cfg(windows)]
            Self::Cmd => &["/D"],
            #[cfg(windows)]
            Self::WindowsPs | Self::Pwsh => &["-NoLogo", "-NoProfile"],
        }
    }
}

#[cfg(unix)]
const SHELLS: [Shell; 4] = [Shell::Sh, Shell::Bash, Shell::Zsh, Shell::Fish];
#[cfg(windows)]
const SHELLS: [Shell; 3] = [Shell::Cmd, Shell::WindowsPs, Shell::Pwsh];

fn candidates(shell: Shell) -> impl Iterator<Item = PathBuf> {
    #[cfg(unix)]
    let paths = [
        "/bin",
        "/usr/bin",
        "/usr/local/bin",
        "/opt/homebrew/bin",
        "/opt/local/bin",
    ]
    .into_iter()
    .map(PathBuf::from);

    #[cfg(windows)]
    let paths = match shell {
        Shell::Pwsh => {
            env::var_os("ProgramFiles").map(|path| PathBuf::from(path).join(r"PowerShell\7"))
        }
        Shell::Cmd => env::var_os("SystemRoot").map(|path| PathBuf::from(path).join("System32")),
        Shell::WindowsPs => env::var_os("SystemRoot")
            .map(|path| PathBuf::from(path).join(r"System32\WindowsPowerShell\v1.0")),
    }
    .into_iter();

    paths.map(move |path| path.join(shell.name()))
}

fn trusted_shell(path: &Path, root: &Path) -> bool {
    if !path.is_absolute() || path.starts_with(root) {
        return false;
    }
    let Ok(target) = dunce::canonicalize(path) else {
        return false;
    };
    if target.starts_with(root) {
        return false;
    }
    let Ok(metadata) = target.metadata() else {
        return false;
    };
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        if metadata.permissions().mode() & 0o111 == 0 {
            return false;
        }
    }
    metadata.is_file()
}

#[cfg(unix)]
fn account_shell() -> Option<PathBuf> {
    use std::{ffi::CStr, os::unix::ffi::OsStrExt, ptr::null_mut};
    let mut buffer = [0; 16 * 1024];
    // SAFETY: getpwuid_r receives valid storage for the passwd structure and strings.
    unsafe {
        let mut entry: libc::passwd = std::mem::zeroed();
        let mut result = null_mut();
        let status = libc::getpwuid_r(
            libc::getuid(),
            &mut entry,
            buffer.as_mut_ptr(),
            buffer.len(),
            &mut result,
        );
        if status != 0 || result.is_null() || entry.pw_shell.is_null() {
            return None;
        }
        Some(std::ffi::OsStr::from_bytes(CStr::from_ptr(entry.pw_shell).to_bytes()).into())
    }
}

fn catalog(root: &Path) -> Vec<(Shell, PathBuf)> {
    let preferred = env::var_os(if cfg!(windows) { "COMSPEC" } else { "SHELL" }).map(PathBuf::from);
    #[cfg(unix)]
    let preferred = preferred.or_else(account_shell);
    let mut shells = Vec::new();
    if let Some(path) = preferred
        && let Some(shell) = SHELLS.iter().find(|shell| {
            path.file_name()
                .is_some_and(|name| name.eq_ignore_ascii_case(shell.name()))
        })
        && trusted_shell(&path, root)
    {
        shells.push((*shell, path));
    }
    for shell in SHELLS {
        if !shells.iter().any(|(available, _)| *available == shell)
            && let Some(path) = candidates(shell).find(|path| trusted_shell(path, root))
        {
            shells.push((shell, path));
        }
    }
    shells
}

pub fn available(root: &Path) -> Vec<Shell> {
    catalog(root).into_iter().map(|(shell, _)| shell).collect()
}

pub fn command(root: &Path, selection: Option<Shell>) -> Option<(Shell, CommandBuilder)> {
    let (shell, path) = catalog(root)
        .into_iter()
        .find(|(shell, _)| selection.is_none_or(|selection| selection == *shell))?;
    let mut command = CommandBuilder::new(path);
    command.args(shell.args());
    command.cwd(root);

    #[cfg(unix)]
    {
        command.env("TERM", "xterm-256color");
        command.env("COLORTERM", "truecolor");
        for name in [
            "ENV",
            "BASH_ENV",
            "PROMPT_COMMAND",
            "PS0",
            "PS1",
            "PS2",
            "PS4",
            "ZDOTDIR",
        ] {
            command.env_remove(name);
        }
        if !["LC_ALL", "LC_CTYPE", "LANG"]
            .into_iter()
            .find_map(|key| env::var(key).ok().filter(|value| !value.is_empty()))
            .is_some_and(|locale| {
                locale
                    .to_ascii_lowercase()
                    .replace('-', "")
                    .contains("utf8")
            })
        {
            command.env_remove("LC_ALL");
            command.env(
                "LC_CTYPE",
                if cfg!(target_os = "macos") {
                    "en_US.UTF-8"
                } else {
                    "C.UTF-8"
                },
            );
        }
    }
    Some((shell, command))
}
