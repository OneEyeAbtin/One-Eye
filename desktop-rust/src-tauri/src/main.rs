#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod native_win;

use std::sync::Arc;
use tauri::{
    image::Image,
    menu::{Menu, MenuItem, PredefinedMenuItem},
    tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent},
    Manager, Url, WebviewWindow, WindowEvent,
};
use tauri_plugin_global_shortcut::{Code, GlobalShortcutExt, Modifiers, Shortcut, ShortcutState};

use native_win::{BackendSupervisor, BACKEND_PORT, EXPECTED_BUILD_ID};

const TRAY_ICON_PNG: &[u8] = include_bytes!("../icons/32x32.png");

struct AppState {
    _supervisor: Arc<BackendSupervisor>,
}

#[derive(serde::Serialize)]
struct NativeAppInfo {
    runtime: &'static str,
    version: &'static str,
    build_id: &'static str,
    backend_port: u16,
    hotkey_ptt: &'static str,
}

#[tauri::command]
fn native_app_info() -> NativeAppInfo {
    NativeAppInfo {
        runtime: "rust-tauri-v2",
        version: env!("CARGO_PKG_VERSION"),
        build_id: EXPECTED_BUILD_ID,
        backend_port: BACKEND_PORT,
        hotkey_ptt: "Ctrl+Shift+Space",
    }
}

#[tauri::command]
fn native_backend_health() -> Option<String> {
    BackendSupervisor::probe_health()
}

#[tauri::command]
fn native_stop_engine() -> bool {
    BackendSupervisor::stop_gpu_engine()
}

fn focus_and_show(win: &WebviewWindow) {
    let _ = win.unminimize();
    let _ = win.show();
    let _ = win.set_focus();
}

fn navigate_route(win: &WebviewWindow, path: &str) {
    focus_and_show(win);
    let url_str = format!("http://127.0.0.1:{}{}", BACKEND_PORT, path);
    if let Ok(parsed) = Url::parse(&url_str) {
        let _ = win.navigate(parsed);
    }
}

