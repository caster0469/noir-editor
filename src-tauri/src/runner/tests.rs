use super::*;
use crate::scope::picked;
use std::{
    env, fs,
    io::{Write, stdout},
};

const FIXTURE: &str = "NOIR_PROCESS_TEST_FIXTURE";
const MANIFEST: &str = r#"{"scripts":{"dev":"irrelevant","start":"irrelevant","build":"irrelevant","test":"irrelevant"}}"#;

fn workspace() -> (tempfile::TempDir, Scope) {
    let directory = tempfile::Builder::new()
        .prefix("noir project 日本語 ")
        .tempdir()
        .unwrap();
    let root = picked(directory.path(), false).unwrap();
    fs::write(root.join("package.json"), MANIFEST).unwrap();
    (directory, Scope::with_root(Some(root)))
}

fn fixture(root: &Path, mode: &str) -> Command {
    let mut command = Command::new(env::current_exe().unwrap());
    command
        .args(["--exact", "runner::tests::fixture_child", "--nocapture"])
        .env(FIXTURE, mode)
        .current_dir(root);
    command
}

#[test]
fn fixture_child() {
    let Ok(mode) = env::var(FIXTURE) else {
        return;
    };
    match mode.as_str() {
        "hold-lock" => {
            let file = File::open("child.lock").unwrap();
            file.lock_shared().unwrap();
            fs::write("child.ready", "").unwrap();
            thread::sleep(Duration::from_secs(60));
        }
        "tree" | "orphan" => {
            let mut child = fixture(Path::new("."), "hold-lock").spawn().unwrap();
            until(|| Path::new("child.ready").exists());
            if mode == "orphan" {
                std::process::exit(7);
            }
            let _ = child.wait();
        }
        "streams" => {
            println!("stdout marker");
            eprintln!("stderr marker");
            stdout().flush().unwrap();
            until(|| Path::new("finish").exists());
            std::process::exit(23);
        }
        "flood" => {
            let bytes = [b'x'; LOG_CHUNKS * CHUNK_BYTES * 2];
            stdout().write_all(&bytes).unwrap();
            stdout().flush().unwrap();
        }
        "dump-env" => {
            for (key, value) in env::vars_os() {
                println!("{}={}", key.to_string_lossy(), value.to_string_lossy());
            }
            stdout().flush().unwrap();
        }
        "check-env" => {
            let runner = Runner::default();
            let status = runner
                .launch_command(CommandKind::Run, fixture(Path::new("."), "dump-env"))
                .unwrap();
            let process = runner.process(status.id).unwrap();
            assert_eq!(completed(&process).state, State::Exited);
            let output = tauri::async_runtime::block_on(process.output(0)).unwrap();
            let stdout: Vec<_> = output
                .chunks
                .into_iter()
                .filter(|chunk| chunk.stream == Stream::Stdout)
                .flat_map(|chunk| chunk.bytes)
                .collect();
            let dumped = String::from_utf8_lossy(&stdout);
            for removed in [
                "npm_config_registry=",
                "NPM_LIFECYCLE_EVENT=",
                "npm_package_name=",
                "npm_execpath=",
                "NPM_COMMAND=",
                "npm_node_execpath=",
                "PNPM_SCRIPT_SRC_DIR=",
                "Init_Cwd=",
            ] {
                assert!(
                    !dumped.lines().any(|line| line.starts_with(removed)),
                    "unexpected leaked env var {removed} in:\n{dumped}"
                );
            }
            assert!(dumped.lines().any(|line| line == "NOIR_KEEP_ENV=kept"));
            assert!(dumped.lines().any(|line| {
                line.split_once('=')
                    .is_some_and(|(key, _)| key.eq_ignore_ascii_case("PATH"))
            }));
        }
        _ => panic!("unknown process fixture"),
    }
}

fn until(mut ready: impl FnMut() -> bool) {
    let deadline = Instant::now() + Duration::from_secs(8);
    while !ready() {
        assert!(
            Instant::now() < deadline,
            "fixture did not reach expected state"
        );
        thread::sleep(POLL_INTERVAL);
    }
}

fn completed(process: &Process) -> Status {
    until(|| process.snapshot().finished.is_some());
    process.status()
}

fn start(runner: &Runner, scope: &Scope, mode: &str) -> Status {
    let plan = Plan::detect(scope, CommandKind::Run).unwrap();
    runner
        .start(plan, None, |plan| Ok(fixture(plan.root(), mode)))
        .unwrap()
}

