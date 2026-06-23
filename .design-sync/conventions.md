# Schedule UI — conventions

A small, **dark-themed** React design system for a 30-minute-block weekly schedule
grid. Components are plain React; styling is driven entirely by **CSS custom-property
tokens** plus a few component **props**. There are no utility classes to learn.

## Setup & theming

- Load the system stylesheet **once** at the app root (it carries the design tokens
  in `:root` plus a base reset that sets the dark `body` background). Every component
  styles itself from those tokens — without the stylesheet, components render unstyled.
- **No provider/wrapper component is required.** The theme lives in CSS variables, not
  React context. The system ships **two themes**: the default is dark; a built-in **light**
  theme activates by setting `data-theme="light"` on an ancestor (e.g. `<html>`). To make a
  custom theme, override the `--ds-*` tokens on any ancestor — every component below picks
  them up.

## Styling idiom — tokens + props (NOT utility classes)

- **Theme via tokens.** Color, spacing, radius, and type come from `var(--ds-*)`. Use
  these same variables in your own layout glue so it matches the system. The full set:
  - Surfaces: `--ds-bg`, `--ds-panel`, `--ds-panel-2`
  - Lines: `--ds-line`, `--ds-line-strong`
  - Text: `--ds-text`, `--ds-muted`
  - Accent: `--ds-accent`, `--ds-accent-ink` (text on accent), `--ds-accent-soft`, `--ds-accent-faint`
  - Feedback: `--ds-danger`, `--ds-danger-soft`
  - Roles: `--ds-ghost`, `--ds-event-default`, `--ds-event-ink`
  - Radius: `--ds-radius-sm`, `--ds-radius`, `--ds-radius-lg`
  - Type: `--ds-font`, `--ds-font-sm`, `--ds-font-xs`
  - Metric: `--ds-row-h` (height of one 30-minute block)
- **Vary appearance via props, not classes.** `Button` takes `variant="default" | "accent"`;
  `ContextMenu` items take `tone="default" | "danger"`. Do not invent class names — there
  is no `bg-*`/`text-*` utility vocabulary in this system.
- **Positioned pieces.** `EventBlock`, `GhostSuggestion`, `DayColumn`, and `ScheduleBoard`
  are absolutely-positioned grid parts. Render `EventBlock`/`GhostSuggestion` inside a
  `position: relative` container and pass `top`/`height` via `style`; `ScheduleBoard` owns
  its own grid layout and just needs a sized (flex) parent.

## Components

`Button`, `Kbd`, `ContextMenu`, `Brand`, `WeekNav`, `EventBlock`, `GhostSuggestion`,
`HelpBar`, `ScheduleBoard`, `DayColumn`. State (selection, editing, ghost) lives with the
caller — `ScheduleBoard`/`DayColumn` are controlled: you pass data + callbacks, they render.

## Where the truth lives

- Read the shipped `styles.css` (and its `@import` closure) for the exact token values.
- Each component has a `<Name>.prompt.md` with its full props contract and JSDoc — read it
  before composing that component.

## Idiomatic snippet

```tsx
// A toolbar using the system: accent CTA + a token-styled container.
<div style={{ display: "flex", gap: 8, padding: 12, background: "var(--ds-panel)" }}>
  <Button onClick={prevWeek}>‹ 이전</Button>
  <Button variant="accent" onClick={applyTemplate}>하루 템플릿 적용</Button>
</div>
```
