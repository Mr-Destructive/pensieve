import { useSyncExternalStore } from "react";

/**
 * Zen: the sidebar goes away, the top bar and the drawing tools fade out
 * until you reach for them.
 *
 * - Focus mode (Ctrl/⌘ Shift F) turns it on until you turn it off.
 * - Zen while writing (on by default) turns it on whenever you're writing
 *   in a text block, and off shortly after you stop.
 * - While you type, even the formatting bar hides; moving the mouse
 *   brings it back (`html.typing`).
 *
 * Per tab, not synced. Classes on <html>: `focus-mode`, `zen`, `typing`.
 */
let focus = false;
let writing = false;
let zenWhileWriting = true;
let zen = false;
let exitTimer: number | undefined;
const listeners = new Set<() => void>();

function update() {
  const next = focus || (writing && zenWhileWriting);
  const root = document.documentElement;
  root.classList.toggle("focus-mode", focus);
  if (!next) root.classList.remove("typing");
  if (next !== zen) {
    zen = next;
    root.classList.toggle("zen", zen);
  }
  listeners.forEach((l) => l());
}

export function setFocusMode(next: boolean) {
  if (next === focus) return;
  focus = next;
  update();
}

export const toggleFocusMode = () => setFocusMode(!focus);

/** Called by the note view as you start/stop writing in a text block. */
export function setWriting(next: boolean) {
  window.clearTimeout(exitTimer);
  if (next) {
    if (!writing) {
      writing = true;
      update();
    }
    return;
  }
  // Leaving one block for another shouldn't make the sidebar flicker.
  exitTimer = window.setTimeout(() => {
    writing = false;
    update();
  }, 700);
}

export function setZenWhileWriting(on: boolean) {
  if (on === zenWhileWriting) return;
  zenWhileWriting = on;
  update();
}

if (typeof window !== "undefined") {
  window.addEventListener(
    "keydown",
    (e) => {
      if (!zen || e.metaKey || e.ctrlKey || e.altKey || e.key.length !== 1) return;
      document.documentElement.classList.add("typing");
    },
    true,
  );
  window.addEventListener(
    "mousemove",
    (e) => {
      if (Math.abs(e.movementX) + Math.abs(e.movementY) > 2) document.documentElement.classList.remove("typing");
    },
    { passive: true },
  );
}

export function useFocusMode(): boolean {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => focus,
  );
}

/** Focus mode, or writing with zen-while-writing on. */
export function useZen(): boolean {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => zen,
  );
}