fn main() {
    let supervisor = Arc::new(BackendSupervisor::new());
    let sup_boot = Arc::clone(&supervisor);
    std::thread::spawn(move || {
        sup_boot.ensure_started();
    });

    let sup_state = Arc::clone(&supervisor);
    let sup_quit = Arc::clone(&supervisor);

    tauri::Builder::default()
        .manage(AppState {
            _supervisor: sup_state,
        })
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
            if let Some(win) = app.get_webview_window("main") {
                focus_and_show(&win);
            }
        }))
        .plugin(tauri_plugin_global_shortcut::Builder::new().build())
        .invoke_handler(tauri::generate_handler![
            native_app_info,
            native_backend_health,
            native_stop_engine
        ])
        .setup(move |app| {
            // 0. Pure-Rust TCP boot watcher: uses native WebView2 navigate() (never fragile eval!)
            // and verifies w.url() actually landed on http://127.0.0.1:8787 before stopping.
            let boot_handle = app.handle().clone();
            std::thread::spawn(move || {
                let target_prefix = format!("http://127.0.0.1:{}", BACKEND_PORT);
                let target_url = Url::parse(&format!("{}/", target_prefix)).ok();
                let mut navigated = false;
                for _ in 0..200 {
                    if let Some(w) = boot_handle.get_webview_window("main") {
                        if let Ok(cur) = w.url() {
                            if cur.as_str().starts_with(&target_prefix) {
                                break;
                            }
                        }
                        if let Some(build_id) = BackendSupervisor::probe_health() {
                            if build_id == EXPECTED_BUILD_ID {
                                if let Some(ref u) = target_url {
                                    let _ = w.navigate(u.clone());
                                    navigated = true;
                                }
                            }
                        }
                    }
                    std::thread::sleep(std::time::Duration::from_millis(if navigated { 500 } else { 250 }));
                }
            });
            // 1. Native Windows System Tray with Kakugan icon + quick navigation menu
            let item_show = MenuItem::with_id(app, "show", "Show ONE-EYE", true, None::<&str>)?;
            let item_nerv = MenuItem::with_id(app, "nerv", "Open NERV // MAGI-01", true, None::<&str>)?;
            let item_voice = MenuItem::with_id(app, "voice", "Open Voice Studio", true, None::<&str>)?;
            let item_legacy = MenuItem::with_id(app, "legacy", "Open Classic Legacy", true, None::<&str>)?;
            let sep1 = PredefinedMenuItem::separator(app)?;
            let item_stop = MenuItem::with_id(app, "stop_gpu", "Stop GPU Engine (Free VRAM)", true, None::<&str>)?;
            let sep2 = PredefinedMenuItem::separator(app)?;
            let item_quit = MenuItem::with_id(app, "quit", "Quit ONE-EYE", true, None::<&str>)?;

            let tray_menu = Menu::with_items(
                app,
                &[
                    &item_show,
                    &item_nerv,
                    &item_voice,
                    &item_legacy,
                    &sep1,
                    &item_stop,
                    &sep2,
                    &item_quit,
                ],
            )?;

            let tray_img = Image::from_bytes(TRAY_ICON_PNG)?;
            let sup_for_menu = Arc::clone(&sup_quit);

            let _tray = TrayIconBuilder::with_id("oneeye-tray")
                .icon(tray_img)
                .tooltip("ONE-EYE // Kakugan Neural Core (Ctrl+Shift+Space: PTT)")
                .menu(&tray_menu)
                .show_menu_on_left_click(false)
                .on_menu_event(move |app, event| match event.id.as_ref() {
                    "show" => {
                        if let Some(w) = app.get_webview_window("main") {
                            focus_and_show(&w);
                        }
                    }
                    "nerv" => {
                        if let Some(w) = app.get_webview_window("main") {
                            navigate_route(&w, "/nerv");
                        }
                    }
                    "voice" => {
                        if let Some(w) = app.get_webview_window("main") {
                            focus_and_show(&w);
                            let _ = w.eval(
                                "window.dispatchEvent(new CustomEvent('oneeye:open-view', { detail: 'voice' }));",
                            );
                        }
                    }
                    "legacy" => {
                        if let Some(w) = app.get_webview_window("main") {
                            navigate_route(&w, "/legacy");
                        }
                    }
                    "stop_gpu" => {
                        std::thread::spawn(|| {
                            let _ = BackendSupervisor::stop_gpu_engine();
                        });
                    }
                    "quit" => {
                        sup_for_menu.shutdown();
                        app.exit(0);
                    }
                    _ => {}
                })
                .on_tray_icon_event(|tray, event| {
                    if let TrayIconEvent::Click {
                        button: MouseButton::Left,
                        button_state: MouseButtonState::Up,
                        ..
                    } = event
                    {
                        if let Some(w) = tray.app_handle().get_webview_window("main") {
                            if w.is_visible().unwrap_or(false) && !w.is_minimized().unwrap_or(false) {
                                let _ = w.hide();
                            } else {
                                focus_and_show(&w);
                            }
                        }
                    }
                })
                .build(app)?;

            // 2. Global System-Wide Push-to-Talk Hotkey: Ctrl+Shift+Space
            let ptt_shortcut = Shortcut::new(Some(Modifiers::CONTROL | Modifiers::SHIFT), Code::Space);
            let app_handle = app.handle().clone();
            let _ = app.global_shortcut().on_shortcut(ptt_shortcut, move |_app, _sc, ev| {
                if ev.state() == ShortcutState::Pressed {
                    if let Some(w) = app_handle.get_webview_window("main") {
                        focus_and_show(&w);
                        let _ = w.eval("window.dispatchEvent(new CustomEvent('oneeye:global-ptt'));");
                    }
                }
            });

            // 3. Close button hides to System Tray (Quit from Tray cleanly stops GPU & backend)
            if let Some(main_win) = app.get_webview_window("main") {
                let win_clone = main_win.clone();
                main_win.on_window_event(move |event| {
                    if let WindowEvent::CloseRequested { api, .. } = event {
                        api.prevent_close();
                        let _ = win_clone.hide();
                    }
                });
            }

            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("Failed to start ONE-EYE native Rust application");
}
