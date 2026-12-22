// 일정 우클릭 메뉴: 중요 표시, 카테고리(그 활동의 일정 전체에 적용), 색, 삭제.

import type { CategoryDto, EventDto } from "./types";
import { PALETTE, shownColor } from "./lib/palette";
import { StarIcon, TrashIcon } from "./icons";
import "./ui/ContextMenu/ContextMenu.css";
import "./EventMenu.css";

export interface EventMenuProps {
  x: number;
  y: number;
  event: EventDto;
  categories: CategoryDto[];
  onToggleImportant: () => void;
  onCategory: (categoryId: string | null) => void;
  onColor: (color: string) => void;
  onDelete: () => void;
  onManageCategories: () => void;
}

export function EventMenu({
  x,
  y,
  event,
  categories,
  onToggleImportant,
  onCategory,
  onColor,
  onDelete,
  onManageCategories,
}: EventMenuProps) {
  // 화면 아래·오른쪽 끝에서 열면 잘리지 않게 안쪽으로 당긴다(대략적인 크기 기준).
  const left = Math.min(x, window.innerWidth - 236);
  const top = Math.min(y, window.innerHeight - (220 + categories.length * 30));
  const current = event.category_id;

  return (
    <div
      className="ds-ctxmenu ev-menu"
      style={{ left: Math.max(4, left), top: Math.max(4, top) }}
      onClick={(e) => e.stopPropagation()}
      role="menu"
    >
      <div className="ds-ctxmenu__title">{event.label}</div>
      <button type="button" className="ds-ctxmenu__item" onClick={onToggleImportant}>
        <StarIcon filled={!event.important} size={14} />
        {event.important ? "중요 해제" : "중요 표시"}
      </button>

      <div className="ev-menu__sep" />
      <div className="ev-menu__cap" title={`'${event.label}' 일정 전체에 적용됩니다`}>
        카테고리 <span className="ev-menu__hint">· 같은 이름 일정 모두</span>
      </div>
      {categories.map((c) => (
        <button
          key={c.id}
          type="button"
          role="menuitemradio"
          aria-checked={current === c.id}
          className={"ds-ctxmenu__item ev-menu__cat" + (current === c.id ? " is-on" : "")}
          onClick={() => onCategory(current === c.id ? null : c.id)}
        >
          <span className="ev-swatch" style={{ background: shownColor(c.color) }} />
          {c.name}
          {current === c.id && <span className="ev-menu__check">✓</span>}
        </button>
      ))}
      {current && (
        <button
          type="button"
          className="ds-ctxmenu__item ev-menu__cat"
          onClick={() => onCategory(null)}
        >
          <span className="ev-swatch ev-swatch--none" />
          카테고리 없음
        </button>
      )}
      <button
        type="button"
        className="ds-ctxmenu__item ev-menu__manage"
        onClick={onManageCategories}
      >
        카테고리 관리…
      </button>

      {!current && (
        <>
          <div className="ev-menu__sep" />
          <div className="ev-menu__cap">색</div>
          <div className="ev-menu__palette">
            {PALETTE.map((p) => (
              <button
                key={p.color}
                type="button"
                className={
                  "ev-swatch ev-swatch--btn" +
                  (event.color?.toLowerCase() === p.color ? " is-on" : "")
                }
                style={{ background: p.shown }}
                title={p.name}
                aria-label={`색: ${p.name}`}
                onClick={() => onColor(p.color)}
              />
            ))}
          </div>
        </>
      )}

      <div className="ev-menu__sep" />
      <button
        type="button"
        className="ds-ctxmenu__item ds-ctxmenu__item--danger"
        onClick={onDelete}
      >
        <TrashIcon size={14} />
        삭제
      </button>
    </div>
  );
}
