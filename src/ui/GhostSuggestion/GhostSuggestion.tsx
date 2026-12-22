import type { CSSProperties } from "react";
import { Kbd } from "../Kbd/Kbd";
import "./GhostSuggestion.css";

export interface GhostSuggestionProps {
  /** Predicted label, rendered as preview text where the event's own would be. */
  label: string;
  /** Total number of candidates for this cell (for the dot indicator). */
  candCount?: number;
  /** Index of the currently shown candidate. */
  candIdx?: number;
  /** Positioning supplied by the caller (top/height). */
  style?: CSSProperties;
}

const MAX_DOTS = 5;

/** An inline preview of a predicted entry (Copilot-style ghost text): the block
   it would become, the key that accepts it, and a dot per candidate. */
export function GhostSuggestion({
  label,
  candCount = 1,
  candIdx = 0,
  style,
}: GhostSuggestionProps) {
  // Too low for two lines: put the label and the key side by side.
  const low = typeof style?.height === "number" && style.height < 44;
  return (
    <div className={"ds-ghost" + (low ? " ds-ghost--low" : "")} style={style}>
      <span className="ds-ghost__label">{label}</span>
      <span className="ds-ghost__meta">
        {candCount > 1 && (
          <span className="ds-ghost__dots" aria-hidden="true">
            {Array.from({ length: Math.min(candCount, MAX_DOTS) }, (_, i) => (
              <span
                key={i}
                className={"ds-ghost__dot" + (i === candIdx ? " ds-ghost__dot--on" : "")}
              />
            ))}
          </span>
        )}
        <Kbd>Tab</Kbd>
      </span>
    </div>
  );
}
