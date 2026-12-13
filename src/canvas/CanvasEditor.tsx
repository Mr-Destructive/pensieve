import { forwardRef, useCallback, useEffect, useImperativeHandle, useLayoutEffect, useRef, useState } from "react";
import {
  CaptureUpdateAction,
  Excalidraw,
  MainMenu,
  newElementWith,
  restoreElements,
  viewportCoordsToSceneCoords,
} from "@excalidraw/excalidraw";
import type { ExcalidrawElement } from "@excalidraw/excalidraw/element/types";
import type { AppState, BinaryFiles, ExcalidrawImperativeAPI } from "@excalidraw/excalidraw/types";
import type { JSONContent } from "@tiptap/core";
import { RichTextLayer, type Viewport } from "./RichTextLayer";
import { RICHTEXT_KIND, isRichTextElement, sameBlocks, type RichTextBlock } from "./richTextBlocks";
import { MIN_BLOCK_HEIGHT } from "../richtext/RichTextEditor";
import type { Scene } from "../lib/model";
import { navigate, notePath } from "../lib/router";
import type { Editor } from "@tiptap/core";
import { CARD_WIDTH, textBlock } from "../lib/canvasNote";
import { displayedBackground, prefersDarkText } from "../lib/color";
import { detectEmbed, normalizeUrl } from "../lib/embedProviders";
import { embedDoc } from "../editor/Embed";

/**
 * The infinite canvas: free-hand drawing, shapes, arrows -- and rich text
 * cards you can write in, for brain dumps that mix both.
 *
 * Rich text cards are ordinary Excalidraw rectangles tagged in `customData`,
 * with a DOM editor overlaid on top (see RichTextLayer). Excalidraw keeps
 * owning selection, dragging, undo and z-order; we only own the writing.
 */

const COMMIT_DEBOUNCE_MS = 300;
const SAVE_DEBOUNCE_MS = 600;

export type CanvasHandle = {
  addTextCard: (fromClipboard?: boolean) => void;
  /** Leave the text block being written in. */
  exitEdit: () => void;
  /** Set the canvas background (the stored colour; see lib/color). */
  setBackground: (stored: string) => void;
  /** The scene as it is right now, with pending card edits committed. */
  getScene: () => Scene | null;
};

type Props = {
  scene: Scene | null;
  onSave: (scene: Scene) => void;
  theme: "light" | "dark";
  readOnly?: boolean;
  /** Start with the pen selected (sketch mode). */
  startWithPen?: boolean;
  /** Excalidraw UI: hide library/menu clutter. */
  compact?: boolean;
  /** Start writing in this text block as soon as the canvas is ready. */
  autoEditId?: string | null;
  /** The editor of the text block being written in, or null. */
  onActiveEditor?: (editor: Editor | null) => void;
};

function sceneSignature(elements: readonly ExcalidrawElement[], files: BinaryFiles, background?: string): string {
  let out = (background ?? "") + "|" + Object.keys(files).length;
  for (const element of elements) out += `${element.id}:${element.version}|`;
  return out;
}

/**
 * Client point -> scene point, using the host's real on-screen position.
 * Excalidraw's own offsetLeft/offsetTop can lag behind when the layout
 * moves under it (the sidebar sliding away in zen), which would put clicks
 * in the wrong place.
 */
function clientToScene(host: HTMLElement | null, st: { scrollX: number; scrollY: number; zoom: { value: number } }, clientX: number, clientY: number) {
  const r = host?.getBoundingClientRect() ?? { left: 0, top: 0 };
  return { x: (clientX - r.left) / st.zoom.value - st.scrollX, y: (clientY - r.top) / st.zoom.value - st.scrollY };
}

