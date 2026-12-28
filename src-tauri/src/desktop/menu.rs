use super::windows::{self, Notification, State, lock};
use crate::settings::Locale;
use tauri::{
    AppHandle, Manager,
    menu::{MenuBuilder, MenuEvent, SubmenuBuilder},
};

pub fn text(locale: Locale, en: &'static str, ja: &'static str) -> &'static str {
    if locale == Locale::Ja { ja } else { en }
}

const FILE: &[(&str, &str, &str)] = &[
    ("newWindow", "New Window", "新しいウィンドウ"),
    ("openFile", "Open File", "ファイルを開く"),
    ("openFolder", "Open Folder", "フォルダーを開く"),
    ("save", "Save", "保存"),
    ("saveAs", "Save As…", "名前を付けて保存…"),
    ("saveAll", "Save All", "すべて保存"),
    ("closeTab", "Close Tab", "タブを閉じる"),
];
const EDIT: &[(&str, &str, &str)] = &[
    ("undo", "Undo", "元に戻す"),
    ("redo", "Redo", "やり直す"),
    ("find", "Find", "検索"),
    ("replace", "Replace", "置換"),
];
const VIEW: &[(&str, &str, &str)] = &[
    (
        "toggleSidebar",
        "Toggle Explorer",
        "エクスプローラーを切り替え",
    ),
    ("preferences", "Settings", "設定"),
];

pub fn label(locale: Locale, id: &str) -> &'static str {
    FILE.iter()
        .chain(EDIT)
        .chain(VIEW)
        .find(|item| item.0 == id)
        .map(|(_, en, ja)| text(locale, en, ja))
        .unwrap_or("NoirCodeEditor")
}

pub fn install(app: &AppHandle, locale: Locale) -> tauri::Result<()> {
    let word = |en, ja| text(locale, en, ja);
    let mut file = SubmenuBuilder::new(app, word("File", "ファイル"));
    for (id, en, ja) in FILE {
        if matches!(*id, "openFile" | "save" | "closeTab") {
            file = file.separator();
        }
        file = file.text(*id, word(en, ja));
    }
    let file = file
        .text("closeWindow", word("Close Window", "ウィンドウを閉じる"))
        .build()?;
    let edit = SubmenuBuilder::new(app, word("Edit", "編集"))
        .text("undo", label(locale, "undo"))
        .text("redo", label(locale, "redo"))
        .separator();
    #[cfg(target_os = "linux")]
    let edit = edit
        .text("clipboardCut", word("Cut", "切り取り"))
        .text("clipboardCopy", word("Copy", "コピー"))
        .text("clipboardPaste", word("Paste", "貼り付け"))
        .text("clipboardSelectAll", word("Select All", "すべて選択"));
    #[cfg(not(target_os = "linux"))]
    let edit = edit
        .cut_with_text(word("Cut", "切り取り"))
        .copy_with_text(word("Copy", "コピー"))
        .paste_with_text(word("Paste", "貼り付け"))
        .select_all_with_text(word("Select All", "すべて選択"));
    let mut edit = edit.separator();
    for (id, en, ja) in &EDIT[2..] {
        edit = edit.text(*id, word(en, ja));
    }
    let edit = edit.build()?;
    let mut view = SubmenuBuilder::new(app, word("View", "表示"));
    for (id, en, ja) in VIEW {
        view = view.text(*id, word(en, ja));
    }
    let view = view
        .separator()
        .text("resetZoom", word("Actual Size", "実際のサイズ"))
        .text("zoomIn", word("Zoom In", "拡大"))
        .text("zoomOut", word("Zoom Out", "縮小"))
        .text(
            "fullscreen",
            word("Toggle Full Screen", "フルスクリーンを切り替え"),
        )
        .build()?;
    let mut menu = MenuBuilder::new(app);
    #[cfg(target_os = "macos")]
    let quit = tauri::menu::MenuItem::with_id(
        app,
        "quitNoir",
        word("Quit NoirCodeEditor", "NoirCodeEditor を終了"),
        true,
        Some("Cmd+Q"),
    )?;
    #[cfg(target_os = "macos")]
    let app_menu = SubmenuBuilder::new(app, "NoirCodeEditor")
        .about(None)
        .separator()
        .hide()
        .hide_others()
        .show_all()
        .separator()
        .item(&quit)
        .build()?;
    #[cfg(target_os = "macos")]
    {
        menu = menu.item(&app_menu);
    }
    menu = menu.items(&[&file, &edit, &view]);
    app.set_menu(menu.build()?)?;
    Ok(())
}

pub fn handle(app: &AppHandle, event: MenuEvent) {
    let id = event.id().as_ref();
    if id == "quitNoir" {
        windows::request_quit(app);
        return;
    }
    let Some(window) =
        windows::editors(app).find(|view| view.window().is_focused().unwrap_or(false))
    else {
        if id == "newWindow" {
            let _ = windows::create(app, None);
        }
        return;
    };
    match id {
        #[cfg(target_os = "linux")]
        "clipboardCut" | "clipboardCopy" | "clipboardPaste" | "clipboardSelectAll" => {
            use webkit2gtk::WebViewExt;
            let command = match id {
                "clipboardCut" => "Cut",
                "clipboardCopy" => "Copy",
                "clipboardPaste" => "Paste",
                _ => "SelectAll",
            };
            let _ = window.with_webview(move |webview| {
                webview.inner().execute_editing_command(command);
            });
        }
        "closeWindow" => {
            let _ = window.window().close();
        }
        "fullscreen" => {
            let host = window.window();
            if let Ok(fullscreen) = host.is_fullscreen() {
                let _ = host.set_fullscreen(!fullscreen);
            }
        }
        "zoomIn" | "zoomOut" | "resetZoom" => {
            if let Ok(session) = app.state::<State>().session(window.label())
                && let Ok(mut zoom) = lock(&session.zoom)
            {
                *zoom = match id {
                    "zoomIn" => (*zoom + 1).min(10),
                    "zoomOut" => (*zoom - 1).max(-5),
                    _ => 0,
                };
                let _ = window.set_zoom(1.0 + f64::from(*zoom) / 10.0);
            }
        }
        id if FILE.iter().chain(EDIT).chain(VIEW).any(|item| item.0 == id) => {
            let _ = windows::emit(app, window.label(), Notification::Command(id.to_owned()));
        }
        _ => {}
    }
}
