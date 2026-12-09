#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use tauri::Manager;
use tauri_plugin_global_shortcut::{Code, GlobalShortcutExt, Modifiers, Shortcut, ShortcutState};

const INIT_SCRIPT: &str = r#"
  window.__ARCHIVES_DESKTOP__ = true;
"#;

#[tauri::command]
fn set_global_hotkeys_enabled(app: tauri::AppHandle, enabled: bool) -> Result<bool, String> {
    if enabled {
        register_numpad_shortcuts(&app)?;
    } else {
        let _ = app.global_shortcut().unregister_all();
    }
    Ok(enabled)
}

fn slot_from_code(code: Code) -> Option<u8> {
    match code {
        Code::Numpad1 => Some(1),
        Code::Numpad2 => Some(2),
        Code::Numpad3 => Some(3),
        Code::Numpad4 => Some(4),
        Code::Numpad5 => Some(5),
        Code::Numpad6 => Some(6),
        Code::Numpad7 => Some(7),
        Code::Numpad8 => Some(8),
        Code::Numpad9 => Some(9),
        _ => None,
    }
}

fn register_numpad_shortcuts(app: &tauri::AppHandle) -> Result<(), String> {
    let _ = app.global_shortcut().unregister_all();
    let codes = [
        Code::Numpad0,
        Code::Numpad1,
        Code::Numpad2,
        Code::Numpad3,
        Code::Numpad4,
        Code::Numpad5,
        Code::Numpad6,
        Code::Numpad7,
        Code::Numpad8,
        Code::Numpad9,
    ];

    for code in codes {
        let ctrl_only = Shortcut::new(Some(Modifiers::CONTROL), code);
        let _ = app.global_shortcut().register(ctrl_only);
        if code != Code::Numpad0 {
            let ctrl_shift = Shortcut::new(Some(Modifiers::CONTROL | Modifiers::SHIFT), code);
            let _ = app.global_shortcut().register(ctrl_shift);
        }
    }
    Ok(())
}

fn main() {
    tauri::Builder::default()
        .plugin(
            tauri_plugin_global_shortcut::Builder::new()
                .with_handler(|app, shortcut, event| {
                    if event.state != ShortcutState::Pressed {
                        return;
                    }
                    if let Some(win) = app.get_webview_window("main") {
                        if shortcut.key == Code::Numpad0 {
                            let _ = win.eval(
                                "window.__archivesGlobalStop && window.__archivesGlobalStop();",
                            );
                        } else if let Some(slot) = slot_from_code(shortcut.key) {
                            let rev = shortcut.mods.contains(Modifiers::SHIFT);
                            let js = format!(
                                "window.__archivesGlobalNumpad && window.__archivesGlobalNumpad('{}', {});",
                                slot, rev
                            );
                            let _ = win.eval(&js);
                        }
                    }
                })
                .build(),
        )
        .invoke_handler(tauri::generate_handler![set_global_hotkeys_enabled])
        .setup(|app| {
            if let Some(win) = app.get_webview_window("main") {
                let _ = win.eval(INIT_SCRIPT);
            }
            let handle = app.handle().clone();
            let _ = register_numpad_shortcuts(&handle);
            Ok(())
        })
        .on_page_load(|webview, _payload| {
            let _ = webview.eval(INIT_SCRIPT);
        })
        .run(tauri::generate_context!())
        .expect("error while running The Archives desktop application");
}
