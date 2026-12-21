//! Ollama 준비 — 터미널 없이 쓰게 하는 부분: 설치 감지, 켜기, 모델 받기.
//!
//! - 설치 자체는 하지 않는다. 공식 내려받기 페이지만 연다.
//! - 앱이 직접 띄운 서버(`ollama serve`)는 앱을 끝낼 때 함께 끈다. 이미 떠 있던
//!   서버나 Ollama.app 은 건드리지 않는다.
//! - 모델 받기는 뒤에서 돌고, 화면은 `llm_status` 로 진행 상황을 읽는다.

use crate::commands::{load_llm_settings, AppState};
use crate::llm::{self, ensure_loopback, LlmSettings, DEFAULT_BASE_URL};
use serde::Serialize;
use serde_json::{json, Value};
use std::collections::HashMap;
use std::io::{BufRead, BufReader};
use std::path::PathBuf;
use std::process::{Child, Command, Stdio};
use std::sync::Mutex;
use std::time::{Duration, Instant};
use tauri::State;

const DOWNLOAD_URL: &str = "https://ollama.com/download";
const START_WAIT: Duration = Duration::from_secs(10);
/// 받는 중 이만큼 아무 소식이 없으면 끊긴 것으로 본다.
const PULL_SILENCE: Duration = Duration::from_secs(120);

// ── 설치 감지 ──────────────────────────────────────────────────

fn app_bundle() -> Option<PathBuf> {
    let mut dirs = vec![PathBuf::from("/Applications")];
    if let Some(home) = std::env::var_os("HOME") {
        dirs.push(PathBuf::from(home).join("Applications"));
    }
    dirs.into_iter().map(|d| d.join("Ollama.app")).find(|p| p.is_dir())
}

/// Finder 에서 연 앱의 PATH 에는 Homebrew 경로가 없어 직접 찾아본다.
fn binary() -> Option<PathBuf> {
    let mut dirs: Vec<PathBuf> =
        ["/opt/homebrew/bin", "/usr/local/bin", "/usr/bin"].iter().map(PathBuf::from).collect();
    if let Some(path) = std::env::var_os("PATH") {
        dirs.extend(std::env::split_paths(&path));
    }
    dirs.into_iter().map(|d| d.join("ollama")).find(|p| p.is_file())
}

pub fn installed() -> bool {
    app_bundle().is_some() || binary().is_some()
}

// ── 켜기 / 끄기 ────────────────────────────────────────────────

static CHILD: Mutex<Option<Child>> = Mutex::new(None);

fn reachable(settings: &LlmSettings) -> bool {
    ureq::AgentBuilder::new()
        .timeout(Duration::from_secs(2))
        .redirects(0)
        .build()
        .get(&format!("{}/api/version", settings.base_url))
        .call()
        .is_ok()
}

fn launch(settings: &LlmSettings) -> Result<(), String> {
    let mut child = CHILD.lock().unwrap_or_else(|e| e.into_inner());
    if let Some(c) = child.as_mut() {
        if matches!(c.try_wait(), Ok(None)) {
            return Ok(()); // 이미 띄웠고 뜨는 중이다
        }
    }
    // Ollama.app 은 기본 주소로만 뜬다. 주소를 바꿨으면 실행 파일로 그 주소에 띄운다.
    if settings.base_url == DEFAULT_BASE_URL {
        if let Some(app) = app_bundle() {
            let ok = Command::new("/usr/bin/open").arg("-g").arg(app).status();
            return match ok {
                Ok(s) if s.success() => Ok(()),
                _ => Err("Ollama를 켜지 못했습니다. 응용 프로그램 폴더에서 직접 열어 주세요.".into()),
            };
        }
    }
    let bin = binary().ok_or("Ollama가 설치되어 있지 않습니다.")?;
    let host = settings.base_url.trim_start_matches("http://").split('/').next().unwrap_or("");
    let c = Command::new(bin)
        .arg("serve")
        .env("OLLAMA_HOST", host)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .map_err(|e| format!("Ollama를 켜지 못했습니다: {e}"))?;
    *child = Some(c);
    Ok(())
}

fn start(settings: &LlmSettings) -> Result<(), String> {
    ensure_loopback(&settings.base_url)?;
    if reachable(settings) {
        return Ok(());
    }
    launch(settings)?;
    let until = Instant::now() + START_WAIT;
    while Instant::now() < until {
        if reachable(settings) {
            return Ok(());
        }
        std::thread::sleep(Duration::from_millis(250));
    }
    Err("Ollama를 켰지만 아직 응답이 없습니다. 잠시 뒤 다시 눌러 주세요.".into())
}

