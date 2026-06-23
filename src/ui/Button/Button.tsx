import type { ButtonHTMLAttributes } from "react";
import "./Button.css";

export type ButtonVariant = "default" | "accent";

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  /** Visual emphasis. `accent` is the primary call-to-action. */
  variant?: ButtonVariant;
}

/** Standard control button. Use `variant="accent"` for the primary action in a group. */
export function Button({
  variant = "default",
  className,
  type = "button",
  ...rest
}: ButtonProps) {
  const cls = ["ds-btn", variant === "accent" && "ds-btn--accent", className]
    .filter(Boolean)
    .join(" ");
  return <button type={type} className={cls} {...rest} />;
}
