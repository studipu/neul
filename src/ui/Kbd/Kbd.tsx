import type { ReactNode } from "react";
import "./Kbd.css";

export interface KbdProps {
  children: ReactNode;
}

/** A keyboard key chip, e.g. for shortcut hints. */
export function Kbd({ children }: KbdProps) {
  return <kbd className="ds-kbd">{children}</kbd>;
}