/// 앱을 끝낼 때: 앱이 띄운 서버만 끈다. 모델 프로세스까지 정리하도록 먼저 TERM 을 보낸다.
pub fn stop_child() {
    let Some(mut c) = CHILD.lock().unwrap_or_else(|e| e.into_inner()).take() else {
        return;
    };
    let _ = Command::new("/bin/kill").args(["-TERM", &c.id().to_string()]).status();
    for _ in 0..20 {
        if !matches!(c.try_wait(), Ok(None)) {
            return;
        }
        std::thread::sleep(Duration::from_millis(100));
    }
    let _ = c.kill();
    let _ = c.wait();
}

/// 문장을 쓰는 동안 모델을 미리 메모리에 올린다. 실패해도 변환할 때 다시 올라온다.
fn warm(settings: &LlmSettings) {
    let _ = ureq::AgentBuilder::new()
        .timeout(Duration::from_secs(settings.timeout_secs))
        .redirects(0)
        .build()
        .post(&format!("{}/api/generate", settings.base_url))
        .send_json(json!({ "model": settings.model }));
}

// ── 모델 받기 ──────────────────────────────────────────────────

#[derive(Debug, Clone, Default, Serialize, PartialEq)]
pub struct PullProgress {
    pub completed: u64,
    pub total: u64,
}

#[derive(Default)]
struct Pull {
    /// 취소하거나 새로 시작하면 바뀐다 — 옛 작업은 번호가 다르면 멈춘다.
    run: u64,
    progress: Option<PullProgress>,
    error: Option<String>,
}

static PULL: Mutex<Pull> = Mutex::new(Pull { run: 0, progress: None, error: None });

fn pull_state() -> std::sync::MutexGuard<'static, Pull> {
    PULL.lock().unwrap_or_else(|e| e.into_inner())
}

/// (진행 상황, 마지막 오류)
pub fn pull_status() -> (Option<PullProgress>, Option<String>) {
    let p = pull_state();
    (p.progress.clone(), p.error.clone())
}

/// `/api/pull` 응답(줄마다 JSON)을 끝까지 읽는다. `on` 이 false 를 주면 그만둔다.
/// 연결을 끊으면 Ollama 도 멈추고, 받은 만큼은 남아 다음에 이어 받는다.
fn read_pull(reader: impl BufRead, mut on: impl FnMut(PullProgress) -> bool) -> Result<bool, String> {
    let mut layers: HashMap<String, (u64, u64)> = HashMap::new();
    for line in reader.lines() {
        let line = line.map_err(|e| format!("모델을 받다가 연결이 끊겼습니다. 다시 누르면 이어서 받습니다. ({e})"))?;
        let Ok(v) = serde_json::from_str::<Value>(&line) else { continue };
        if let Some(e) = v.get("error").and_then(Value::as_str) {
            return Err(format!("모델을 받지 못했습니다: {e}"));
        }
        if v.get("status").and_then(Value::as_str) == Some("success") {
            return Ok(true);
        }
        if let (Some(d), Some(total)) =
            (v.get("digest").and_then(Value::as_str), v.get("total").and_then(Value::as_u64))
        {
            let done = v.get("completed").and_then(Value::as_u64).unwrap_or(0);
            layers.insert(d.to_string(), (done, total));
        }
        let sum = layers.values().fold((0, 0), |a, l| (a.0 + l.0, a.1 + l.1));
        if !on(PullProgress { completed: sum.0, total: sum.1 }) {
            return Ok(false);
        }
    }
    Err("모델 받기가 끝나기 전에 멈췄습니다. 다시 누르면 이어서 받습니다.".into())
}

fn pull(settings: &LlmSettings, run: u64) -> Result<bool, String> {
    let resp = ureq::AgentBuilder::new()
        .timeout_connect(Duration::from_secs(3))
        .timeout_read(PULL_SILENCE)
        .redirects(0)
        .build()
        .post(&format!("{}/api/pull", settings.base_url))
        .send_json(json!({ "model": settings.model, "stream": true }))
        .map_err(|e| llm::describe_error(settings, e))?;
    read_pull(BufReader::new(resp.into_reader()), |p| {
        let mut st = pull_state();
        if st.run != run {
            return false;
        }
        st.progress = Some(p);
        true
    })
}

