# design-sync notes — Schedule UI

Repo-specific gotchas for future syncs. One bullet per gotcha.

## Build
- The design system lives in `src/ui/` (extracted from the Tauri app `src/App.tsx`). It is NOT a separate package — it's built in **library mode** via `npm run build:lib` (`vite.lib.config.ts` → `dist-ui/index.es.js` + `dist-ui/style.css`, then `tsc -p tsconfig.lib.json` for the `.d.ts` tree). Converter entry: `--entry ./dist-ui/index.es.js`, `--node-modules ./node_modules`.
- **Tokens must be imported from the barrel.** `src/ui/index.ts` imports `./tokens.css` first so the `:root` design tokens land in the lib bundle's `style.css`. Without that import the component CSS ships but the token *definitions* don't, and every design renders unstyled (`[TOKENS_MISSING]` for ~19 vars). Don't remove that import.
- `vite.lib.config.ts` sets `publicDir: false` so the app's `public/` assets (tauri.svg, vite.svg) don't leak into `dist-ui/`.

## Known render warns (triaged, expected)
- `[FONT_MISSING] "Apple SD Gothic Neo"` — **deliberate, not a defect.** The DS uses a pure system-font stack (`--ds-font: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "Helvetica Neue", "Apple SD Gothic Neo", "Noto Sans KR"`). There is no custom/brand webfont to ship; the design intends to render in the host OS's fonts. The DS pane renders with system fonts, which is correct. Do not chase this; do not substitute a font.

## Re-sync risks
- The DS is coupled to the host app's domain (schedule grid). `EventBlock`/`GhostSuggestion`/`ScheduleBoard` assume the 30-minute-block model. Previews compose them in sized containers because they are absolutely-positioned and render blank standalone (`DayColumn` especially).
- Build assumes Node 22 + Vite 7 + React 19. A React major bump may change the bundled `_vendor/` React.
