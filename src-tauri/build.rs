fn main() {
    // 앱 커맨드를 명시적으로 등록한다. 등록하면 각 커맨드에 `allow-<이름>` 권한이
    // 생기고, capabilities/*.json 에서 창마다 허용한 커맨드만 부를 수 있다.
    // 새 커맨드를 만들면 여기와 해당 창의 capability 에 함께 추가해야 한다.
    tauri_build::try_build(tauri_build::Attributes::new().app_manifest(
        tauri_build::AppManifest::new().commands(&[
            "apply_activity_categories",
            "autostart_get",
            "autostart_set",
            "client_log",
            "delete_category",
            "delete_event",
            "gcal_connect",
            "gcal_disconnect",
            "gcal_save_settings",
            "gcal_status",
            "gcal_sync_now",
            "get_day_notes",
            "get_day_suggestions",
            "get_range",
            "get_suggestion",
            "get_week",
            "list_activities",
            "list_backups",
            "list_categories",
            "llm_commit",
            "llm_get_settings",
            "llm_parse",
            "llm_save_settings",
            "llm_status",
            "llm_suggest_categories",
            "open_folder",
            "restart_app",
            "restore_backup",
            "save_category",
            "save_day_note",
            "save_event",
            "set_activity_category",
            "set_activity_color",
            "show_main_window",
            "startup_status",
            "toggle_widget_window",
        ]),
    ))
    .expect("failed to run tauri-build");
}