export const CanvasEditor = forwardRef<CanvasHandle, Props>(function CanvasEditor(
  { scene, onSave, theme, readOnly, startWithPen, compact, autoEditId, onActiveEditor },
  ref,
) {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const apiRef = useRef<ExcalidrawImperativeAPI | null>(null);

  const [blocks, setBlocks] = useState<RichTextBlock[]>([]);
  const [viewport, setViewport] = useState<Viewport | null>(null);
  const [hostRect, setHostRect] = useState<DOMRect | null>(null);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [selectedRtId, setSelectedRtId] = useState<string | null>(null);
  const [background, setBackgroundState] = useState(scene?.background ?? "#ffffff");
  const lastBgRef = useRef<string | null>(null);
  const [focusAt, setFocusAt] = useState<{ id: string; x: number; y: number } | null>(null);
  const activeEditorCb = useRef(onActiveEditor);
  activeEditorCb.current = onActiveEditor;

  const blocksRef = useRef<RichTextBlock[]>([]);
  const viewportRef = useRef<Viewport | null>(null);
  const activeRef = useRef<string | null>(null);
  const selectedRtIdRef = useRef<string | null>(null);
  const seedsRef = useRef<Map<string, string>>(new Map());
  const seenIdsRef = useRef<Set<string>>(new Set());
  const pendingRef = useRef<Map<string, JSONContent>>(new Map());
  const timersRef = useRef<Map<string, number>>(new Map());
  const saveTimerRef = useRef<number | undefined>(undefined);
  const lastSignatureRef = useRef<string | null>(null);
  const scheduledSignatureRef = useRef<string | null>(null);
  const onSaveRef = useRef(onSave);
  onSaveRef.current = onSave;

  // Read once: Excalidraw owns the scene after mount.
  const [initialData] = useState(() => ({
    elements: restoreElements((scene?.elements ?? []) as ExcalidrawElement[], null),
    files: (scene?.files ?? {}) as BinaryFiles,
    appState: {
      // Always a light colour: Excalidraw renders dark mode by inverting the
      // canvas, so a dark background here would come out light grey.
      viewBackgroundColor: scene?.background ?? "#ffffff",
      currentItemRoughness: 1,
    } as Partial<AppState>,
  }));

  /**
   * Open a note the way you'd open a page: zoom 100%, the top of the writing
   * just below the tool bars, horizontally centred. (Excalidraw's own
   * scrollToContent centres everything, which for a long text shows its
   * middle.)
   */
  const placeView = useCallback((api: ExcalidrawImperativeAPI) => {
    const els = api.getSceneElements();
    const st = api.getAppState();
    if (!els.length) return;
    const width = st.width;
    const narrow = width < 860;
    // Fit the main text block to a phone screen (pinch to zoom in); a
    // desktop always opens at 100%.
    const blocks = els.filter((e) => isRichTextElement(e)).sort((x, y) => x.y - y.y || x.x - y.x);
    const focus = blocks[0] ?? null;
    const zoom = narrow && focus ? Math.max(0.5, Math.min(1, (width - 16) / focus.width)) : 1;
    const minX = focus ? focus.x : Math.min(...els.map((e) => e.x));
    const maxX = focus ? focus.x + focus.width : Math.max(...els.map((e) => e.x + e.width));
    const minY = Math.min(...els.map((e) => e.y));
    const viewW = width / zoom;
    const scrollX = maxX - minX + 48 / zoom <= viewW ? viewW / 2 - (minX + maxX) / 2 : 8 / zoom - minX;
    const scrollY = (narrow ? 72 : 132) / zoom - minY;
    api.updateScene({ appState: { scrollX, scrollY, zoom: { value: zoom as never } }, captureUpdate: CaptureUpdateAction.NEVER });
  }, []);

  /* ------------------------------------------------------------------ save */

  /**
   * The last scene Excalidraw reported. Saves read this, never the live API:
   * a save that fires as the note closes (navigating away right after an
   * edit) runs after Excalidraw has been torn down, when the API would
   * report an empty scene -- and saving that would wipe the note.
   */
  const latestRef = useRef<{ elements: readonly ExcalidrawElement[]; files: BinaryFiles; background?: string } | null>(null);

  const saveNow = useCallback(() => {
    window.clearTimeout(saveTimerRef.current);
    saveTimerRef.current = undefined;
    const snapshot = latestRef.current;
    if (!snapshot || readOnly) return;
    const elements = snapshot.elements.filter((e) => !e.isDeleted);
    const { files, background } = snapshot;
    const signature = sceneSignature(elements, files, background);
    if (signature === lastSignatureRef.current) return;
    lastSignatureRef.current = signature;
    // Only keep files still referenced by an image element.
    const used = new Set(elements.map((e) => (e as { fileId?: string }).fileId).filter(Boolean));
    const keptFiles: Record<string, unknown> = {};
    for (const [id, file] of Object.entries(files)) if (used.has(id)) keptFiles[id] = file;
    onSaveRef.current({ elements: elements as unknown[], files: keptFiles, background });
  }, [readOnly]);

  useEffect(
    () => () => {
      // Unmount (switching notes): never lose the last edit.
      if (saveTimerRef.current !== undefined) saveNow();
    },
    [saveNow],
  );

  // Tab hidden or closing: commit what's being typed and save right away,
  // rather than after the debounce (which may never run). The canvas is
  // still alive here, so reading the live scene is safe.
  //
  // Both listeners are stable wrappers: registering `flushRef.current`
  // directly would leak it (the ref is reassigned every render, so removal
  // would miss), and a leaked flush from a note you already left would read
  // its dead canvas as empty on tab close -- and save that over the note.
  const flushRef = useRef<() => void>(() => {});
  const aliveRef = useRef(true);
  useEffect(() => {
    aliveRef.current = true;
    const onHide = () => {
      if (document.visibilityState === "hidden" || !document.hasFocus()) flushRef.current();
    };
    const onPageHide = () => flushRef.current();
    document.addEventListener("visibilitychange", onHide);
    window.addEventListener("pagehide", onPageHide);
    return () => {
      aliveRef.current = false;
      document.removeEventListener("visibilitychange", onHide);
      window.removeEventListener("pagehide", onPageHide);
    };
  }, []);

  /* ----------------------------------------------------------------- scene */

  const commitBlock = useCallback((id: string, json: JSONContent) => {
    const api = apiRef.current;
    if (!api) return;
    const elements = api.getSceneElements();
    const index = elements.findIndex((element) => element.id === id);
    if (index < 0) return;
    const element = elements[index];
    const current = (element.customData as Record<string, unknown> | undefined)?.doc;
    if (JSON.stringify(current ?? null) === JSON.stringify(json)) return;
    const next = elements.slice();
    next[index] = newElementWith(element, { customData: { ...(element.customData ?? {}), kind: RICHTEXT_KIND, doc: json } });
    api.updateScene({ elements: next, captureUpdate: CaptureUpdateAction.NEVER });
  }, []);

  const setBlockHeight = useCallback((id: string, height: number) => {
    const api = apiRef.current;
    if (!api) return;
    const elements = api.getSceneElements();
    const index = elements.findIndex((element) => element.id === id);
    if (index < 0 || Math.abs(elements[index].height - height) < 0.5) return;
    const next = elements.slice();
    next[index] = newElementWith(elements[index], { height });
    api.updateScene({ elements: next, captureUpdate: CaptureUpdateAction.NEVER });
  }, []);

  const syncViewport = useCallback((appState: AppState) => {
    if (!appState.zoom) return;
    const next: Viewport = {
      scrollX: appState.scrollX ?? 0,
      scrollY: appState.scrollY ?? 0,
      zoom: appState.zoom,
      offsetLeft: appState.offsetLeft ?? 0,
      offsetTop: appState.offsetTop ?? 0,
    };
    viewportRef.current = next;
    setViewport((prev) =>
      prev &&
      prev.scrollX === next.scrollX &&
      prev.scrollY === next.scrollY &&
      prev.zoom.value === next.zoom.value &&
      prev.offsetLeft === next.offsetLeft &&
      prev.offsetTop === next.offsetTop
        ? prev
        : next,
    );
  }, []);

  const flushBlock = useCallback(
    (id: string) => {
      const timer = timersRef.current.get(id);
      if (timer !== undefined) {
        clearTimeout(timer);
        timersRef.current.delete(id);
      }
      const pending = pendingRef.current.get(id);
      if (!pending) return;
      pendingRef.current.delete(id);
      commitBlock(id, pending);
    },
    [commitBlock],
  );

  const handleContentChange = useCallback(
    (id: string, json: JSONContent) => {
      pendingRef.current.set(id, json);
      const existing = timersRef.current.get(id);
      if (existing !== undefined) clearTimeout(existing);
      timersRef.current.set(id, window.setTimeout(() => flushBlock(id), COMMIT_DEBOUNCE_MS));
    },
    [flushBlock],
  );

  flushRef.current = () => {
    if (!aliveRef.current) return;
    for (const id of [...pendingRef.current.keys()]) flushBlock(id);
    const api = apiRef.current;
    if (api) {
      const elements = api.getSceneElements();
      // A canvas that reports nothing while we last saw content is being torn
      // down, not emptied by the user: keep the last good snapshot.
      const lost = elements.length === 0 && (latestRef.current?.elements.some((e) => !e.isDeleted) ?? false);
      if (!lost) latestRef.current = { elements, files: api.getFiles(), background: api.getAppState().viewBackgroundColor };
    }
    saveNow();
  };

  const handleSceneChange = useCallback(
    (elements: readonly ExcalidrawElement[], appState: AppState, files: BinaryFiles) => {
      const rich: RichTextBlock[] = [];
      let selected: string | null = null;
      for (const element of elements) {
        if (element.isDeleted || !isRichTextElement(element)) continue;
        const data = element.customData as Record<string, unknown> | undefined;
        rich.push({
          id: element.id,
          x: element.x,
          y: element.y,
          width: Math.max(element.width, 1),
          height: Math.max(element.height, 1),
          doc: (data?.doc as JSONContent | undefined) ?? null,
        });
        if (appState.selectedElementIds?.[element.id]) selected = element.id;
      }

      blocksRef.current = rich;
      setSelectedRtId((prev) => (prev === selected ? prev : selected));
      setBlocks((prev) => (sameBlocks(prev, rich) ? prev : rich));
      for (const block of rich) seenIdsRef.current.add(block.id);

      latestRef.current = { elements, files, background: appState.viewBackgroundColor };
      // Text blocks are filled with the canvas colour so they read as text
      // written straight on the canvas. When the background changes (our
      // picker or Excalidraw's own menu), repaint them to match.
      const bg = appState.viewBackgroundColor;
      if (bg !== lastBgRef.current) {
        lastBgRef.current = bg;
        setBackgroundState(bg);
        if (elements.some((e) => !e.isDeleted && isRichTextElement(e) && e.backgroundColor !== bg)) {
          requestAnimationFrame(() => {
            const api = apiRef.current;
            if (!api) return;
            const next = api
              .getSceneElements()
              .map((e) => (isRichTextElement(e) && e.backgroundColor !== bg ? newElementWith(e, { backgroundColor: bg, strokeColor: "transparent" }) : e));
            api.updateScene({ elements: next, captureUpdate: CaptureUpdateAction.NEVER });
          });
        }
      }
      const signature = sceneSignature(elements.filter((e) => !e.isDeleted), files, appState.viewBackgroundColor);
      if (lastSignatureRef.current === null) {
        lastSignatureRef.current = signature; // first report is the loaded scene
      } else if (signature !== lastSignatureRef.current && !readOnly && signature !== scheduledSignatureRef.current) {
        // Restart the countdown only when the content changed again; pans,
        // zooms and layout moves report too and must not keep pushing the
        // save back.
        scheduledSignatureRef.current = signature;
        window.clearTimeout(saveTimerRef.current);
        saveTimerRef.current = window.setTimeout(saveNow, SAVE_DEBOUNCE_MS);
      }

      const retired = (id: string) => seenIdsRef.current.has(id) && !rich.some((block) => block.id === id);
      if (activeRef.current && retired(activeRef.current)) {
        activeRef.current = null;
        setActiveId(null);
      }
      for (const id of [...seedsRef.current.keys()]) if (retired(id)) seedsRef.current.delete(id);

      if (rich.length > 0) syncViewport(appState);
    },
    [readOnly, saveNow, syncViewport],
  );

  /* ------------------------------------------------------------ edit state */

  const enterEdit = useCallback(
    (id: string, at?: { x: number; y: number }) => {
      if (activeRef.current === id || readOnly) return;
      setFocusAt(at ? { id, ...at } : null);
      activeRef.current = id;
      setActiveId(id);
      // No selection frame around the page you're writing on.
      requestAnimationFrame(() =>
        apiRef.current?.updateScene({ appState: { selectedElementIds: {} }, captureUpdate: CaptureUpdateAction.NEVER }),
      );
    },
    [readOnly],
  );

  const exitEdit = useCallback(() => {
    const id = activeRef.current;
    if (!id) return;
    flushBlock(id);
    activeRef.current = null;
    setActiveId(null);
    activeEditorCb.current?.(null);
  }, [flushBlock]);

  /** Keep the caret on screen while typing: pan the canvas like a page scrolls. */
  const keepCaretVisible = useCallback((rect: { top: number; bottom: number }) => {
    const api = apiRef.current;
    const host = hostRef.current?.getBoundingClientRect();
    if (!api || !host) return;
    const st = api.getAppState();
    const margin = 96;
    let dy = 0;
    if (rect.bottom > host.bottom - margin) dy = rect.bottom - (host.bottom - margin);
    else if (rect.top < host.top + margin) dy = rect.top - (host.top + margin);
    if (Math.abs(dy) < 1) return;
    api.updateScene({ appState: { scrollY: st.scrollY - dy / st.zoom.value }, captureUpdate: CaptureUpdateAction.NEVER });
  }, []);

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;

    const hitBlock = (clientX: number, clientY: number) => {
      const viewportState = viewportRef.current;
      if (!viewportState) return undefined;
      const scene = clientToScene(hostRef.current, viewportState, clientX, clientY);
      return [...blocksRef.current]
        .reverse()
        .find((b) => scene.x >= b.x && scene.x <= b.x + b.width && scene.y >= b.y && scene.y <= b.y + b.height);
    };

    // A click (no drag) on a text block with the selection tool starts
    // writing there, caret at the click. A drag still moves the block.
    let down: { x: number; y: number; t: number; id: string | undefined } | null = null;
    const onPointerDownCapture = (event: PointerEvent) => {
      if (activeRef.current || event.button !== 0) return (down = null);
      const tool = apiRef.current?.getAppState().activeTool.type;
      if (tool !== "selection") return (down = null);
      down = { x: event.clientX, y: event.clientY, t: Date.now(), id: hitBlock(event.clientX, event.clientY)?.id };
    };
    const onPointerUp = (event: PointerEvent) => {
      const start = down;
      down = null;
      if (!start?.id || activeRef.current) return;
      if (Math.hypot(event.clientX - start.x, event.clientY - start.y) > 5 || Date.now() - start.t > 600) return;
      if (event.shiftKey || event.metaKey || event.ctrlKey) return;
      // Links work like links even when the block isn't being edited (the
      // overlay ignores the pointer then, so hit-test the anchors by hand).
      const block = hostRef.current?.querySelector<HTMLElement>(`[data-rt-id="${CSS.escape(start.id)}"]`);
      const inside = (el: Element) => {
        const r = el.getBoundingClientRect();
        return event.clientX >= r.left && event.clientX <= r.right && event.clientY >= r.top && event.clientY <= r.bottom;
      };
      // Embed buttons (play) first, then links.
      const button = [...(block?.querySelectorAll<HTMLElement>("[data-embed-click]") ?? [])].find(inside);
      if (button) return void button.click();
      const link = [...(block?.querySelectorAll<HTMLAnchorElement>("a") ?? [])].find(inside);
      if (link?.dataset.wikiId) return navigate(notePath(link.dataset.wikiId));
      if (link?.href) return void window.open(link.href, "_blank", "noopener,noreferrer");
      enterEdit(start.id, { x: event.clientX, y: event.clientY });
    };

    // Double-click on empty canvas: a new text block right there (instead
    // of Excalidraw's plain text), so you can write anywhere on the canvas.
    const onDoubleClick = (event: MouseEvent) => {
      if (activeRef.current || readOnly) return;
      if (hitBlock(event.clientX, event.clientY)) return;
      const api = apiRef.current;
      if (!api || api.getAppState().activeTool.type !== "selection") return;
      // Leave double-click on drawn shapes to Excalidraw (it edits their label).
      const sceneAt = clientToScene(hostRef.current, api.getAppState(), event.clientX, event.clientY);
      const onShape = api.getSceneElements().some(
        (e) => sceneAt.x >= e.x && sceneAt.x <= e.x + e.width && sceneAt.y >= e.y && sceneAt.y <= e.y + e.height,
      );
      if (onShape) return;
      event.preventDefault();
      event.stopPropagation();
      createBlockRef.current?.(false, sceneAt);
    };

    const onPointerDown = (event: PointerEvent) => {
      if (!activeRef.current) return;
      const target = event.target as Element | null;
      if (target?.closest?.("[data-rt-block]")) return;
      exitEdit();
    };

    const onKeyDown = (event: KeyboardEvent) => {
      if (activeRef.current || event.key !== "Enter" || event.metaKey || event.ctrlKey || event.altKey) return;
      if (selectedRtIdRef.current) {
        event.preventDefault();
        event.stopPropagation();
        enterEdit(selectedRtIdRef.current);
      }
    };

    // Paste a link onto the canvas (not into a text block): it lands as an
    // embed card where the pointer is, instead of Excalidraw's plain text.
    let pointer: { x: number; y: number } | null = null;
    const onPointerMove = (event: PointerEvent) => {
      pointer = { x: event.clientX, y: event.clientY };
    };
    const onPaste = (event: ClipboardEvent) => {
      if (activeRef.current || readOnly) return;
      const target = event.target as HTMLElement | null;
      if (target && (target.closest("input, textarea, [contenteditable=true], .modal, .dialog") || (target !== document.body && !host.contains(target)))) return;
      if (event.clipboardData?.files.length) return;
      const text = event.clipboardData?.getData("text/plain")?.trim() ?? "";
      if (!/^https?:\/\/\S+$/i.test(text)) return;
      const url = normalizeUrl(text);
      const api = apiRef.current;
      if (!url || !api) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      const kind = detectEmbed(url).kind;
      const width = kind === "video" || kind === "player" ? 560 : 460;
      const rect = host.getBoundingClientRect();
      const at = pointer && pointer.x >= rect.left && pointer.x <= rect.right && pointer.y >= rect.top && pointer.y <= rect.bottom ? pointer : null;
      const scenePoint = at ? clientToScene(host, api.getAppState(), at.x, at.y) : undefined;
      void createBlockRef.current?.(false, scenePoint, { doc: embedDoc(url) as JSONContent, width, edit: false });
    };

    host.addEventListener("pointermove", onPointerMove);
    window.addEventListener("paste", onPaste, true);
    host.addEventListener("dblclick", onDoubleClick, true);
    host.addEventListener("pointerdown", onPointerDownCapture, true);
    host.addEventListener("pointerup", onPointerUp);
    host.addEventListener("pointerdown", onPointerDown);
    host.addEventListener("keydown", onKeyDown);
    return () => {
      host.removeEventListener("pointermove", onPointerMove);
      window.removeEventListener("paste", onPaste, true);
      host.removeEventListener("dblclick", onDoubleClick, true);
      host.removeEventListener("pointerdown", onPointerDownCapture, true);
      host.removeEventListener("pointerup", onPointerUp);
      host.removeEventListener("pointerdown", onPointerDown);
      host.removeEventListener("keydown", onKeyDown);
    };
  }, [enterEdit, exitEdit, readOnly]);

  selectedRtIdRef.current = selectedRtId;

  useLayoutEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    let lastLeft: number | null = null;
    const measure = () => {
      const rect = host.getBoundingClientRect();
      // The canvas's left edge moved (the sidebar slid away or came back):
      // pan by the same amount so the writing stays put on screen.
      const api = apiRef.current;
      if (api && lastLeft !== null && Math.abs(rect.left - lastLeft) > 0.5) {
        const st = api.getAppState();
        api.updateScene({ appState: { scrollX: st.scrollX + (lastLeft - rect.left) / st.zoom.value }, captureUpdate: CaptureUpdateAction.NEVER });
        // ...and make Excalidraw re-read where its canvas is, or pen strokes
        // would land off by the distance the layout moved.
        api.refresh();
      }
      lastLeft = rect.left;
      setHostRect((prev) =>
        prev && prev.left === rect.left && prev.top === rect.top && prev.width === rect.width && prev.height === rect.height ? prev : rect,
      );
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(host);
    window.addEventListener("resize", measure);
    window.addEventListener("scroll", measure, true);
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", measure);
      window.removeEventListener("scroll", measure, true);
    };
  }, []);

  /* ------------------------------------------------------------- block ops */

  const createBlock = useCallback(
    async (fromClipboard: boolean, at?: { x: number; y: number }, opts: { doc?: JSONContent; width?: number; edit?: boolean } = {}) => {
      const api = apiRef.current;
      if (!api || readOnly) return;

      let seed: string | undefined;
      if (fromClipboard) {
        try {
          const text = await navigator.clipboard.readText();
          if (text?.trim()) seed = text;
        } catch {
          /* permission denied: empty block */
        }
      }

      const state = api.getAppState();
      const width = opts.width ?? Math.min(CARD_WIDTH, Math.max(240, (state.width / state.zoom.value) * 0.8));
      const height = MIN_BLOCK_HEIGHT;
      const centre =
        at ??
        (() => {
          const c = viewportCoordsToSceneCoords(
            { clientX: state.offsetLeft + state.width / 2, clientY: state.offsetTop + state.height / 2 },
            state,
          );
          return { x: c.x - width / 2, y: c.y - height / 2 };
        })();

      const skeleton = textBlock(opts.doc ?? null, Math.round(centre.x), Math.round(centre.y), width, height, state.viewBackgroundColor);
      const id = String(skeleton.id);
      if (seed) seedsRef.current.set(id, seed);
      const [element] = restoreElements([skeleton] as unknown as ExcalidrawElement[], api.getSceneElements());

      const seeded: RichTextBlock = { id, x: element.x, y: element.y, width, height, doc: opts.doc ?? null };
      if (!blocksRef.current.some((block) => block.id === id)) {
        blocksRef.current = [...blocksRef.current, seeded];
        setBlocks((prev) => (prev.some((block) => block.id === id) ? prev : [...prev, seeded]));
      }
      syncViewport(state);

      api.updateScene({
        elements: [...api.getSceneElements(), element],
        appState: { selectedElementIds: {} },
        captureUpdate: CaptureUpdateAction.IMMEDIATELY,
      });

      if (opts.edit === false) return;
      setFocusAt(null);
      activeRef.current = id;
      setActiveId(id);
    },
    [readOnly, syncViewport],
  );
  const createBlockRef = useRef(createBlock);
  createBlockRef.current = createBlock;

  useImperativeHandle(
    ref,
    () => ({
      addTextCard: (fromClipboard = false) => void createBlock(fromClipboard),
      exitEdit,
      setBackground: (stored: string) =>
        apiRef.current?.updateScene({ appState: { viewBackgroundColor: stored }, captureUpdate: CaptureUpdateAction.IMMEDIATELY }),
      getScene: () => {
        const api = apiRef.current;
        if (!api) return null;
        for (const id of [...pendingRef.current.keys()]) flushBlock(id);
        const elements = api.getSceneElements();
        const files = api.getFiles();
        const used = new Set(elements.map((e) => (e as { fileId?: string }).fileId).filter(Boolean));
        const keptFiles: Record<string, unknown> = {};
        for (const [id, file] of Object.entries(files)) if (used.has(id)) keptFiles[id] = file;
        return { elements: elements as unknown[], files: keptFiles, background: api.getAppState().viewBackgroundColor };
      },
    }),
    [createBlock, flushBlock, exitEdit],
  );

  return (
    <div
      className={`canvas-host ${prefersDarkText(displayedBackground(background, theme)) ? "ink-dark" : "ink-light"} ${activeId ? "is-writing" : ""}`}
      ref={hostRef}
    >
      <Excalidraw
        excalidrawAPI={(api) => {
          if (apiRef.current) return;
          apiRef.current = api;
          if (import.meta.env.DEV) (window as unknown as { __excalidraw?: unknown }).__excalidraw = api;
          requestAnimationFrame(() => {
            if (!compact) placeView(api);
            if (startWithPen) api.setActiveTool({ type: "freedraw" });
            if (autoEditId) {
              const el = api.getSceneElements().find((e) => e.id === autoEditId);
              if (el) {
                syncViewport(api.getAppState());
                activeRef.current = autoEditId;
                setActiveId(autoEditId);
              }
            }
          });
        }}
        initialData={initialData}
        onChange={handleSceneChange}
        viewModeEnabled={readOnly}
        theme={theme}
        UIOptions={{
          canvasActions: { loadScene: false, saveToActiveFile: false, export: compact ? false : { saveFileToDisk: true }, toggleTheme: false },
        }}
      >
        <MainMenu>
          <MainMenu.Item onSelect={() => void createBlockRef.current?.(false)} shortcut="Dbl-click">
            New text block
          </MainMenu.Item>
          <MainMenu.DefaultItems.SearchMenu />
          <MainMenu.Separator />
          <MainMenu.DefaultItems.SaveAsImage />
          {!compact && <MainMenu.DefaultItems.Export />}
          <MainMenu.Separator />
          <MainMenu.DefaultItems.Help />
          <MainMenu.DefaultItems.ChangeCanvasBackground />
        </MainMenu>
      </Excalidraw>
      <RichTextLayer
        blocks={blocks}
        viewport={viewport}
        hostRect={hostRect}
        activeId={activeId}
        seeds={seedsRef.current}
        onContentChange={handleContentChange}
        onHeightChange={setBlockHeight}
        onExit={exitEdit}
        focusAt={focusAt}
        onActive={(editor) => editor && activeEditorCb.current?.(editor)}
        onCaret={keepCaretVisible}
      />
    </div>
  );
});

export default CanvasEditor;
