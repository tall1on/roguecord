#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod identity_vault;

use std::{
    env,
    fs::OpenOptions,
    io::Write,
    sync::atomic::{AtomicBool, Ordering},
    time::{Duration, SystemTime, UNIX_EPOCH},
};

use tauri::{
    menu::{Menu, MenuItem},
    tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent},
    Manager, WindowEvent,
};
use tauri_plugin_updater::UpdaterExt;

#[cfg(windows)]
use tauri_plugin_autostart::ManagerExt;

const UPDATE_CHECK_INTERVAL: Duration = Duration::from_secs(6 * 60 * 60);
const UPDATE_IDLE_CHECK_INTERVAL: Duration = Duration::from_secs(10);
/// Tells the first start after an update whether the window was open.
const UPDATE_WINDOW_FILE: &str = "window-before-update";
const AUTOSTART_FILE: &str = "autostart-configured";
const UPDATE_LOG_LIMIT_BYTES: u64 = 256 * 1024;
const MAIN_WINDOW_LABEL: &str = "main";
const TRAY_ICON_ID: &str = "main-tray";
const TRAY_SHOW_ID: &str = "show";
const TRAY_QUIT_ID: &str = "quit";
const START_MINIMIZED_ARG: &str = "--minimized";

static QUITTING: AtomicBool = AtomicBool::new(false);
static TRAY_AVAILABLE: AtomicBool = AtomicBool::new(false);
/// In a call or uploading. An update would cut that off.
static BUSY: AtomicBool = AtomicBool::new(false);

