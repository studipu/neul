import type { CSSProperties, HTMLAttributes } from "react";
import "./EventBlock.css";

export interface EventBlockProps
  extends Omit<HTMLAttributes<HTMLDivElement>, "color"> {
  /** Text shown inside the block. */
  label: string;
  /** Fill color; falls back to the default event color token. */
  color?: string | null;
}

/** A confirmed schedule entry. Positioning (top/height) is supplied by the
   caller via `style`; the fill color comes from `color`.

   The color is exposed as the `--ds-event-color` custom property rather than a
   hard background, so the stylesheet can render it at full saturation in the
   dark theme and as a calm tint in the light theme. */
export function EventBlock({
  label,
  color,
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
      <span className="ds-event__label">{label}</span>
    </div>
  );
}
