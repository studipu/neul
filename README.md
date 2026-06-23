# 스케줄 자동완성 (Schedule Agent)

쓸수록 비슷한 요일·시간대를 학습해 **Tab 한 번으로 채워주는** 로컬-퍼스트 스케줄 그리드.
데이터와 추론이 모두 사용자 기기 안에서 일어난다. (설계문서 §1)

> 현재 범위: **1단계 MVP** — 데스크톱(Tauri), 30분 블록 주간 뷰, 패턴 엔진 기반 고스트
> 자동완성, SQLite 로컬 저장. LLM·동기화·모바일은 제외(설계문서 §11).

## 스택

| 영역 | 선택 |
|------|------|
| 앱 셸 | Tauri 2.0 |
| 프론트 | React 19 + TypeScript + Vite |
| 코어/저장 | Rust + SQLite (rusqlite, bundled) |

## 실행

사전 요구: Node 18+, Rust 툴체인(rustup), macOS는 Xcode Command Line Tools.

```bash
npm install
npm run tauri dev     # 개발 모드 (창 실행)
npm run tauri build   # 배포용 번들 (.app/.dmg)
```

프론트만 빠르게 보려면 `npm run dev` (Tauri 커맨드는 동작 안 함).

DB 파일은 OS 앱 데이터 디렉터리의 `schedule.db`에 생성된다
(macOS: `~/Library/Application Support/com.seungu.scheduleagent/`).

## 조작 (키맵, 설계문서 §5.2)

| 키 | 동작 |
|----|------|
| `↑` `↓` | 시간(블록) 이동 |
| `←` `→` | 고스트가 떠 있으면 후보 전환, 아니면 요일 이동 |
| `Tab` | 고스트 후보를 span 전체로 수락 → 다음 빈 칸으로 이동 |
| 타이핑 | 직접 입력(고스트 덮어쓰기) |
| `Enter` | 현재 칸 편집 |
| `Del` / `Backspace` | 일정 삭제 |
| `Esc` | 고스트 무시 |
| 더블클릭 | 칸 편집 |

상단 **하루 템플릿 적용** 버튼은 선택한 요일의 빈 칸을 평소 패턴으로 한 번에 채운다(§5.4).

## 구조 (설계문서 대응)

```
src/                      React 프론트
  App.tsx                 주간 그리드 + 키맵 + 고스트 UX (§5, §8.1)
  lib/api.ts              Tauri 커맨드 래퍼
  lib/time.ts             30분 블록 시간 모델 (§4)
  types.ts                DTO 타입

src-tauri/src/
  models.rs               데이터 모델 / DTO (§7)
  db.rs                   SQLite 스키마·정규화·통계 캐시 재생성 (§7)
  engine.rs               패턴 엔진: 최근성 가중 점수 (§6)
  commands.rs             Tauri 커맨드 (경계면)
  lib.rs                  앱 부트스트랩
```

### 핵심 설계 결정 반영

- **두 엔진 분리(§2):** 패턴 엔진(`engine.rs`)은 LLM 없이 결정적·즉각 동작. LLM 레이어는 2단계로 분리되어 현재 없음.
- **이벤트=원본, 통계=캐시(§7):** `events`만 진실. `cell_stats`/`duration_stats`는 `events`에서 언제든 재생성(`db::rebuild_stats`). 추천 점수는 "오늘" 기준 최근성에 의존하므로 매 조회 시 `events`에서 직접 계산한다.
- **점수 공식(§6.1):** `score(a) = Σ 0.5^(지난주수 / 4)`. 최상위 후보가 신뢰도 임계값(34%)·우세도(2등의 1.25배)·노이즈컷을 모두 통과할 때만 고스트 표시.
- **활동 정규화(§7.1):** 공백 제거 + 소문자화한 `norm_key`로 "팀 회의"/"팀회의"를 같은 활동 id로 묶는다.
- **30분 고정 블록(§4):** 하루 0~47 블록, 기본 07:00~23:00 표시 + "새벽 펼치기" 토글.

## 알려진 한계 / 다음 단계

- 줌(30분/60분) 토글, 색/카테고리 체계, 신뢰도 노출 방식 튜닝은 미구현(설계문서 §12).
- 2단계: LLM(Ollama) 자연어 파싱·요약·순서 패턴(`transition_stats`). 3단계: 모바일·동기화.