fn main() {
    // On CachyOS (and other Linux distros using WebKitGTK), disable the
    // DMA-BUF renderer to avoid rendering issues with certain GPU drivers.
    std::env::set_var("WEBKIT_DISABLE_DMABUF_RENDERER", "1");

    let start_minimized = env::args().any(|arg| arg == START_MINIMIZED_ARG);

    let builder = tauri::Builder::default();
    // WebView2 has notifications of its own, with clicks. This plugin would replace them.
    #[cfg(not(windows))]
    let builder = builder.plugin(tauri_plugin_notification::init());

    let app = builder
        .invoke_handler(tauri::generate_handler![
            identity_vault::read_identity_vault,
            identity_vault::write_identity_vault,
            identity_vault::replace_identity_vault,
            set_busy,
            show_window,
            get_autostart,
            set_autostart,
            open_twitch_player,
        ])
        .plugin(tauri_plugin_single_instance::init(|app, args, _cwd| {
            if args.iter().any(|arg| arg == START_MINIMIZED_ARG) {
                return;
            }
            show_main_window(app);
        }))
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(tauri_plugin_global_shortcut::Builder::new().build())
        .plugin(tauri_plugin_autostart::init(
            tauri_plugin_autostart::MacosLauncher::LaunchAgent,
            Some(vec![START_MINIMIZED_ARG]),
        ))
        .setup(move |app| {
            #[cfg(windows)]
            if let Some(window) = app.get_webview_window(MAIN_WINDOW_LABEL) {
                register_permissions(&window)?;
            }
            let tray_available = match setup_tray(app) {
                Ok(()) => {
                    TRAY_AVAILABLE.store(true, Ordering::SeqCst);
                    true
                }
                Err(error) => {
                    eprintln!("[roguecord] failed to set up tray icon: {error}");
                    false
                }
            };
            register_window_handlers(app);
            configure_autostart(app);

            let start_minimized = window_before_update(app.handle())
                .map(|visible| !visible)
                .unwrap_or(start_minimized);
            if !start_minimized || !tray_available {
                show_main_window(app.handle());
            }

            spawn_update_check(app.handle().clone());
            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("error while running tauri application");

    app.run(|app_handle, event| {
        #[cfg(target_os = "macos")]
        if let tauri::RunEvent::Reopen { .. } = event {
            show_main_window(app_handle);
        }
        #[cfg(not(target_os = "macos"))]
        let _ = (app_handle, event);
    });
}

#[tauri::command]
fn set_busy(window: tauri::WebviewWindow, busy: bool) {
    if window.label() == MAIN_WINDOW_LABEL {
        BUSY.store(busy, Ordering::SeqCst);
    }
}

/// For a click on a notification while the window is in the tray.
#[tauri::command]
fn show_window(window: tauri::WebviewWindow) {
    if window.label() == MAIN_WINDOW_LABEL {
        show_main_window(window.app_handle());
    }
}

/// `None` where the app does not manage autostart.
#[tauri::command]
fn get_autostart(app: tauri::AppHandle) -> Option<bool> {
    #[cfg(windows)]
    return app.autolaunch().is_enabled().ok();
    #[cfg(not(windows))]
    {
        let _ = app;
        None
    }
}

#[tauri::command]
fn set_autostart(window: tauri::WebviewWindow, enabled: bool) -> Result<(), String> {
    if window.label() != MAIN_WINDOW_LABEL {
        return Err("Unexpected autostart caller".into());
    }
    #[cfg(windows)]
    {
        let autolaunch = window.autolaunch();
        let result = if enabled {
            autolaunch.enable()
        } else {
            autolaunch.disable()
        };
        return result.map_err(|error| error.to_string());
    }
    #[cfg(not(windows))]
    Err(format!("Autostart is not available here ({enabled})"))
}

#[tauri::command]
async fn open_twitch_player(window: tauri::WebviewWindow, src: String) -> Result<(), String> {
    if window.label() != MAIN_WINDOW_LABEL
        || !window
            .url()
            .is_ok_and(|url| url.origin().ascii_serialization() == "http://tauri.localhost")
    {
        return Err("Unexpected Twitch player caller".into());
    }

    // Twitch requires an HTTPS ancestor. Keep chat on its existing storage and WebSocket origin.
    let mut url = tauri::Url::parse("https://tauri.localhost/twitch.html").unwrap();
    url.query_pairs_mut().append_pair("src", &src);
    let result = if let Some(player) = window.get_webview_window("twitch") {
        player
            .navigate(url)
            .and_then(|_| player.unminimize())
            .and_then(|_| player.set_focus())
    } else {
        tauri::WebviewWindowBuilder::new(&window, "twitch", tauri::WebviewUrl::External(url))
            .use_https_scheme(true)
            .title("Twitch | Roguecord")
            .inner_size(960.0, 540.0)
            .min_inner_size(400.0, 300.0)
            .build()
            .map(|_| ())
    };
    result.map_err(|error| error.to_string())
}

#[cfg(windows)]
fn register_permissions(window: &tauri::WebviewWindow) -> tauri::Result<()> {
    use webview2_com::{
        take_pwstr,
        Microsoft::Web::WebView2::Win32::{
            ICoreWebView2PermissionRequestedEventArgs3, COREWEBVIEW2_PERMISSION_KIND_CAMERA,
            COREWEBVIEW2_PERMISSION_KIND_MICROPHONE, COREWEBVIEW2_PERMISSION_KIND_NOTIFICATIONS,
            COREWEBVIEW2_PERMISSION_STATE_ALLOW,
        },
        PermissionRequestedEventHandler,
    };
    use windows_core::Interface;

    // Both the requester and top-level document must be the packaged app, never a guild or dev URL.
    fn trusted(uri: &str) -> bool {
        tauri::Url::parse(uri).is_ok_and(|url| {
            url.scheme() == "http" && url.origin().ascii_serialization() == "http://tauri.localhost"
        })
    }

    window.with_webview(|webview| unsafe {
        let handler = PermissionRequestedEventHandler::create(Box::new(|sender, args| {
            let (Some(view), Some(request)) = (sender, args) else {
                return Ok(());
            };
            let mut kind = Default::default();
            request.PermissionKind(&mut kind)?;
            if kind != COREWEBVIEW2_PERMISSION_KIND_MICROPHONE
                && kind != COREWEBVIEW2_PERMISSION_KIND_CAMERA
                && kind != COREWEBVIEW2_PERMISSION_KIND_NOTIFICATIONS
            {
                return Ok(());
            }
            let mut uri = Default::default();
            request.Uri(&mut uri)?;
            if !trusted(&take_pwstr(uri)) {
                return Ok(());
            }
            let mut source = Default::default();
            view.Source(&mut source)?;
            if trusted(&take_pwstr(source)) {
                if let Ok(args) = request.cast::<ICoreWebView2PermissionRequestedEventArgs3>() {
                    args.SetSavesInProfile(false)?;
                    request.SetState(COREWEBVIEW2_PERMISSION_STATE_ALLOW)?;
                }
            }
            Ok(())
        }));
        let mut token = 0;
        if let Err(error) = webview
            .controller()
            .CoreWebView2()
            .and_then(|view| view.add_PermissionRequested(&handler, &mut token))
        {
            eprintln!("[roguecord] using WebView2 permission prompts: {error}");
        }
    })
}

fn setup_tray(app: &tauri::App) -> tauri::Result<()> {
    let show_item = MenuItem::with_id(app, TRAY_SHOW_ID, "Show", true, None::<&str>)?;
    let quit_item = MenuItem::with_id(app, TRAY_QUIT_ID, "Quit", true, None::<&str>)?;
    let menu = Menu::with_items(app, &[&show_item, &quit_item])?;

    let mut builder = TrayIconBuilder::with_id(TRAY_ICON_ID)
        .tooltip("Roguecord")
        .menu(&menu)
        .show_menu_on_left_click(false)
        .on_menu_event(|app, event| match event.id.as_ref() {
            TRAY_SHOW_ID => show_main_window(app),
            TRAY_QUIT_ID => quit_app(app),
            _ => {}
        })
        .on_tray_icon_event(|tray, event| {
            if let TrayIconEvent::Click {
                button: MouseButton::Left,
                button_state: MouseButtonState::Up,
                ..
            } = event
            {
                show_main_window(tray.app_handle());
            }
        });

    if let Some(icon) = app.default_window_icon() {
        builder = builder.icon(icon.clone());
    }

    builder.build(app)?;
    Ok(())
}

fn register_window_handlers(app: &tauri::App) {
    let Some(window) = app.get_webview_window(MAIN_WINDOW_LABEL) else {
        return;
    };

    let window_for_hide = window.clone();
    window.on_window_event(move |event| {
        if let WindowEvent::CloseRequested { api, .. } = event {
            if QUITTING.load(Ordering::SeqCst) || !TRAY_AVAILABLE.load(Ordering::SeqCst) {
                return;
            }
            api.prevent_close();
            let _ = window_for_hide.hide();
        }
    });
}

fn show_main_window(app: &tauri::AppHandle) {
    let Some(window) = app.get_webview_window(MAIN_WINDOW_LABEL) else {
        return;
    };
    let _ = window.show();
    let _ = window.unminimize();
    let _ = window.set_focus();
}

fn quit_app(app: &tauri::AppHandle) {
    QUITTING.store(true, Ordering::SeqCst);
    app.exit(0);
}

/// Enables autostart once. Afterwards the choice made in the app or in Windows counts.
#[cfg(windows)]
fn configure_autostart(app: &tauri::App) {
    if cfg!(debug_assertions) && env::var_os("ROGUECORD_ENABLE_AUTOSTART").is_none() {
        return;
    }
    let Ok(dir) = app.path().app_config_dir() else {
        return;
    };
    let configured = dir.join(AUTOSTART_FILE);
    if configured.exists() {
        return;
    }
    // Earlier versions enabled it on every start, so there it is already set, or was turned off.
    let updated = app
        .path()
        .app_log_dir()
        .is_ok_and(|logs| logs.join("updater.log").exists());
    if !updated {
        if let Err(error) = app.autolaunch().enable() {
            eprintln!("[roguecord] failed to enable autostart: {error}");
            return;
        }
    }
    if let Err(error) = std::fs::create_dir_all(&dir).and_then(|_| std::fs::write(&configured, b""))
    {
        eprintln!("[roguecord] failed to remember the autostart setup: {error}");
    }
}

#[cfg(not(windows))]
fn configure_autostart(_app: &tauri::App) {}

fn window_before_update(app: &tauri::AppHandle) -> Option<bool> {
    let path = app.path().app_config_dir().ok()?.join(UPDATE_WINDOW_FILE);
    let state = std::fs::read_to_string(&path).ok()?;
    let _ = std::fs::remove_file(&path);
    Some(state == "visible")
}

fn main_window_is(
    app: &tauri::AppHandle,
    state: fn(&tauri::WebviewWindow) -> tauri::Result<bool>,
) -> bool {
    app.get_webview_window(MAIN_WINDOW_LABEL)
        .is_some_and(|window| state(&window).unwrap_or(false))
}

/// Installing restarts the app, so wait until nobody is using it.
fn wait_until_idle(app: &tauri::AppHandle) {
    while BUSY.load(Ordering::SeqCst) || main_window_is(app, |window| window.is_focused()) {
        std::thread::sleep(UPDATE_IDLE_CHECK_INTERVAL);
    }
}

fn remember_window(app: &tauri::AppHandle) {
    let state = if main_window_is(app, |window| window.is_visible()) {
        "visible"
    } else {
        "hidden"
    };
    if let Ok(dir) = app.path().app_config_dir() {
        let _ = std::fs::create_dir_all(&dir)
            .and_then(|_| std::fs::write(dir.join(UPDATE_WINDOW_FILE), state));
    }
}

fn spawn_update_check(app: tauri::AppHandle) {
    if cfg!(debug_assertions) && env::var_os("ROGUECORD_UPDATE_CHECK").is_none() {
        return;
    }

    std::thread::spawn(move || loop {
        check_for_update(&app);
        std::thread::sleep(update_check_interval());
    });
}

fn check_for_update(app: &tauri::AppHandle) {
    let updater = match app
        .updater_builder()
        .timeout(Duration::from_secs(30))
        .build()
    {
        Ok(updater) => updater,
        Err(error) => {
            log_update(app, &format!("updater unavailable: {error}"));
            return;
        }
    };

    let current_version = app.package_info().version.clone();
    log_update(
        app,
        &format!("checking for updates (current {current_version})"),
    );

    match tauri::async_runtime::block_on(updater.check()) {
        Ok(Some(update)) => {
            log_update(
                app,
                &format!(
                    "downloading update {} (current {})",
                    update.version, update.current_version
                ),
            );
            let install = tauri::async_runtime::block_on(update.download(|_, _| {}, || {}))
                .and_then(|bytes| {
                    wait_until_idle(app);
                    log_update(app, &format!("installing update {}", update.version));
                    remember_window(app);
                    update.install(bytes)
                });
            if let Err(error) = install {
                // Nothing restarted, so the next start is an ordinary one.
                let _ = window_before_update(app);
                log_update(
                    app,
                    &format!("update to {} failed: {error}", update.version),
                );
                return;
            }
            #[cfg(not(windows))]
            app.restart();
        }
        Ok(None) => log_update(
            app,
            &format!("no update available (current {current_version})"),
        ),
        Err(error) => log_update(app, &format!("update check failed: {error}")),
    }
}

fn update_check_interval() -> Duration {
    env::var("ROGUECORD_UPDATE_INTERVAL_SECS")
        .ok()
        .and_then(|value| value.parse::<u64>().ok())
        .filter(|seconds| *seconds > 0)
        .map(Duration::from_secs)
        .unwrap_or(UPDATE_CHECK_INTERVAL)
}

fn log_update(app: &tauri::AppHandle, message: &str) {
    eprintln!("[roguecord] {message}");

    let Ok(log_dir) = app.path().app_log_dir() else {
        return;
    };
    if std::fs::create_dir_all(&log_dir).is_err() {
        return;
    }
    let path = log_dir.join("updater.log");
    let oversized = std::fs::metadata(&path)
        .map(|metadata| metadata.len() > UPDATE_LOG_LIMIT_BYTES)
        .unwrap_or(false);
    if oversized {
        let _ = std::fs::remove_file(&path);
    }
    if let Ok(mut file) = OpenOptions::new().create(true).append(true).open(&path) {
        let _ = writeln!(file, "{} {message}", utc_timestamp());
    }
}

fn utc_timestamp() -> String {
    let seconds = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_secs())
        .unwrap_or_default();
    let days = (seconds / 86_400) as i64;
    let clock = seconds % 86_400;
    let (year, month, day) = civil_from_days(days);
    format!(
        "{year:04}-{month:02}-{day:02}T{:02}:{:02}:{:02}Z",
        clock / 3_600,
        clock % 3_600 / 60,
        clock % 60
    )
}

fn civil_from_days(days_since_unix_epoch: i64) -> (i64, u32, u32) {
    let shifted = days_since_unix_epoch + 719_468;
    let era = shifted.div_euclid(146_097);
    let day_of_era = shifted.rem_euclid(146_097);
    let year_of_era =
        (day_of_era - day_of_era / 1_460 + day_of_era / 36_524 - day_of_era / 146_096) / 365;
    let year = year_of_era + era * 400;
    let day_of_year = day_of_era - (365 * year_of_era + year_of_era / 4 - year_of_era / 100);
    let month_index = (5 * day_of_year + 2) / 153;
    let day = day_of_year - (153 * month_index + 2) / 5 + 1;
    let month = month_index + if month_index < 10 { 3 } else { -9 };
    let year = year + if month <= 2 { 1 } else { 0 };
    (year, month as u32, day as u32)
}
