use crate::{
    error::{Error, Result},
    files::{self, Kind, Project},
    scope::Scope,
    settings::{Locale, Patch, SettingsStore},
    text,
    watcher::WorkspaceWatcher,
};
use std::{
    fs,
    path::PathBuf,
    sync::{Arc, Mutex, mpsc},
    time::{Duration, Instant},
};

fn fixture() -> Result<(tempfile::TempDir, PathBuf, PathBuf)> {
    let temp = tempfile::tempdir()?;
    let base = dunce::canonicalize(temp.path())?;
    let project = base.join("project");
    let outside = base.join("project-other");
    fs::create_dir(&project)?;
    fs::create_dir(&outside)?;
    Ok((temp, project, outside))
}

#[test]
fn rejects_traversal_sibling_paths_bad_names_and_other_window_grants() -> Result<()> {
    let (_temp, project, outside) = fixture()?;
    let secret = outside.join("private.txt");
    fs::write(&secret, "private")?;
    let mut scope = Scope::with_root(Some(project.clone()));
    assert_eq!(files::read(&scope, &secret).unwrap_err(), Error::Outside);
    assert_eq!(
        files::read(&scope, &project.join("../project-other/private.txt")).unwrap_err(),
        Error::Invalid
    );
    for name in [
        "../escape",
        "CON.txt",
        "a/b",
        "a\\b",
        "x:stream",
        "..",
        "a.",
    ] {
        assert_eq!(
            files::create(&scope, &project, name.into(), Kind::File).unwrap_err(),
            Error::Invalid
        );
    }
    files::open(&mut scope, &secret)?;
    assert!(files::read(&scope, &secret).is_ok());
    assert_eq!(files::list(&scope, &outside).unwrap_err(), Error::Outside);
    assert_eq!(
        files::read(&Scope::default(), &secret).unwrap_err(),
        Error::Outside
    );
    Ok(())
}

#[cfg(unix)]
#[test]
fn rejects_symlinks_hardlinks_and_special_files() -> Result<()> {
    let (_temp, project, outside) = fixture()?;
    let secret = outside.join("note.txt");
    fs::write(&secret, "outside")?;
    let alias = project.join("alias");
    std::os::unix::fs::symlink(&outside, &alias)?;
    let scope = Scope::with_root(Some(project.clone()));
    assert_eq!(files::list(&scope, &alias).unwrap_err(), Error::Link);
    assert_eq!(
        files::read(&scope, &alias.join("note.txt")).unwrap_err(),
        Error::Link
    );
    let hard = project.join("hard.txt");
    fs::hard_link(&secret, &hard)?;
    assert_eq!(files::read(&scope, &hard).unwrap_err(), Error::Unsupported);
    Ok(())
}

#[test]
fn creates_edits_and_renames_and_keeps_byte_format() -> Result<()> {
    let (_temp, project, _) = fixture()?;
    let mut scope = Scope::with_root(Some(project.clone()));
    let folder = files::create(&scope, &project, "src".into(), Kind::Directory)?;
    let entry = files::create(&scope, &folder.path, "app.ts".into(), Kind::File)?;
    assert_eq!(
        files::create(&scope, &folder.path, "app.ts".into(), Kind::File).unwrap_err(),
        Error::Exists
    );
    let initial = files::read(&scope, &entry.path)?;
    let raw = "\u{feff}const message = \"日本語\"\r\n".as_bytes();
    let saved = files::save(&scope, &entry.path, &text::decode(raw)?, &initial.revision)?;
    let moved = files::rename(&mut scope, &entry.path, "index.ts".into())?;
    assert_eq!(fs::read(&moved.path)?, raw);
    assert_eq!(files::list(&scope, &folder.path)?[0].name, "index.ts");
    assert_eq!(files::read(&scope, &moved.path)?.revision, saved.revision);
    Ok(())
}

#[test]
fn preserves_external_edits_and_refuses_binary_replacement() -> Result<()> {
    let (_temp, project, _) = fixture()?;
    let scope = Scope::with_root(Some(project.clone()));
    let entry = files::create(&scope, &project, "app.ts".into(), Kind::File)?;
    let initial = files::read(&scope, &entry.path)?;
    fs::write(&entry.path, b"external")?;
    let data = text::decode(b"editor")?;
    assert_eq!(
        files::save(&scope, &entry.path, &data, &initial.revision).unwrap_err(),
        Error::Conflict
    );
    assert_eq!(fs::read(&entry.path)?, b"external");
    fs::write(&entry.path, b"\xff\xfe\0")?;
    assert_eq!(
        files::read(&scope, &entry.path).unwrap_err(),
        Error::Unsupported
    );
    assert_eq!(
        files::target_info(&entry.path).unwrap_err(),
        Error::Unsupported
    );
    Ok(())
}

#[test]
fn selected_save_as_does_not_clobber_a_late_file() -> Result<()> {
    let (_temp, project, outside) = fixture()?;
    let mut scope = Scope::with_root(Some(project));
    let copy = outside.join("copy.ts");
    let (_, revision) = files::target_info(&copy)?;
    assert!(revision.is_none());
    fs::write(&copy, "already exists")?;
    let data = text::decode(b"copy")?;
    assert_eq!(
        files::save_picked(&mut scope, &copy, &data, None).unwrap_err(),
        Error::Conflict
    );
    assert_eq!(fs::read(&copy)?, b"already exists");
    fs::remove_file(&copy)?;
    files::save_picked(&mut scope, &copy, &data, None)?;
    assert!(files::read(&scope, &copy).is_ok());
    assert_eq!(
        files::read(&Scope::default(), &copy).unwrap_err(),
        Error::Outside
    );
    Ok(())
}

