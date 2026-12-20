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
  return (
    <div
      className={"ds-event" + (className ? " " + className : "")}
      style={{ ...colorVar, ...style }}
      {...rest}
    >
      {important && (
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
      <span className="ds-event__label">{label}</span>
    </div>
  );
}
