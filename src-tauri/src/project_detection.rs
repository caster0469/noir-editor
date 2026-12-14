use crate::{
    environment::Tool,
    error::{Error, Result},
    files::{self, Kind},
    scope::Scope,
};
use serde::Serialize;
use serde_json::Value;
use sha2::{Digest, Sha256};
use std::{collections::HashSet, path::Path};

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Framework {
    Static,
    React,
    Vite,
    Next,
    Vue,
    Svelte,
    Astro,
    Electron,
    Tauri,
    Node,
    Express,
    CloudflareWorkers,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum PackageManager {
    Npm,
    Pnpm,
    Yarn,
    Bun,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum CommandKind {
    Run,
    Build,
    Test,
    Install,
}

#[derive(Debug, PartialEq, Eq, Serialize)]
pub struct Command {
    kind: CommandKind,
    pub program: PackageManager,
    pub args: Vec<String>,
}

impl PackageManager {
    pub fn tool(self) -> Tool {
        match self {
            Self::Npm => Tool::Npm,
            Self::Pnpm => Tool::Pnpm,
            Self::Yarn => Tool::Yarn,
            Self::Bun => Tool::Bun,
        }
    }
}

fn supports_port_flag(frameworks: &[Framework]) -> bool {
    frameworks.iter().any(|framework| {
        matches!(
            framework,
            Framework::Vite
                | Framework::Next
                | Framework::Vue
                | Framework::Svelte
                | Framework::Astro
                | Framework::CloudflareWorkers
        )
    })
}

impl Detection {
    #[cfg(test)]
    pub fn into_command(
        self,
        kind: CommandKind,
        script: Option<&str>,
    ) -> Option<(Command, [u8; 32])> {
        self.into_command_with_port(kind, script, None)
    }

    pub fn into_command_with_port(
        self,
        kind: CommandKind,
        script: Option<&str>,
        port: Option<u16>,
    ) -> Option<(Command, [u8; 32])> {
        if kind == CommandKind::Install {
            let program = self.package_manager?;
            let command = Command {
                kind: CommandKind::Install,
                program,
                args: vec!["install".into()],
            };
            return Some((command, self.manifest_digest?));
        }
        let supports_port = supports_port_flag(&self.frameworks);
        let mut command = self
            .commands
            .into_iter()
            .find(|cmd| cmd.kind == kind && script.is_none_or(|script| cmd.args[1] == script))?;
        if kind == CommandKind::Run
            && supports_port
            && let Some(port) = port
        {
            if command.program == PackageManager::Npm {
                command.args.push("--".into());
            }
            command.args.push("--port".into());
            command.args.push(port.to_string());
        }
        Some((command, self.manifest_digest?))
    }
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Detection {
    frameworks: Vec<Framework>,
    package_manager: Option<PackageManager>,
    commands: Vec<Command>,
    required_tools: Vec<Tool>,
    dependencies_installed: bool,
    #[serde(skip)]
    manifest_digest: Option<[u8; 32]>,
}

fn manager(name: &str) -> Option<PackageManager> {
    match name {
        "npm" => Some(PackageManager::Npm),
        "pnpm" => Some(PackageManager::Pnpm),
        "yarn" => Some(PackageManager::Yarn),
        "bun" => Some(PackageManager::Bun),
        _ => None,
    }
}

pub fn detect(scope: &Scope, root: &Path) -> Result<Detection> {
    let entries = files::list(scope, root)?;
    let names: HashSet<&str> = entries
        .iter()
        .filter(|entry| entry.kind == Kind::File)
        .map(|entry| entry.name.as_str())
        .collect();
    let mut manifest_digest = None;
    let package = if names.contains("package.json") {
        match files::workspace_bytes(scope, &root.join("package.json")) {
            Ok(bytes) => {
                manifest_digest = Some(Sha256::digest(&bytes).into());
                serde_json::from_slice::<Value>(&bytes)
                    .ok()
                    .filter(Value::is_object)
            }
            Err(
                Error::Invalid
                | Error::Unsupported
                | Error::TooLarge
                | Error::Link
                | Error::Missing,
            ) => None,
            Err(error) => return Err(error),
        }
    } else {
        None
    };
    let has_dep = |name: &str| {
        [
            "dependencies",
            "devDependencies",
            "peerDependencies",
            "optionalDependencies",
        ]
        .iter()
        .any(|section| {
            package
                .as_ref()
                .and_then(|p| p.get(section))
                .and_then(Value::as_object)
                .is_some_and(|deps| deps.contains_key(name))
        })
    };
    let has_config = |prefix: &str| {
        names.iter().any(|name| {
            name.strip_prefix(prefix).is_some_and(|suffix| {
                matches!(suffix, ".js" | ".cjs" | ".mjs" | ".ts" | ".mts" | ".cts")
            })
        })
    };
    let mut frameworks = Vec::new();
    if names.contains("index.html") {
        frameworks.push(Framework::Static);
    }
    for (found, framework) in [
        (has_dep("react"), Framework::React),
        (
            has_dep("vite") || has_config("vite.config"),
            Framework::Vite,
        ),
        (
            has_dep("next") || has_config("next.config"),
            Framework::Next,
        ),
        (has_dep("vue") || has_config("vue.config"), Framework::Vue),
        (
            has_dep("svelte") || has_config("svelte.config"),
            Framework::Svelte,
        ),
        (
            has_dep("astro") || has_config("astro.config"),
            Framework::Astro,
        ),
        (
            has_dep("electron") || has_config("electron.config"),
            Framework::Electron,
        ),
        (
            has_dep("@tauri-apps/api")
                || has_dep("@tauri-apps/cli")
                || entries
                    .iter()
                    .any(|e| e.name == "src-tauri" && e.kind == Kind::Directory),
            Framework::Tauri,
        ),
        (package.is_some(), Framework::Node),
        (has_dep("express"), Framework::Express),
        (
            has_dep("wrangler")
                || names.contains("wrangler.toml")
                || names.contains("wrangler.json")
                || names.contains("wrangler.jsonc"),
            Framework::CloudflareWorkers,
        ),
    ] {
        if found {
            frameworks.push(framework);
        }
    }
    let declared = package
        .as_ref()
        .and_then(|p| p.get("packageManager"))
        .and_then(Value::as_str)
        .and_then(|value| value.split_once('@'))
        .and_then(|(name, version)| {
            if version.is_empty() {
                None
            } else {
                manager(name)
            }
        });
    let package_manager = declared
        .or_else(|| {
            [
                ("pnpm-lock.yaml", PackageManager::Pnpm),
                ("yarn.lock", PackageManager::Yarn),
                ("bun.lock", PackageManager::Bun),
                ("bun.lockb", PackageManager::Bun),
                ("package-lock.json", PackageManager::Npm),
                ("npm-shrinkwrap.json", PackageManager::Npm),
            ]
            .into_iter()
            .find_map(|(file, manager)| names.contains(file).then_some(manager))
        })
        .or_else(|| package.as_ref().map(|_| PackageManager::Npm));
    let mut commands = Vec::new();
    if let (Some(program), Some(scripts)) = (
        package_manager,
        package
            .as_ref()
            .and_then(|p| p.get("scripts"))
            .and_then(Value::as_object),
    ) {
        for (kind, script) in [
            (CommandKind::Run, "dev"),
            (CommandKind::Run, "start"),
            (CommandKind::Build, "build"),
            (CommandKind::Test, "test"),
        ] {
            if scripts
                .get(script)
                .and_then(Value::as_str)
                .is_some_and(|s| !s.trim().is_empty())
            {
                commands.push(Command {
                    kind,
                    program,
                    args: vec!["run".into(), script.into()],
                });
            }
        }
    }
    let mut required_tools = Vec::new();
    if frameworks.contains(&Framework::Node) {
        required_tools.push(Tool::Node);
    }
    if let Some(manager) = package_manager {
        required_tools.push(manager.tool());
    }
    if frameworks.contains(&Framework::Tauri) {
        required_tools.extend([Tool::Rust, Tool::Cargo]);
    }
    let dependencies_installed = if names.contains("package.json") {
        entries
            .iter()
            .any(|e| e.name == "node_modules" && e.kind == Kind::Directory)
    } else {
        true
    };
    Ok(Detection {
        manifest_digest,
        required_tools,
        frameworks,
        package_manager,
        commands,
        dependencies_installed,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::scope::picked;
    use std::fs;

    #[test]
    fn detects_multiple_frameworks_and_commands_without_running_scripts() {
        let dir = tempfile::tempdir().unwrap();
        fs::write(dir.path().join("package.json"), r#"{"packageManager":"pnpm@9.0.0","dependencies":{"react":"*","express":"*"},"devDependencies":{"vite":"*","electron":"*","wrangler":"*"},"scripts":{"dev":"touch executed","build":"build","test":"test"}}"#).unwrap();
        let root = picked(dir.path(), false).unwrap();
        let scope = Scope::with_root(Some(root.clone()));
        let result = detect(&scope, &root).unwrap();
        assert_eq!(result.package_manager, Some(PackageManager::Pnpm));
        for framework in [
            Framework::React,
            Framework::Vite,
            Framework::Electron,
            Framework::Node,
            Framework::Express,
            Framework::CloudflareWorkers,
        ] {
            assert!(result.frameworks.contains(&framework));
        }
        assert_eq!(result.required_tools, [Tool::Node, Tool::Pnpm]);
        assert_eq!(result.commands.len(), 3);
        assert_eq!(result.commands[0].args, ["run", "dev"]);
        assert!(!dir.path().join("executed").exists());
    }

    #[test]
    fn handles_bad_json_configs_and_lockfiles() {
        let dir = tempfile::tempdir().unwrap();
        fs::write(dir.path().join("package.json"), "{").unwrap();
        for name in [
            "index.html",
            "next.config.mjs",
            "vue.config.js",
            "svelte.config.js",
            "astro.config.ts",
            "wrangler.toml",
            "bun.lock",
        ] {
            fs::write(dir.path().join(name), "").unwrap();
        }
        let root = picked(dir.path(), false).unwrap();
        let scope = Scope::with_root(Some(root.clone()));
        let result = detect(&scope, &root).unwrap();
        assert_eq!(result.package_manager, Some(PackageManager::Bun));
        assert_eq!(
            result.frameworks,
            [
                Framework::Static,
                Framework::Next,
                Framework::Vue,
                Framework::Svelte,
                Framework::Astro,
                Framework::CloudflareWorkers
            ]
        );
        assert!(result.commands.is_empty());
    }

    #[test]
    fn rejects_outside_workspace() {
        let dir = tempfile::tempdir().unwrap();
        let outside = tempfile::tempdir().unwrap();
        let root = picked(dir.path(), false).unwrap();
        let scope = Scope::with_root(Some(root.clone()));
        assert!(matches!(
            detect(&scope, &picked(outside.path(), false).unwrap()),
            Err(Error::Outside)
        ));
    }

    #[cfg(unix)]
    #[test]
    fn canonicalizes_a_selected_directory_under_a_linked_parent() {
        use std::os::unix::fs::symlink;
        let base = tempfile::tempdir().unwrap();
        let base = picked(base.path(), false).unwrap();
        let actual = base.join("actual");
        fs::create_dir(&actual).unwrap();
        fs::create_dir(actual.join("project")).unwrap();
        let alias = base.join("alias");
        symlink(&actual, &alias).unwrap();
        let selected = alias.join("project");
        let root = picked(&selected, false).unwrap();
        let scope = Scope::with_root(Some(root.clone()));
        assert!(matches!(
            scope.verify(&selected, true, false),
            Err(Error::Outside)
        ));
        assert!(detect(&scope, &root).unwrap().frameworks.is_empty());
        assert!(matches!(picked(&alias, false), Err(Error::Link)));
    }

    #[cfg(unix)]
    #[test]
    fn ignores_linked_package_files() {
        use std::os::unix::fs::symlink;
        let dir = tempfile::tempdir().unwrap();
        let outside = tempfile::NamedTempFile::new().unwrap();
        symlink(outside.path(), dir.path().join("package.json")).unwrap();
        let root = picked(dir.path(), false).unwrap();
        let scope = Scope::with_root(Some(root.clone()));
        assert!(detect(&scope, &root).unwrap().frameworks.is_empty());
    }
}