#[test]
fn recovers_bad_settings_and_serializes_updates() -> Result<()> {
    let (_temp, project, outside) = fixture()?;
    let path = outside.join("settings.json");
    fs::write(&path, r#"{"preferences":{"tabSize":-1}}"#)?;
    let store = Arc::new(Mutex::new(SettingsStore::load(
        path.clone(),
        Locale::Ja,
        &[],
    )?));
    assert_eq!(store.lock().unwrap().current.preferences.locale, Locale::Ja);
    assert!(fs::read_dir(&outside)?.flatten().any(|entry| {
        entry
            .file_name()
            .to_string_lossy()
            .starts_with("settings.json.corrupt-")
    }));
    let invalid: Patch = serde_json::from_str(r#"{"lineHeight":12}"#).unwrap();
    assert_eq!(
        store.lock().unwrap().update(invalid).unwrap_err(),
        Error::Invalid
    );
    assert!(serde_json::from_str::<Patch>(r#"{"wrap":null}"#).is_err());
    std::thread::scope(|thread| {
        for json in [r#"{"wrap":true}"#, r#"{"tabSize":4}"#] {
            let store = Arc::clone(&store);
            thread.spawn(move || {
                store
                    .lock()
                    .unwrap()
                    .update(serde_json::from_str(json).unwrap())
                    .unwrap();
            });
        }
    });
    store
        .lock()
        .unwrap()
        .remember(Project::from_path(project.clone())?)?;
    let reopened = SettingsStore::load(path, Locale::En, &[])?.current;
    assert_eq!(reopened.preferences.locale, Locale::Ja);
    assert_eq!(reopened.preferences.tab_size, 4);
    assert!(reopened.preferences.wrap);
    assert_eq!(reopened.recent[0].path, project);
    Ok(())
}

#[test]
fn imports_legacy_settings_without_changing_the_source() -> Result<()> {
    let (_temp, project, outside) = fixture()?;
    let old = project.join("settings.json");
    let data = r#"{"preferences":{"theme":"light","fontSize":18}}"#;
    fs::write(&old, data)?;
    let new = outside.join("settings.json");
    let settings =
        SettingsStore::load(new.clone(), Locale::Ja, std::slice::from_ref(&old))?.current;
    assert_eq!(settings.preferences.font_size, 18);
    assert_eq!(settings.preferences.line_height, 1.6);
    assert_eq!(fs::read_to_string(old)?, data);
    assert!(new.is_file());
    Ok(())
}

#[test]
fn watches_open_files_across_atomic_replacement_without_reporting_neighbors() -> Result<()> {
    let (_temp, project, outside) = fixture()?;
    let file = outside.join("sample.txt");
    let neighbor = outside.join("private.txt");
    fs::write(&file, "initial")?;
    let mut scope = Scope::with_root(Some(project));
    files::open(&mut scope, &file)?;
    let (send, receive) = mpsc::channel();
    let mut watcher = WorkspaceWatcher::new(
        move |paths| {
            let _ = send.send(paths);
        },
        || {},
    )?;
    assert_eq!(
        watcher.update(&Scope::default(), vec![], vec![file.clone()]),
        Err(Error::Outside)
    );
    watcher.update(&scope, vec![], vec![file.clone()])?;
    assert_eq!(
        receive.recv_timeout(Duration::from_secs(3)).unwrap(),
        vec![file.clone()]
    );
    fs::write(&neighbor, "outside scope")?;
    files::write_atomic(&file, b"external edit", None, false, || Ok(()))?;
    let deadline = Instant::now() + Duration::from_secs(8);
    loop {
        let batch = receive
            .recv_timeout(deadline.saturating_duration_since(Instant::now()))
            .unwrap();
        assert!(!batch.contains(&neighbor));
        if batch.contains(&file) {
            break;
        }
    }
    drop(watcher);
    assert!(receive.recv_timeout(Duration::from_secs(3)).is_err());
    Ok(())
}

#[test]
fn every_native_ipc_handler_has_editor_permission() {
    use std::collections::BTreeSet;
    let source = include_str!("desktop/mod.rs");
    let handler = source
        .split("tauri::generate_handler![")
        .nth(1)
        .unwrap()
        .split(']')
        .next()
        .unwrap();
    let commands: BTreeSet<_> = handler
        .split(',')
        .map(str::trim)
        .filter(|name| !name.is_empty())
        .map(|name| name.strip_prefix("commands::").expect("unexpected handler"))
        .collect();
    let manifest = include_str!("../build.rs");
    let entries = manifest
        .split(".commands(&[")
        .nth(1)
        .unwrap()
        .split(']')
        .next()
        .unwrap();
    let registered: BTreeSet<_> = entries
        .split(',')
        .map(str::trim)
        .filter(|name| !name.is_empty())
        .map(|name| name.trim_matches('"'))
        .collect();
    assert_eq!(
        commands, registered,
        "AppManifest must register every IPC handler"
    );
    let capability: serde_json::Value =
        serde_json::from_str(include_str!("../capabilities/editor.json")).unwrap();
    assert_eq!(capability["webviews"], serde_json::json!(["editor-*"]));
    assert!(capability.get("windows").is_none());
    assert!(capability.get("remote").is_none());
    let permissions: BTreeSet<_> = capability["permissions"]
        .as_array()
        .unwrap()
        .iter()
        .map(|entry| entry.as_str().unwrap().to_owned())
        .collect();
    let expected: BTreeSet<_> = commands
        .iter()
        .map(|name| format!("allow-{}", name.replace('_', "-")))
        .collect();
    assert_eq!(
        permissions, expected,
        "editor capability must allow exactly the registered IPC handlers"
    );
}
