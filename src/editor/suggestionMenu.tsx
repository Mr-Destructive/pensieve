import { createRoot, type Root } from "react-dom/client";
import type { SuggestionKeyDownProps, SuggestionProps } from "@tiptap/suggestion";

/**
 * A keyboard- and touch-friendly popup for Tiptap suggestions ("/" commands
 * and "[[" links). One small React root per open menu, positioned under the
 * caret and flipped above it when it would run off the bottom of the screen
 * (which on a phone is usually where the keyboard is).
 */

export type MenuItem = {
  id: string;
  label: string;
  hint?: string;
  icon?: string;
  section?: string;
};

type State<T extends MenuItem> = { items: T[]; index: number; rect: DOMRect | null; command: (item: T) => void; empty: string };

function Menu<T extends MenuItem>({ state, onHover }: { state: State<T>; onHover: (i: number) => void }) {
  const { items, index, rect, command, empty } = state;
  if (!rect) return null;
  const width = 300;
  const maxH = 320;
  const below = rect.bottom + 6;
  const vh = window.visualViewport?.height ?? window.innerHeight;
  const flip = below + Math.min(maxH, items.length * 44 + 16) > vh && rect.top > vh / 2;
  const left = Math.max(8, Math.min(rect.left, window.innerWidth - width - 8));
  let lastSection: string | undefined;
  return (
    <div
      className="suggest"
      role="listbox"
      style={{ left, width, maxHeight: maxH, ...(flip ? { bottom: window.innerHeight - rect.top + 6 } : { top: below }) }}
      onMouseDown={(e) => e.preventDefault()}
    >
      {items.length === 0 && <div className="suggest-empty">{empty}</div>}
      {items.map((item, i) => {
        const header = item.section && item.section !== lastSection ? item.section : null;
        lastSection = item.section;
        return (
          <div key={item.id}>
            {header && <div className="suggest-section">{header}</div>}
            <button
              type="button"
              role="option"
              aria-selected={i === index}
              className={`suggest-item ${i === index ? "is-active" : ""}`}
              ref={(el) => {
                if (el && i === index) el.scrollIntoView({ block: "nearest" });
              }}
              onMouseEnter={() => onHover(i)}
              onClick={() => command(item)}
            >
              {item.icon && <span className="suggest-icon">{item.icon}</span>}
              <span className="suggest-label">{item.label}</span>
              {item.hint && <span className="suggest-hint">{item.hint}</span>}
            </button>
          </div>
        );
      })}
    </div>
  );
}

export function suggestionRenderer<T extends MenuItem>(empty = "No matches") {
  return () => {
    let root: Root | null = null;
    let host: HTMLDivElement | null = null;
    let state: State<T> = { items: [], index: 0, rect: null, command: () => {}, empty };

    const render = () => root?.render(<Menu state={state} onHover={(i) => ((state = { ...state, index: i }), render())} />);

    const update = (props: SuggestionProps<T, T>) => {
      const index = Math.min(state.index, Math.max(0, props.items.length - 1));
      state = { items: props.items, index, rect: props.clientRect?.() ?? null, command: (item) => props.command(item), empty };
      render();
    };

    return {
      onStart(props: SuggestionProps<T, T>) {
        host = document.createElement("div");
        document.body.appendChild(host);
        root = createRoot(host);
        state = { ...state, index: 0 };
        update(props);
      },
      onUpdate: update,
      onKeyDown({ event }: SuggestionKeyDownProps) {
        const n = state.items.length;
        if (event.key === "ArrowDown") {
          state = { ...state, index: n ? (state.index + 1) % n : 0 };
          render();
          return true;
        }
        if (event.key === "ArrowUp") {
          state = { ...state, index: n ? (state.index - 1 + n) % n : 0 };
          render();
          return true;
        }
        if (event.key === "Enter" || event.key === "Tab") {
          const item = state.items[state.index];
          if (!item) return false;
          state.command(item);
          return true;
        }
        if (event.key === "Escape") {
          cleanup();
          return true;
        }
        return false;
      },
      onExit() {
        cleanup();
      },
    };

    function cleanup() {
      const r = root;
      const h = host;
      root = null;
      host = null;
      // Unmount after the current event: React forbids unmounting mid-render.
      queueMicrotask(() => {
        r?.unmount();
        h?.remove();
      });
    }
  };
}
