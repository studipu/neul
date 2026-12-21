import type { CSSProperties, HTMLAttributes } from "react";
import "./EventBlock.css";

export interface EventBlockProps
  extends Omit<HTMLAttributes<HTMLDivElement>, "color"> {
  /** Text shown inside the block. */
  label: string;
  /** Fill color; falls back to the default event color token. */
  color?: string | null;
  /** Show a star badge (marked important). */
  important?: boolean;
}

/** Must match `.ds-event__label`'s line-height. */
const LINE = 14;
const MAX_LINES = 3;

/** How many whole lines fit a block of this height, and the padding that is
   left. Lines are never cut in half: a sliver too low for one shows none. */
export function fitLabel(height: number): { lines: number; padding: number } {
  const lines = Math.min(MAX_LINES, Math.floor((height - 1) / LINE));
  return { lines, padding: Math.max(0, Math.min(2, (height - lines * LINE) / 2)) };
}

/** A confirmed schedule entry. Positioning (top/height) is supplied by the
   caller via `style`; the fill color comes from `color`.

   The color is exposed as the `--ds-event-color` custom property rather than a
   hard background, so the stylesheet can render it at full saturation in the
   dark theme and as a calm tint in the light theme. */
export function EventBlock({
  label,
  color,
  important,
  className,
  style,
  ...rest
}: EventBlockProps) {
  const colorVar = color
    ? ({ "--ds-event-color": color } as CSSProperties)
    : undefined;
  const fit = typeof style?.height === "number" ? fitLabel(style.height) : null;
  return (
    <div
      className={"ds-event" + (className ? " " + className : "")}
      style={{
        ...colorVar,
        ...(fit && { paddingTop: fit.padding, paddingBottom: fit.padding }),
        ...style,
      }}
      {...rest}
    >
      {important && fit?.lines !== 0 && (
        <svg
          className="ds-event__star"
          width="12"
          height="12"
          viewBox="0 0 24 24"
          fill="currentColor"
          aria-hidden="true"
        >
          <path d="M12 2.6l2.7 5.6 6.1.8-4.4 4.2 1.1 6-5.5-3-5.5 3 1.1-6L3.2 9l6.1-.8L12 2.6z" />
        </svg>
      )}
      {fit?.lines !== 0 && (
        <span
          className={"ds-event__label" + (fit?.lines === 1 ? " ds-event__label--one" : "")}
          style={fit ? { WebkitLineClamp: fit.lines } : undefined}
        >
          {label}
        </span>
      )}
    </div>
  );
}
