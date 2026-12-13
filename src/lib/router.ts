import { useSyncExternalStore } from "react";
import type { Note } from "./model";
import { store } from "./store";
import { resolveNoteRef } from "./links";

/** A ten-line router: the app has a handful of routes and no nesting. */

export type Route =
  | { name: "home" }
  | { name: "note"; id: string }
  | { name: "template"; id: string }
  | { name: "settings"; tab?: string };

export function parseRoute(pathname: string): Route {
  let m = /^\/n\/([^/]+)\/?$/.exec(pathname);
  if (m) return { name: "note", id: decodeURIComponent(m[1]) };
  m = /^\/t\/([^/]+)\/?$/.exec(pathname);
  if (m) return { name: "template", id: decodeURIComponent(m[1]) };
  m = /^\/settings(?:\/([^/]+))?\/?$/.exec(pathname);
  if (m) return { name: "settings", tab: m[1] };
  return { name: "home" };
}

const listeners = new Set<() => void>();
let current = typeof window !== "undefined" ? window.location.pathname : "/";

const emit = () => {
  current = window.location.pathname;
  for (const l of listeners) l();
};

if (typeof window !== "undefined") window.addEventListener("popstate", emit);

export function navigate(path: string, options: { replace?: boolean } = {}) {
  if (path === window.location.pathname) return;
  if (options.replace) window.history.replaceState(null, "", path);
  else window.history.pushState(null, "", path);
  emit();
}

/** A note's address: its readable slug when it has one, else its id. */
export const notePath = (id: string) => `/n/${encodeURIComponent(store.get<Note>(id)?.slug ?? id)}`;

/** The note id a route points at (the URL may hold a slug, an old slug or an id). */
export const routeNoteId = (route: Route): string | null => (route.name === "note" ? (resolveNoteRef(route.id)?.id ?? route.id) : null);

export function useRoute(): Route {
  const path = useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => current,
  );
  return parseRoute(path);
}

/** Id of the note on screen, if any (for "[[" to exclude self, etc.). */
export const currentNoteId = (): string | null => {
  return routeNoteId(parseRoute(window.location.pathname));
};
