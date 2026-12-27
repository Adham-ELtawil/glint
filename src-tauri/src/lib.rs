pub mod commands;
pub mod editor;
pub mod ffmpeg;
pub mod home;
pub mod library;
pub mod media_server;
mod paths;
pub mod playback;
mod range;
#[cfg(all(desktop, feature = "self-update"))]
mod updates;

use std::sync::Mutex;

use tauri::Emitter;
use tauri::Manager;

use crate::commands::AppState;

/// Folder list in the app config folder, thumbnails in the app cache folder,
/// and the user's Videos known folder as the first-run default.
fn open_home(app: &tauri::AppHandle) -> commands::Home {
    let paths = app.path();
    let config = paths
        .app_config_dir()
        .unwrap_or_else(|_| std::env::temp_dir().join("glint"))
        .join("library.json");
    let cache = paths
        .app_cache_dir()
        .unwrap_or_else(|_| std::env::temp_dir().join("glint"))
        .join("thumbnails");
    let videos = paths.video_dir().ok();
    std::sync::Arc::new(home::HomeStore::open(config, cache, videos))
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let launch_files = paths::collect_open_paths(
        std::env::args().skip(1),
        &std::env::current_dir().unwrap_or_else(|_| std::path::PathBuf::from(".")),
    );
    let tools = ffmpeg::Tools::locate();
    let media =
        media_server::MediaServer::start_with(tools.ffmpeg.clone()).expect("start media server");
    let editor = editor::EditorState::default();
    let state = AppState {
        media,
        tools,
        launch_files: Mutex::new(launch_files),
    };

    let mut builder = tauri::Builder::default();
    #[cfg(desktop)]
    {
        builder = builder.plugin(tauri_plugin_single_instance::init(|app, args, cwd| {
            let files = paths::collect_open_paths(args, std::path::Path::new(&cwd));
            if files.is_empty() {
                let _ = app.emit("glint-focus", ());
            } else if let Err(err) = app.emit("glint-open", &files) {
                eprintln!("failed to forward open request: {err}");
            }
            if let Some(window) = app.get_webview_window("main") {
                let _ = window.unminimize();
                let _ = window.set_focus();
            }
        }));
    }
    // The Microsoft Store build leaves this out: the Store updates Glint.
    #[cfg(all(desktop, feature = "self-update"))]
    {
        builder = builder
            .plugin(tauri_plugin_updater::Builder::new().build())
            .manage(updates::PendingUpdate::default());
    }

    builder
        .plugin(tauri_plugin_dialog::init())
        .manage(state)
        .manage(editor)
        .invoke_handler(tauri::generate_handler![
            commands::open_video,
            editor::editor_filmstrip,
            editor::editor_preview_frames,
            editor::editor_export,
            editor::editor_cancel_export,
            commands::read_subtitle,
            commands::take_launch_files,
            commands::library_folders,
            commands::add_library_folder,
            commands::remove_library_folder,
            commands::scan_library,
            commands::media_info,
            commands::save_thumbnail,
            commands::media_url,
            commands::home_preview_url,
            commands::ffmpeg_frame,
            commands::select_audio_track,
            commands::extract_subtitle,
            commands::open_project_page,
            #[cfg(all(desktop, feature = "self-update"))]
            updates::check_update,
            #[cfg(all(desktop, feature = "self-update"))]
            updates::install_update
        ])
        .setup(|app| {
            let home = open_home(app.handle());
            let pruning = home.clone();
            std::thread::Builder::new()
                .name("glint-thumb-prune".into())
                .spawn(move || {
                    pruning.prune_thumbnails();
                })
                .ok();
            app.manage(home);
            let subtitles = app
                .path()
                .app_cache_dir()
                .unwrap_or_else(|_| std::env::temp_dir().join("glint"))
                .join("subtitles");
            app.manage(ffmpeg::subs::SubtitleCache::new(subtitles));
            if let Some(window) = app.get_webview_window("main") {
                let _ = window.set_title("Glint");
            }
            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
