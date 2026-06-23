import type { HTMLAttributes } from "react";
import "./EventBlock.css";

export interface EventBlockProps
  extends Omit<HTMLAttributes<HTMLDivElement>, "color"> {
  /** Text shown inside the block. */
  label: string;
  /** Fill color; falls back to the default event color token. */
  color?: string | null;
}

/** A confirmed schedule entry. Positioning (top/height) is supplied by the
   caller via `style`; the fill color comes from `color`. */
export function EventBlock({
  label,
  color,
  className,
  style,
  ...rest
}: EventBlockProps) {
  return (
    <div
      className={"ds-event" + (className ? " " + className : "")}
      style={{ background: color ?? "var(--ds-event-default)", ...style }}
      {...rest}
    >
      <span className="ds-event__label">{label}</span>
    </div>
  );
}
