mod commands;
mod menu;
mod preview;
pub(crate) mod windows;

use crate::settings::{Locale, SettingsStore};
use tauri::{Manager, RunEvent, WindowEvent};
use windows::State;

pub fn run() -> tauri::Result<()> {
    let _ = tracing_subscriber::fmt()
        .with_max_level(tracing::Level::WARN)
        .try_init();
    crate::environment::init_process_path();
    let app = tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, _, _| {
            if let Some(window) = windows::editors(app).next().map(|view| view.window()) {
                let _ = window.unminimize();
                let _ = window.set_focus();
            } else {
                let _ = windows::create(app, None);
            }
        }))
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_process::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .invoke_handler(tauri::generate_handler![
            commands::noir,
            commands::subscribe,
            commands::project_process,
            commands::check_port_in_use,
            commands::kill_port_process,
            commands::open_local_url,
            commands::live_preview,
            commands::detect_environment,
            commands::install_tool,
            commands::github_auth,
            commands::github_pr,
            commands::github_repos,
            commands::github_clone,
            commands::git,
            commands::lsp,
            commands::format_code,
            commands::prettier_status,
            commands::install_prettier,
            commands::is_auto_update_supported
        ])
        .setup(|app| {
            let path = app.path().app_config_dir()?.join("settings.json");
            let old = app.path().config_dir()?;
            let legacy = [
                old.join("Noir/settings.json"),
                old.join("noir-editor/settings.json"),
            ];
            let locale = if sys_locale::get_locale().is_some_and(|locale| locale.starts_with("ja"))
            {
                Locale::Ja
            } else {
                Locale::En
            };
            let settings = SettingsStore::load(path, locale, &legacy)?;
            let locale = settings.current.preferences.locale;
            app.manage(State::new(settings));
            app.manage(crate::environment::EnvironmentCache::default());
            app.manage(crate::github::GitHubState::default());
            menu::install(app.handle(), locale)?;
            windows::create(app.handle(), None)?;
            Ok(())
        })
        .on_menu_event(menu::handle)
        .on_window_event(|window, event| match event {
            WindowEvent::CloseRequested { api, .. } => windows::request_close(window, api),
            WindowEvent::Destroyed => windows::destroyed(window),
            _ => {}
        })
        .build(tauri::generate_context!())?;

    app.run(|app, event| match event {
        RunEvent::Exit => windows::shutdown(app),
        RunEvent::ExitRequested {
            api, code: None, ..
        } => {
            if windows::editors(app).next().is_some() {
                api.prevent_exit();
                windows::request_quit(app);
            } else if cfg!(target_os = "macos") && !windows::quitting(app) {
                api.prevent_exit();
            }
        }
        #[cfg(target_os = "macos")]
        RunEvent::Reopen {
            has_visible_windows: false,
            ..
        } => {
            let _ = windows::create(app, None);
        }
        _ => {}
    });
    Ok(())
}
