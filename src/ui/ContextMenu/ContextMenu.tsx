import "./ContextMenu.css";

export interface ContextMenuItem {
  label: string;
  onClick: () => void;
  /** `danger` renders the item in the destructive color. */
  tone?: "default" | "danger";
}

export interface ContextMenuProps {
  /** Viewport coordinates (px) of the menu's top-left corner. */
  x: number;
  y: number;
  /** Optional heading shown above the items. */
  title?: string;
  items: ContextMenuItem[];
}

/** A floating menu anchored at viewport coordinates — e.g. a right-click menu.
   The caller owns open/close; this component only renders and positions. */
export function ContextMenu({ x, y, title, items }: ContextMenuProps) {
  return (
    <div
      className="ds-ctxmenu"
      style={{ left: x, top: y }}
      onClick={(e) => e.stopPropagation()}
    >
      {title && <div className="ds-ctxmenu__title">{title}</div>}
      {items.map((item, i) => (
        <button
          key={i}
          type="button"
          className={
            "ds-ctxmenu__item" +
            (item.tone === "danger" ? " ds-ctxmenu__item--danger" : "")
          }
          onClick={item.onClick}
        >
          {item.label}
        </button>
      ))}
    </div>
  );
}
