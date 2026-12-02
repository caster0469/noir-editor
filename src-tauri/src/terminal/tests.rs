use super::*;
use portable_pty::CommandBuilder;
use std::{
    env,
    fs::{self, File},
    process::Command,
    time::Instant,
};

const SIZE: Size = Size { cols: 80, rows: 24 };
const FIXTURE: &str = "NOIR_PTY_TEST_FIXTURE";

#[track_caller]
fn until(mut check: impl FnMut() -> bool) {
    let deadline = Instant::now() + Duration::from_secs(10);
    while !check() {
        assert!(Instant::now() < deadline, "PTY fixture timed out");
        thread::sleep(IDLE);
    }
}

#[test]
fn validates_sizes_and_bounds_output() {
    assert!(matches!(
        Size { cols: 1, rows: 24 }.pty(),
        Err(Error::Invalid)
    ));
    assert!(matches!(
        Size {
            cols: 80,
            rows: 301
        }
        .pty(),
        Err(Error::Invalid)
    ));
    let mut output = OutputBuffer::default();
    for _ in 0..OUTPUT_CAPACITY / IO_CHUNK {
        output.append(&[1; IO_CHUNK]);
    }
    assert!(!output.dropped);
    output.append(&[2; IO_CHUNK]);
    assert!(output.dropped);
    assert_eq!(output.bytes.len(), OUTPUT_CAPACITY);
    assert_eq!(output.bytes.back(), Some(&2));
}

#[test]
fn idle_output_read_waits_and_wakes_for_data_exit_or_close() {
    use std::{future::poll_fn, task::Poll};

    tauri::async_runtime::block_on(async {
        let shared = Shared::default();
        let mut read = std::pin::pin!(shared.wait_output());
        poll_fn(|cx| {
            assert!(read.as_mut().poll(cx).is_pending());
            Poll::Ready(())
        })
        .await;
        assert!(matches!(shared.wait_output().await, Err(Error::Conflict)));
        lock(&shared.output).append(b"output");
        shared.updates.send_replace(());
        let output = tokio::time::timeout(Duration::from_secs(1), read)
            .await
            .unwrap()
            .unwrap();
        assert_eq!(output.bytes, b"output");
        assert!(!output.ended);

        for close in [false, true] {
            let shared = Shared::default();
            let mut read = std::pin::pin!(shared.wait_output());
            poll_fn(|cx| {
                assert!(read.as_mut().poll(cx).is_pending());
                Poll::Ready(())
            })
            .await;
            if close {
                shared.stop.store(true, Ordering::Release);
            } else {
                shared.finished.store(true, Ordering::Release);
                lock(&shared.output).reader_done = true;
            }
            shared.updates.send_replace(());
            let result = tokio::time::timeout(Duration::from_secs(1), read)
                .await
                .unwrap();
            if close {
                assert!(matches!(result, Err(Error::Missing)));
            } else {
                assert!(result.unwrap().ended);
            }
        }
    });
}

#[test]
fn validates_ownership_and_rejects_writes_without_a_live_session() {
    let root = tempfile::tempdir().unwrap();
    let owner = Terminals::default();
    let other = Terminals::default();
    let started = owner
        .open(
            root.path(),
            Open {
                shell: None,
                size: SIZE,
            },
        )
        .unwrap();
    assert_eq!(Some(&started.shell), available(root.path()).first());
    assert!(matches!(other.reader(started.id), Err(Error::Missing)));
    assert!(matches!(other.close(started.id), Err(Error::Missing)));
    assert_eq!(
        other.resize(Resize {
            id: started.id,
            size: SIZE
        }),
        Err(Error::Missing)
    );
    let send = |terminals: &Terminals, bytes| {
        terminals.write(Input {
            id: started.id,
            bytes,
        })
    };
    assert_eq!(send(&other, vec![b'a']), Err(Error::Missing));
    assert_eq!(send(&owner, vec![b'a'; IO_CHUNK + 1]), Err(Error::Invalid));
    owner.close(started.id).unwrap();
    assert_eq!(send(&owner, vec![b'a']), Err(Error::Missing));
    owner.shutdown();
    assert!(matches!(
        owner.open(
            root.path(),
            Open {
                shell: None,
                size: SIZE
            }
        ),
        Err(Error::Access)
    ));
}

