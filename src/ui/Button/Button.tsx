import type { ButtonHTMLAttributes } from "react";
import "./Button.css";

export type ButtonVariant = "default" | "accent";

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  /** Visual emphasis. `accent` is the primary call-to-action. */
  variant?: ButtonVariant;
  /** Square icon-only button (pair with an aria-label/title). */
  icon?: boolean;
}

/** Standard control button. Use `variant="accent"` for the primary action in a group,
   or `icon` for a compact icon-only button. */
export function Button({
  variant = "default",
  icon = false,
  className,
  type = "button",
  ...rest
}: ButtonProps) {
  const cls = [
    "ds-btn",
    variant === "accent" && "ds-btn--accent",
    icon && "ds-btn--icon",
    className,
  ]
    .filter(Boolean)
    .join(" ");
  return <button type={type} className={cls} {...rest} />;
}
