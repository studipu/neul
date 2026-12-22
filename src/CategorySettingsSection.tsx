// 설정 > 카테고리: 이름·색 바꾸기, 추가, 삭제.
// 카테고리는 활동(같은 이름의 일정 묶음)에 붙는다. 일정 우클릭 메뉴에서 고른다.

import { useEffect, useState } from "react";
import * as api from "./lib/api";
import { colorName, PALETTE, shownColor } from "./lib/palette";
import type { CategoryDto } from "./types";

export function CategorySettingsSection({ onChanged }: { onChanged?: () => void }) {
  const [cats, setCats] = useState<CategoryDto[] | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [paletteFor, setPaletteFor] = useState<string | null>(null);
  const [confirmDel, setConfirmDel] = useState<string | null>(null);
  const [newName, setNewName] = useState("");

  const load = () =>
    api
      .listCategories()
      .then(setCats)
      .catch((e) => setErr(String(e)));

  useEffect(() => {
    load();
  }, []);

  const run = async (f: () => Promise<unknown>) => {
    setErr(null);
    try {
      await f();
      onChanged?.();
    } catch (e) {
      setErr(String(e));
    }
    await load();
  };

  const rename = (c: CategoryDto, name: string) => {
    if (name.trim() === c.name) return;
    run(() => api.saveCategory({ id: c.id, name, color: c.color }));
  };

  const recolor = (c: CategoryDto, color: string) => {
    setPaletteFor(null);
    if (color !== c.color) run(() => api.saveCategory({ id: c.id, name: c.name, color }));
  };

  const add = () => {
    const name = newName.trim();
    if (!name) return;
    // 아직 안 쓴 팔레트 색부터 고른다.
    const used = new Set((cats ?? []).map((c) => c.color.toLowerCase()));
    const color = (PALETTE.find((p) => !used.has(p.color)) ?? PALETTE[0]).color;
    setNewName("");
    run(() => api.saveCategory({ name, color }));
  };

  return (
    <section className="settings-section">
      <div className="settings-title">카테고리</div>
      <p className="llm-help">
        일정을 우클릭해 카테고리를 고르면 같은 이름의 일정이 모두 그 색으로 보입니다.
      </p>
      {cats === null && !err && <div className="llm-help">불러오는 중…</div>}
      <ul className="cat-list">
        {(cats ?? []).map((c) => (
          <li key={c.id} className="cat-row">
            <div className="cat-row__main">
              <button
                type="button"
                className="cat-swatch"
                style={{ background: shownColor(c.color) }}
                aria-label={`${c.name} 색 바꾸기 (지금: ${colorName(c.color)})`}
                aria-expanded={paletteFor === c.id}
                onClick={() => setPaletteFor((v) => (v === c.id ? null : c.id))}
              />
              <input
                className="cat-name"
                defaultValue={c.name}
                key={c.name /* 저장 실패 시 원래 이름으로 되돌린다 */}
                maxLength={20}
                aria-label="카테고리 이름"
                onBlur={(e) => rename(c, e.currentTarget.value)}
                onKeyDown={(e) => {
                  e.stopPropagation();
                  if (e.key === "Enter") e.currentTarget.blur();
                }}
              />
              {confirmDel === c.id ? (
                <>
                  <button
                    type="button"
                    className="cat-del cat-del--confirm"
                    onClick={() => {
                      setConfirmDel(null);
                      run(() => api.deleteCategory(c.id));
                    }}
                  >
                    삭제
                  </button>
                  <button type="button" className="cat-del" onClick={() => setConfirmDel(null)}>
                    취소
                  </button>
                </>
              ) : (
                <button
                  type="button"
                  className="cat-del"
                  aria-label={`${c.name} 삭제`}
                  onClick={() => setConfirmDel(c.id)}
                >
                  ✕
                </button>
              )}
            </div>
            {confirmDel === c.id && (
              <div className="llm-help">
                일정은 지워지지 않고, 이 카테고리였던 일정은 원래 색으로 돌아갑니다.
              </div>
            )}
            {paletteFor === c.id && (
              <div className="cat-palette">
                {PALETTE.map((p) => (
                  <button
                    key={p.color}
                    type="button"
                    className={"ev-swatch ev-swatch--btn" + (p.color === c.color ? " is-on" : "")}
                    style={{ background: p.shown }}
                    title={p.name}
                    aria-label={`색: ${p.name}`}
                    onClick={() => recolor(c, p.color)}
                  />
                ))}
              </div>
            )}
          </li>
        ))}
      </ul>
      <div className="cat-add">
        <input
          className="cat-name"
          placeholder="새 카테고리 이름"
          value={newName}
          maxLength={20}
          onChange={(e) => setNewName(e.currentTarget.value)}
          onKeyDown={(e) => {
            e.stopPropagation();
            if (e.key === "Enter") add();
          }}
        />
        <button type="button" className="seg-btn cat-add__btn" onClick={add} disabled={!newName.trim()}>
          추가
        </button>
      </div>
      {err && <div className="llm-msg llm-msg--err">{err}</div>}
    </section>
  );
}
