const COMMANDS: &[&str] = &[
    "probe_server",
    "local_server",
    "pick_directory",
    "clipboard_read",
    "clipboard_write",
    "haptic_tap",
    "save_media",
    "native_update_status",
    "check_native_update",
    "relaunch_app",
];

fn main() {
    tauri_build::try_build(
        tauri_build::Attributes::new()
            .app_manifest(tauri_build::AppManifest::new().commands(COMMANDS)),
    )
    .expect("failed to run tauri-build");
}
