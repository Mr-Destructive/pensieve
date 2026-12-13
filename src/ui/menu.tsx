import { useEffect, useSyncExternalStore } from "react";
import { Icon, type IconName } from "./icons";

/** Context menus: right-click, long-press, or the "…" button. */

export type MenuEntry =
  | { label: string; icon?: IconName; onSelect: () => void; danger?: boolean; disabled?: boolean }
  | "separator"
  | { heading: string };

type State = { x: number; y: number; items: MenuEntry[] } | null;

let state: State = null;
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((l) => l());

export function openMenu(at: { x: number; y: number } | DOMRect, items: MenuEntry[]) {
  const point = "width" in at ? { x: at.left, y: at.bottom + 4 } : at;
  state = { ...point, items };
  emit();
}

export const closeMenu = () => {
  state = null;
  emit();
};

/** Long-press for touch, right-click for mouse. */
export function contextMenuProps(items: () => MenuEntry[]) {
  let timer: number | undefined;
  let start = { x: 0, y: 0 };
  return {
    onContextMenu: (e: React.MouseEvent) => {
      e.preventDefault();
      openMenu({ x: e.clientX, y: e.clientY }, items());
    },
    onTouchStart: (e: React.TouchEvent) => {
      const t = e.touches[0];
      start = { x: t.clientX, y: t.clientY };
      timer = window.setTimeout(() => {
        navigator.vibrate?.(10);
        openMenu(start, items());
      }, 500);
    },
    onTouchMove: (e: React.TouchEvent) => {
      const t = e.touches[0];
      if (Math.hypot(t.clientX - start.x, t.clientY - start.y) > 10) window.clearTimeout(timer);
    },
    onTouchEnd: () => window.clearTimeout(timer),
  };
}

export function MenuHost() {
  const current = useSyncExternalStore(
    (l) => (listeners.add(l), () => listeners.delete(l)),
    () => state,
  );
  useEffect(() => {
    if (!current) return;
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && closeMenu();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [current]);
  if (!current) return null;

  const width = 220;
  const height = current.items.length * 38 + 12;
  const left = Math.max(8, Math.min(current.x, window.innerWidth - width - 8));
  const top = Math.max(8, Math.min(current.y, window.innerHeight - height - 8));

  return (
    <div className="menu-scrim" onMouseDown={closeMenu} onTouchStart={closeMenu} onContextMenu={(e) => (e.preventDefault(), closeMenu())}>
      <div className="menu" role="menu" style={{ left, top, width }} onMouseDown={(e) => e.stopPropagation()} onTouchStart={(e) => e.stopPropagation()}>
        {current.items.map((item, i) =>
          item === "separator" ? (
            <div key={i} className="menu-sep" />
          ) : "heading" in item ? (
            <div key={i} className="menu-heading">
              {item.heading}
            </div>
          ) : (
            <button
              key={i}
              type="button"
              role="menuitem"
              disabled={item.disabled}
              className={`menu-item ${item.danger ? "is-danger" : ""}`}
              onClick={() => {
                closeMenu();
                item.onSelect();
              }}
            >
              {item.icon && <Icon name={item.icon} size={16} />}
              {item.label}
            </button>
          ),
        )}
      </div>
    </div>
  );
}
