// Tauri 커맨드 권한 정합성 검사.
// - lib.rs 의 generate_handler! 목록 == build.rs 의 AppManifest 목록
// - capabilities 의 allow-* 는 모두 등록된 커맨드
// - 메인 창 / 위젯 창이 실제로 부르는 커맨드는 그 창의 capability 에 있다
// 어긋나면 해당 기능이 런타임에 "not allowed" 로 막히므로 커밋 전에 잡는다.
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";

const root = new URL("..", import.meta.url).pathname;
const read = (p) => readFileSync(join(root, p), "utf8");
const errors = [];
const toPerm = (c) => "allow-" + c.replaceAll("_", "-");

// 1. Rust: 등록·핸들러
const manifest = [...read("src-tauri/build.rs").matchAll(/^\s*"([a-z_]+)",$/gm)].map((m) => m[1]);
const handlerBlock = read("src-tauri/src/lib.rs").match(/generate_handler!\[([\s\S]*?)\]/)[1];
const handlers = [...handlerBlock.matchAll(/(?:\w+::)?(\w+),/g)].map((m) => m[1]);
for (const h of handlers) if (!manifest.includes(h)) errors.push(`build.rs 에 없는 커맨드: ${h}`);
for (const m of manifest) if (!handlers.includes(m)) errors.push(`핸들러에 없는 커맨드: ${m}`);

// 2. capabilities
const caps = {};
for (const f of readdirSync(join(root, "src-tauri/capabilities"))) {
  const c = JSON.parse(read(`src-tauri/capabilities/${f}`));
  for (const w of c.windows) caps[w] = new Set(c.permissions.filter((p) => typeof p === "string"));
  for (const p of c.permissions)
    if (typeof p === "string" && p.startsWith("allow-") && !manifest.some((m) => toPerm(m) === p))
      errors.push(`${f}: 등록되지 않은 커맨드 권한 ${p}`);
}

// 3. 프론트: api.ts 함수 → 커맨드
const api = read("src/lib/api.ts");
const fnToCmd = {};
for (const m of api.matchAll(/export (?:async )?function (\w+)[\s\S]*?invoke(?:<[^>]*>)?\("([a-z_]+)"/g)) fnToCmd[m[1]] = m[2];

function walk(dir) {
  return readdirSync(join(root, dir)).flatMap((f) => {
    const p = `${dir}/${f}`;
    return statSync(join(root, p)).isDirectory() ? walk(p) : /\.tsx?$/.test(f) ? [p] : [];
  });
}
/** 파일에서 부르는 커맨드: 직접 invoke + api.ts 함수 호출. */
function commandsIn(file) {
  const src = read(file);
  const out = new Set([...src.matchAll(/invoke(?:<[^>]*>)?\("([a-z_]+)"/g)].map((m) => m[1]));
  if (file !== "src/lib/api.ts")
    for (const [fn, cmd] of Object.entries(fnToCmd))
      if (new RegExp(`\\b(?:api\\.)?${fn}\\(`).test(src)) out.add(cmd);
  return out;
}

// 위젯 창에서 실행되는 파일. 나머지는 모두 메인 창.
// 위젯 창에서만 쓰는 파일은 메인 창 검사에서 뺀다.
const widgetOnly = ["src/Widget.tsx", "src/WidgetQuickAdd.tsx"];
const widgetFiles = ["src/main.tsx", "src/Recovery.tsx", ...widgetOnly];
const widgetOnlyRender = { "src/Recovery.tsx": new Set() }; // 위젯은 Recovery 중 WidgetUnavailable 만 쓰고, 그건 커맨드를 부르지 않는다
const need = { main: new Set(), widget: new Set() };
for (const f of walk("src")) {
  const cmds = commandsIn(f);
  if (!widgetOnly.includes(f)) cmds.forEach((c) => need.main.add(c));
  if (widgetFiles.includes(f)) (widgetOnlyRender[f] ?? cmds).forEach((c) => need.widget.add(c));
}
for (const [win, cmds] of Object.entries(need))
  for (const c of cmds) if (!caps[win]?.has(toPerm(c))) errors.push(`${win} 창이 부르는데 권한 없음: ${c}`);

if (errors.length) {
  console.error("커맨드 권한 검사 실패:\n- " + errors.join("\n- "));
  process.exit(1);
}
console.log(
  `커맨드 권한 OK: 등록 ${manifest.length}개, 메인 ${need.main.size}개 사용, 위젯 ${need.widget.size}개 사용`,
);
