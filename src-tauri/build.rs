const COMMANDS: &[&str] = &[
    "probe_server",
    "local_server",
    "manage_local_host",
    "host_settings",
    "switch_primary_host",
    "pick_directory",
    "clipboard_read",
    "clipboard_write",
    "focus_composer",
    "haptic_tap",
    "save_media",
    "native_update_status",
    "check_native_update",
    "install_native_update",
    "relaunch_app",
];

fn main() -> Result<(), Box<dyn std::error::Error>> {
    tauri_build::try_build(
        tauri_build::Attributes::new()
            .app_manifest(tauri_build::AppManifest::new().commands(COMMANDS)),
    )?;
    Ok(())
}