#[test]
fn ipc_accepts_only_typed_operations() {
    for operation in ["run", "build", "test"] {
        let valid = format!(r#"{{"operation":"{operation}"}}"#);
        assert!(serde_json::from_str::<Request>(&valid).is_ok());
    }
    for script in ["tauri", "dev", "start"] {
        let valid = format!(r#"{{"operation":"run","script":"{script}"}}"#);
        assert!(serde_json::from_str::<Request>(&valid).is_ok());
    }
    for invalid in [
        r#"{"operation":"run","script":"deploy"}"#,
        r#"{"operation":"build","script":"start"}"#,
        r#"{"operation":"shell","command":"whoami"}"#,
        r#"{"operation":"run","args":["--help"]}"#,
        r#"{"operation":"build","path":"/other"}"#,
        r#"{"operation":"test","program":"cmd.exe"}"#,
        r#"{"operation":"restart","id":1,"window":"editor-2"}"#,
        r#"{"operation":"stop","pid":1}"#,
        r#"{"operation":"output","id":1,"cursor":-1}"#,
    ] {
        assert!(
            serde_json::from_str::<Request>(invalid).is_err(),
            "{invalid}"
        );
    }
}

#[test]
fn selects_only_detected_scripts_and_requires_current_approval() {
    let (_directory, scope) = workspace();
    for (action, expected) in [
        (CommandKind::Run, "dev"),
        (CommandKind::Build, "build"),
        (CommandKind::Test, "test"),
    ] {
        let plan = Plan::detect(&scope, action).unwrap();
        assert_eq!(plan.script(), expected);
        assert_eq!(plan.program(), PackageManager::Npm);
    }
    let selected = Plan::detect_script(&scope, CommandKind::Run, Some("start")).unwrap();
    assert_eq!(selected.script(), "start");
    assert!(matches!(
        Plan::detect_script(&scope, CommandKind::Run, Some("deploy")),
        Err(Error::Unsupported)
    ));
    let runner = Runner::default();
    let detect = |action| Plan::detect(&scope, action);
    assert!(matches!(
        runner.launch(CommandKind::Run, None, detect, |_| false),
        Err(Error::Access)
    ));
    assert!(matches!(
        runner.launch(CommandKind::Run, None, detect, |plan| {
            fs::write(
                plan.root().join("package.json"),
                MANIFEST.replace("irrelevant", "different"),
            )
            .unwrap();
            true
        }),
        Err(Error::Conflict)
    ));
    assert!(runner.0.lock().unwrap().entries.is_empty());
    let root = scope.root.as_ref().unwrap();
    fs::write(
        root.join("package.json"),
        r#"{"scripts":{"start":"x","deploy":"x"}}"#,
    )
    .unwrap();
    assert_eq!(detect(CommandKind::Run).unwrap().script(), "start");
    assert!(matches!(
        detect(CommandKind::Build),
        Err(Error::Unsupported)
    ));
}

#[test]
fn tauri_run_disallows_port_and_web_preview_url_opening() {
    let (_directory, scope) = workspace();
    let root = scope.root.as_ref().unwrap();
    fs::create_dir(root.join("src-tauri")).unwrap();
    fs::write(root.join("src-tauri/tauri.conf.json"), "{}").unwrap();
    fs::write(
        root.join("package.json"),
        r#"{"packageManager":"pnpm@9.0.0","devDependencies":{"@tauri-apps/cli":"*"},"scripts":{"dev":"vite"}}"#,
    )
    .unwrap();

    let tauri_plan = Plan::detect(&scope, CommandKind::Run).unwrap();
    assert_eq!(tauri_plan.script(), "tauri");
    assert_eq!(tauri_plan.args_display(), "tauri dev");
    assert!(matches!(
        Plan::detect_run(&scope, CommandKind::Run, Some("tauri"), Some(5173)),
        Err(Error::Invalid)
    ));

    let runner = Runner::default();
    let status = runner
        .start(tauri_plan, None, |plan| Ok(fixture(plan.root(), "streams")))
        .unwrap();
    let process = runner.process(status.id).unwrap();
    assert!(!process.can_open_url());
    fs::write(process.root.join("finish"), "").unwrap();
    assert_eq!(completed(&process).state, State::Exited);
}

#[cfg(unix)]
#[test]
fn rejects_a_linked_manifest_or_replaced_workspace() {
    use std::os::unix::fs::symlink;
    let (_directory, scope) = workspace();
    let (_other_directory, other) = workspace();
    let root = scope.root.as_ref().unwrap();
    let other = other.root.unwrap();
    fs::remove_file(root.join("package.json")).unwrap();
    symlink(other.join("package.json"), root.join("package.json")).unwrap();
    assert!(matches!(
        Plan::detect(&scope, CommandKind::Run),
        Err(Error::Unsupported)
    ));
    fs::rename(root, root.with_extension("moved")).unwrap();
    symlink(other, root).unwrap();
    let result = Plan::detect(&scope, CommandKind::Run);
    fs::remove_file(root).unwrap();
    fs::rename(root.with_extension("moved"), root).unwrap();
    assert!(matches!(result, Err(Error::Link)));
}

#[test]
fn streams_both_pipes_before_exit_and_keeps_status() {
    let (_directory, scope) = workspace();
    let runner = Runner::default();
    let status = start(&runner, &scope, "streams");
    assert!(status.pid > 0);
    let process = runner.process(status.id).unwrap();
    let mut cursor = 0;
    let mut stdout = Vec::new();
    let mut stderr = Vec::new();
    tauri::async_runtime::block_on(async {
        tokio::time::timeout(Duration::from_secs(8), async {
            while !stdout.ends_with(b"stdout marker\n") || !stderr.ends_with(b"stderr marker\n") {
                let output = process.output(cursor).await.unwrap();
                assert_eq!(output.status.state, State::Running);
                cursor = output.next_cursor;
                for chunk in output.chunks {
                    match chunk.stream {
                        Stream::Stdout => stdout.extend(chunk.bytes),
                        Stream::Stderr => stderr.extend(chunk.bytes),
                    }
                }
            }
        })
        .await
        .unwrap();
    });
    fs::write(process.root.join("finish"), "").unwrap();
    let status = completed(&process);
    assert_eq!(status.state, State::Exited);
    assert_eq!(status.exit_code, Some(23));
    assert_eq!(status.elapsed_ms, process.status().elapsed_ms);
}

#[test]
fn caps_retained_output_and_reports_skipped_chunks() {
    let (_directory, scope) = workspace();
    let runner = Runner::default();
    let process = runner.process(start(&runner, &scope, "flood").id).unwrap();
    assert_eq!(completed(&process).state, State::Exited);
    assert_eq!(process.snapshot().log.len(), LOG_CHUNKS);
    let output = tauri::async_runtime::block_on(process.output(0)).unwrap();
    assert!(output.truncated);
    assert!(output.has_more);
    assert_eq!(output.chunks.len(), 8);
    assert!(
        output
            .chunks
            .iter()
            .all(|chunk| chunk.bytes.len() <= CHUNK_BYTES)
    );
    assert!(matches!(
        tauri::async_runtime::block_on(process.output(u64::MAX)),
        Err(Error::Invalid)
    ));
}

fn child_lock(root: &Path) -> File {
    File::options()
        .create_new(true)
        .read(true)
        .write(true)
        .open(root.join("child.lock"))
        .unwrap()
}

#[test]
fn stops_descendants_on_restart_shutdown_and_natural_exit() {
    let (_directory, scope) = workspace();
    let root = scope.root.as_ref().unwrap();
    let lock = child_lock(root);
    let runner = Runner::default();
    let plan = Plan::detect(&scope, CommandKind::Run).unwrap();
    let first = start(&runner, &scope, "tree");
    let initial = runner.process(first.id).unwrap();
    until(|| root.join("child.ready").exists());
    assert!(lock.try_lock().is_err());

    fs::remove_file(root.join("child.ready")).unwrap();
    let second = runner
        .start(plan, Some(first.id), |plan| {
            Ok(fixture(plan.root(), "orphan"))
        })
        .unwrap();
    assert_ne!(first.id, second.id);
    assert_eq!(initial.status().state, State::Stopped);
    assert!(matches!(runner.process(first.id), Err(Error::Missing)));
    let process = runner.process(second.id).unwrap();
    assert_eq!(completed(&process).state, State::Exited);
    assert_eq!(process.status().exit_code, Some(7));
    until(|| lock.try_lock().is_ok());
    lock.unlock().unwrap();

    fs::remove_file(root.join("child.ready")).unwrap();
    let third = runner.process(start(&runner, &scope, "tree").id).unwrap();
    until(|| root.join("child.ready").exists());
    assert!(lock.try_lock().is_err());
    runner.shutdown();
    assert_eq!(third.status().state, State::Stopped);
    assert!(matches!(runner.process(third.id), Err(Error::Access)));
    until(|| lock.try_lock().is_ok());
}

#[test]
fn isolates_windows_and_stops_only_the_requested_process() {
    let (_directory, scope) = workspace();
    let first_window = Runner::default();
    let second_window = Runner::default();
    let first = first_window
        .process(start(&first_window, &scope, "streams").id)
        .unwrap();
    let second = first_window
        .process(start(&first_window, &scope, "streams").id)
        .unwrap();
    let other = second_window
        .process(start(&second_window, &scope, "streams").id)
        .unwrap();
    assert!(matches!(
        second_window.process(first.id),
        Err(Error::Missing)
    ));
    assert!(matches!(
        first_window.process(other.id),
        Err(Error::Missing)
    ));
    assert_eq!(first.stop().unwrap().state, State::Stopped);
    assert_eq!(second.status().state, State::Running);
    first_window.shutdown();
    assert_eq!(other.status().state, State::Running);
}

#[test]
fn closing_during_approval_prevents_launch() {
    let (_directory, scope) = workspace();
    let runner = Runner::default();
    let result = runner.launch(
        CommandKind::Run,
        None,
        |action| Plan::detect(&scope, action),
        |_| {
            runner.shutdown();
            true
        },
    );
    assert!(matches!(result, Err(Error::Access)));
    assert!(runner.0.lock().unwrap().entries.is_empty());
}

#[cfg(windows)]
#[test]
fn launches_a_batch_wrapper_from_a_path_with_spaces() {
    let (_directory, scope) = workspace();
    let plan = Plan::detect(&scope, CommandKind::Run).unwrap();
    let wrapper = plan.root().join("package manager.cmd");
    fs::write(&wrapper, "@echo off\r\necho %1 %2\r\nexit /b 17\r\n").unwrap();
    let runner = Runner::default();
    let status = runner
        .start(plan, None, |plan| {
            let mut command = Command::new(wrapper);
            command.current_dir(plan.root()).args(&plan.command.args);
            Ok(command)
        })
        .unwrap();
    let process = runner.process(status.id).unwrap();
    assert_eq!(completed(&process).state, State::Exited);
    assert_eq!(process.status().exit_code, Some(17));
    let output = tauri::async_runtime::block_on(process.output(0)).unwrap();
    let stdout: Vec<_> = output
        .chunks
        .into_iter()
        .filter(|chunk| chunk.stream == Stream::Stdout)
        .flat_map(|chunk| chunk.bytes)
        .collect();
    assert_eq!(stdout, b"run dev\r\n");
}

#[test]
fn local_urls_are_restricted_to_http_loopback_without_credentials() {
    for url in [
        "http://localhost:3000/",
        "https://127.0.0.2:4321/path",
        "http://[::1]:8787/",
    ] {
        assert!(local_url(url).is_ok(), "{url}");
    }
    for url in [
        "file:///tmp/a",
        "https://example.com",
        "http://localhost.example.com",
        "http://localhost@evil.test/",
        "http://user@localhost/",
        "http://0.0.0.0:3000",
        "http://[::2]/",
        "http://localhost/\n--help",
    ] {
        assert!(local_url(url).is_err(), "{url}");
    }
}

#[test]
fn matches_npm_and_pnpm_env_keys_case_insensitively() {
    for key in [
        "npm_config_registry",
        "NPM_CONFIG_USER_AGENT",
        "npm_lifecycle_event",
        "Npm_Lifecycle_Script",
        "npm_package_name",
        "NPM_PACKAGE_VERSION",
        "npm_execpath",
        "NPM_EXECPATH",
        "npm_command",
        "Npm_Command",
        "npm_node_execpath",
        "NPM_NODE_EXECPATH",
        "pnpm_script_src_dir",
        "PNPM_SCRIPT_SRC_DIR",
        "init_cwd",
        "Init_Cwd",
    ] {
        assert!(is_npm_env_key(std::ffi::OsStr::new(key)), "{key}");
    }
    for key in [
        "PATH",
        "HOME",
        "NOIR_PROCESS_TEST_FIXTURE",
        "npm_other",
        "pnpm_home",
        "init_cwd_extra",
        "prefix_init_cwd",
    ] {
        assert!(!is_npm_env_key(std::ffi::OsStr::new(key)), "{key}");
    }
}

#[test]
fn cleans_inherited_npm_and_pnpm_env_vars() {
    let (_directory, scope) = workspace();
    let root = scope.root.as_ref().unwrap();
    let output = fixture(root, "check-env")
        .env("npm_config_registry", "https://registry.example")
        .env("NPM_LIFECYCLE_EVENT", "dev")
        .env("npm_package_name", "noir-parent")
        .env("npm_execpath", "/tmp/npm")
        .env("NPM_COMMAND", "run")
        .env("npm_node_execpath", "/tmp/node")
        .env("PNPM_SCRIPT_SRC_DIR", "/tmp/noir")
        .env("Init_Cwd", "/tmp/noir")
        .env("NOIR_KEEP_ENV", "kept")
        .output()
        .unwrap();
    assert!(
        output.status.success(),
        "stdout:\n{}\nstderr:\n{}",
        String::from_utf8_lossy(&output.stdout),
        String::from_utf8_lossy(&output.stderr)
    );
}
