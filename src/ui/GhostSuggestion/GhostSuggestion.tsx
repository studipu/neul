import type { CSSProperties } from "react";
import "./GhostSuggestion.css";

export interface GhostSuggestionProps {
  /** Predicted label, rendered as faint preview text. */
  label: string;
  /** Confidence in 0..1; shown as a percentage. */
  confidence: number;
  /** Total number of candidates for this cell (for the dot indicator). */
  candCount?: number;
  /** Index of the currently shown candidate. */
  candIdx?: number;
  /** Positioning supplied by the caller (top/height). */
  style?: CSSProperties;
}

const MAX_DOTS = 5;

/** A faint inline preview of a predicted entry (Copilot-style ghost text),
   with a confidence readout and a dot indicator when multiple candidates exist. */
export function GhostSuggestion({
  label,
  confidence,
  candCount = 1,
  candIdx = 0,
  style,
}: GhostSuggestionProps) {
  // Too low for two lines: put the label and the confidence side by side.
  const low = typeof style?.height === "number" && style.height < 36;
  return (
    <div
      className={"ds-ghost" + (low ? " ds-ghost--low" : "")}
      style={style}
    >
      <span className="ds-ghost__label">{label}</span>
      <span className="ds-ghost__meta">
        {Math.round(confidence * 100)}%
        {candCount > 1 && (
          <span className="ds-ghost__dots">
            {Array.from({ length: Math.min(candCount, MAX_DOTS) }, (_, i) => (
              <span
                key={i}
                className={
                  "ds-ghost__dot" + (i === candIdx ? " ds-ghost__dot--on" : "")
                }
              >
                ●
              </span>
            ))}
          </span>
        )}
      </span>
    </div>
  );
}