// ── 커맨드 ─────────────────────────────────────────────────────

fn settings_of(state: &State<AppState>) -> Result<LlmSettings, String> {
    let conn = state.db.lock().map_err(|e| e.to_string())?;
    Ok(load_llm_settings(&conn))
}

/// 꺼져 있으면 켜고, 모델이 있으면 미리 올려 둔다. 기능을 켠 사용자에게만 동작한다.
#[tauri::command]
pub async fn llm_start(state: State<'_, AppState>) -> Result<(), String> {
    let settings = settings_of(&state)?;
    if !settings.enabled {
        return Err("AI 입력이 꺼져 있습니다.".into());
    }
    tauri::async_runtime::spawn_blocking(move || {
        start(&settings)?;
        if llm::status(&settings).model_installed {
            std::thread::spawn(move || warm(&settings));
        }
        Ok(())
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub fn llm_open_download(app: tauri::AppHandle) -> Result<(), String> {
    use tauri_plugin_opener::OpenerExt;
    app.opener()
        .open_url(DOWNLOAD_URL, None::<&str>)
        .map_err(|e| format!("브라우저를 열 수 없습니다. {DOWNLOAD_URL} 을 직접 열어 주세요. ({e})"))
}

/// 설정한 모델을 뒤에서 받기 시작한다. 이미 받는 중이면 그대로 둔다.
#[tauri::command]
pub fn llm_pull(state: State<AppState>) -> Result<(), String> {
    let settings = settings_of(&state)?;
    ensure_loopback(&settings.base_url)?;
    let run = {
        let mut st = pull_state();
        if st.progress.is_some() {
            return Ok(());
        }
        st.run += 1;
        st.progress = Some(PullProgress::default());
        st.error = None;
        st.run
    };
    std::thread::spawn(move || {
        let result = pull(&settings, run);
        let mut st = pull_state();
        if st.run == run {
            st.progress = None;
            st.error = result.err();
        }
    });
    Ok(())
}

#[tauri::command]
pub fn llm_pull_cancel() {
    let mut st = pull_state();
    st.run += 1;
    st.progress = None;
    st.error = None;
}

#[cfg(test)]
mod tests {
    use super::*;

    const LINES: &str = r#"{"status":"pulling manifest"}
{"status":"pulling a","digest":"a","total":100}
{"status":"pulling a","digest":"a","total":100,"completed":60}
{"status":"pulling b","digest":"b","total":20,"completed":20}
{"status":"verifying sha256 digest"}
{"status":"success"}
"#;

    #[test]
    fn pull_sums_layers_until_success() {
        let mut seen = vec![];
        let done = read_pull(LINES.as_bytes(), |p| {
            seen.push((p.completed, p.total));
            true
        });
        assert_eq!(done, Ok(true));
        assert_eq!(seen, [(0, 0), (0, 100), (60, 100), (80, 120), (80, 120)]);
    }

    #[test]
    fn pull_stops_when_cancelled() {
        assert_eq!(read_pull(LINES.as_bytes(), |p| p.completed < 60), Ok(false));
    }

    #[test]
    fn pull_reports_errors_and_early_end() {
        let e = read_pull(r#"{"error":"no space left on device"}"#.as_bytes(), |_| true).unwrap_err();
        assert!(e.contains("no space left"), "{e}");
        let e = read_pull(r#"{"status":"pulling manifest"}"#.as_bytes(), |_| true).unwrap_err();
        assert!(e.contains("이어서"), "{e}");
    }

    /// 실제 Ollama 로 켜기·끄기: 빈 HOME 과 다른 포트로 격리해서 돌린다.
    /// `HOME=<임시 폴더> SA_LIVE_OLLAMA=1 cargo test live_start_stop -- --ignored`
    #[test]
    #[ignore]
    fn live_start_stop() {
        assert!(std::env::var_os("SA_LIVE_OLLAMA").is_some(), "SA_LIVE_OLLAMA 를 지정하세요");
        let s = LlmSettings { enabled: true, base_url: "http://127.0.0.1:11599".into(), ..Default::default() };
        assert!(installed() && !reachable(&s));
        start(&s).unwrap();
        let st = llm::status(&s);
        assert!(st.reachable && st.installed && !st.model_installed, "{st:?}");
        stop_child();
        assert!(!reachable(&s));
    }
}