#[test]
fn real_shell_starts_in_project_and_receives_utf8_and_resize() {
    let directory = tempfile::Builder::new()
        .prefix("noir 日本語 ")
        .tempdir()
        .unwrap();
    let root = dunce::canonicalize(directory.path()).unwrap();
    let terminals = Terminals::default();
    #[cfg(unix)]
    let shell = Shell::Sh;
    #[cfg(windows)]
    let shell = Shell::WindowsPs;
    let id = terminals
        .open(
            &root,
            Open {
                shell: Some(shell),
                size: SIZE,
            },
        )
        .unwrap()
        .id;
    terminals
        .resize(Resize {
            id,
            size: Size { cols: 97, rows: 35 },
        })
        .unwrap();

    #[cfg(unix)]
    let query = "stty size\r";
    #[cfg(windows)]
    let query = "$s=$Host.UI.RawUI.WindowSize; Write-Output \"$($s.Height) $($s.Width)\"\r";

    let mut bytes = Vec::new();
    let mut last_query = None;
    until(|| {
        if last_query.is_none_or(|time: Instant| time.elapsed() > Duration::from_millis(250)) {
            terminals
                .write(Input {
                    id,
                    bytes: query.as_bytes().to_vec(),
                })
                .unwrap();
            last_query = Some(Instant::now());
        }
        let output = terminals.session(id).unwrap().read();
        bytes.extend(output.bytes);
        assert!(
            !output.ended,
            "Shell exited before resize: {:?}",
            String::from_utf8_lossy(&bytes)
        );
        String::from_utf8_lossy(&bytes).contains("35 97")
    });

    #[cfg(unix)]
    let command = "pwd; printf '\\033[31m%s\\033[0m\\n' '日本語'; exit\r";
    #[cfg(windows)]
    let command =
        "Write-Output (Get-Location).Path; Write-Host '日本語' -ForegroundColor Red; exit\r";
    terminals
        .write(Input {
            id,
            bytes: command.as_bytes().to_vec(),
        })
        .unwrap();
    until(|| {
        let output = terminals.session(id).unwrap().read();
        bytes.extend(output.bytes);
        output.ended
    });
    let text = String::from_utf8_lossy(&bytes);
    assert!(text.contains(&*root.to_string_lossy()), "{text:?}");
    #[cfg(unix)]
    assert!(text.contains("\x1b[31m日本語\x1b[0m"), "{text:?}");
    #[cfg(windows)]
    assert!(text.contains("日本語"), "{text:?}");
    assert_eq!(
        terminals.write(Input {
            id,
            bytes: vec![b'a']
        }),
        Err(Error::Missing)
    );
}

fn fixture_args() -> [&'static str; 3] {
    ["--exact", "terminal::tests::fixture_child", "--nocapture"]
}

#[test]
fn fixture_child() {
    let Ok(mode) = env::var(FIXTURE) else { return };
    match mode.as_str() {
        "descendant" => {
            let file = File::open("child.lock").unwrap();
            file.lock_shared().unwrap();
            fs::write("child.ready", "").unwrap();
            thread::sleep(Duration::from_secs(60));
        }
        "close" | "exit" => {
            // Wait for explicit PTY input before launching the job.
            let mut input = String::new();
            io::stdin().read_line(&mut input).unwrap();
            if !input.contains("start") {
                std::process::exit(2);
            }
            let mut command = Command::new(env::current_exe().unwrap());
            command.args(fixture_args()).env(FIXTURE, "descendant");
            #[cfg(unix)]
            {
                use std::os::unix::process::CommandExt;
                command.process_group(0);
            }
            let mut child = command.spawn().unwrap();
            until(|| Path::new("child.ready").exists());
            if mode == "exit" {
                std::process::exit(0);
            }
            let _ = child.wait();
        }
        _ => panic!("unknown terminal fixture"),
    }
}

#[test]
fn reclaims_descendants_on_exit_close_and_window_shutdown() {
    for mode in ["exit", "close", "shutdown"] {
        let directory = tempfile::tempdir().unwrap();
        let root = &dunce::canonicalize(directory.path()).unwrap();
        let file = File::create(root.join("child.lock")).unwrap();
        // Windows shared locks require a handle open for reading.
        let file = {
            drop(file);
            File::options()
                .read(true)
                .write(true)
                .open(root.join("child.lock"))
                .unwrap()
        };
        let mut command = CommandBuilder::new(env::current_exe().unwrap());
        command.args(fixture_args());
        command.env(FIXTURE, if mode == "exit" { "exit" } else { "close" });
        command.cwd(root);
        let terminals = Terminals::default();
        lock(&terminals.0)
            .terminals
            .insert(1, Terminal::start(SIZE.pty().unwrap(), command).unwrap());
        terminals
            .write(Input {
                id: 1,
                bytes: b"start\r".to_vec(),
            })
            .unwrap();
        until(|| root.join("child.ready").exists());
        match mode {
            "exit" => until(|| terminals.session(1).unwrap().read().ended),
            "close" => terminals.close(1).unwrap(),
            _ => terminals.shutdown(),
        }
        until(|| file.try_lock().is_ok());
    }
}
