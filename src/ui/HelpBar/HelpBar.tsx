import type { ReactNode } from "react";
import "./HelpBar.css";

export interface HelpBarProps {
  /** Hint content — typically a mix of text and `Kbd` chips. */
  children: ReactNode;
}

/** Muted footer strip for keyboard-shortcut hints. Compose `Kbd` chips inside. */
export function HelpBar({ children }: HelpBarProps) {
  return <footer className="ds-helpbar">{children}</footer>;
}
