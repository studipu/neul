//! 앱 시작 상태와 DB 복구 화면용 커맨드.
//!
//! DB를 열지 못하면 앱은 꺼지지 않고 `StartupState.error` 를 채운 채로 뜬다.
//! 이때 `AppState`(DB 연결)는 등록되지 않으므로 일반 커맨드는 오류를 돌려주고,
//! 프론트는 `startup_status` 를 보고 복구 화면을 띄운다.

use crate::db::{self, BackupInfo, OpenError};
use serde::Serialize;
use std::path::{Path, PathBuf};
use tauri::{Manager, State};
use tauri_plugin_opener::OpenerExt;

/// 앱이 쓰는 파일 위치.
pub struct AppPaths {
    pub data_dir: PathBuf,
    pub db_path: PathBuf,
    pub backup_dir: PathBuf,
    pub log_dir: Option<PathBuf>,
}

impl AppPaths {
    pub fn new(data_dir: PathBuf, log_dir: Option<PathBuf>) -> Self {
        Self {
            db_path: data_dir.join("schedule.db"),
            backup_dir: data_dir.join("backups"),
            data_dir,
            log_dir,
        }
    }

    /// 백업을 찾는 폴더. 예전 버전은 마이그레이션 백업을 DB 옆에 두었다.
    fn backup_dirs(&self) -> [&Path; 2] {
        [self.backup_dir.as_path(), self.data_dir.as_path()]
    }
}

/// DB 열기 결과. `error` 가 있으면 복구 모드다.
pub struct StartupState {
    pub error: Option<OpenError>,
}

#[derive(Serialize)]
pub struct StartupStatus {
    pub ok: bool,
    pub error: Option<OpenError>,
    pub db_path: String,
    pub backup_dir: String,
}

#[tauri::command]
pub fn startup_status(paths: State<'_, AppPaths>, startup: State<'_, StartupState>) -> StartupStatus {
    StartupStatus {
        ok: startup.error.is_none(),
        error: startup.error.clone(),
        db_path: paths.db_path.display().to_string(),
        backup_dir: paths.backup_dir.display().to_string(),
    }
}

#[tauri::command]
pub fn list_backups(paths: State<'_, AppPaths>) -> Vec<BackupInfo> {
    db::list_backups(&paths.backup_dirs())
}

/// 고른 백업으로 DB를 되돌리고 앱을 다시 시작한다.
/// 평소에는 지금 상태를 백업해 두고 내용을 바꾼다(transfer.rs).
/// 복구 모드에서는 지금 DB 파일을 `schedule.broken-<시각>.db` 로 옮겨 둔다.
#[tauri::command]
pub fn restore_backup(
    app: tauri::AppHandle,
    paths: State<'_, AppPaths>,
    startup: State<'_, StartupState>,
    name: String,
) -> Result<(), String> {
    match &startup.error {
        None => {
            let backup = db::find_backup(&paths.backup_dirs(), &name)
                .ok_or_else(|| format!("백업을 찾을 수 없습니다: {name}"))?;
            let state = app.state::<crate::commands::AppState>();
            // 다시 시작할 때까지 잠가 두어 다른 작업이 되돌린 DB를 건드리지 않게 한다.
            let mut conn = state.db.lock().map_err(|e| e.to_string())?;
            if crate::gcal::is_syncing() {
                return Err("구글 캘린더로 보내는 중입니다. 잠시 뒤 다시 시도하세요".into());
            }
            crate::transfer::restore_open(&mut conn, &backup, &paths.backup_dir)?;
            log::info!("백업 {name} 으로 되돌림");
            app.restart();
        }
        Some(OpenError::TooNew { .. }) => {
            return Err("더 새로운 버전의 데이터입니다. 백업으로 되돌리면 최근 기록을 잃으니, 최신 버전의 앱을 설치하세요".into())
        }
        Some(_) => {}
    }
    let backup = db::find_backup(&paths.backup_dirs(), &name)
        .ok_or_else(|| format!("백업을 찾을 수 없습니다: {name}"))?;
    let aside = db::restore_backup(&paths.db_path, &backup)?;
    log::warn!(
        "백업 {name} 으로 복원함, 이전 파일: {}",
        aside.map(|p| p.display().to_string()).unwrap_or_else(|| "없음".into())
    );
    app.restart();
}

/// 데이터·백업·로그 폴더를 Finder/탐색기로 연다.
#[tauri::command]
pub fn open_folder(app: tauri::AppHandle, paths: State<'_, AppPaths>, which: String) -> Result<(), String> {
    let dir = match which.as_str() {
        "data" => paths.data_dir.clone(),
        "backups" => paths.backup_dir.clone(),
        "downloads" => app.path().download_dir().map_err(|e| e.to_string())?,
        "logs" => paths.log_dir.clone().ok_or("로그 폴더를 알 수 없습니다")?,
        _ => return Err(format!("알 수 없는 폴더: {which}")),
    };
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    app.opener()
        .open_path(dir.display().to_string(), None::<&str>)
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub fn restart_app(app: tauri::AppHandle) {
    app.restart();
}
