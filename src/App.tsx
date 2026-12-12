import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import {
  CaptureUpdateAction,
  Excalidraw,
  newElementWith,
  restoreElements,
  viewportCoordsToSceneCoords,
} from "@excalidraw/excalidraw";
import type { ExcalidrawElement } from "@excalidraw/excalidraw/element/types";
import type { AppState, ExcalidrawImperativeAPI } from "@excalidraw/excalidraw/types";
import type { JSONContent } from "@tiptap/core";
import { RichTextLayer, type Viewport } from "./canvas/RichTextLayer";
import {
  RICHTEXT_KIND,
  isRichTextElement,
  newBlockId,
  sameBlocks,
  type RichTextBlock,
} from "./canvas/richTextBlocks";
import { MIN_BLOCK_HEIGHT, editorRegistry } from "./richtext/RichTextEditor";
import { toBase64 } from "./crypto/bytes";
import {
  computeWriteSecretHash,
  createEnvelope,
  DocumentCorruptError,
  encodePayload,
  openEnvelope,
  resealPayload,
  WrongPasswordError,
  type Envelope,
} from "./crypto/envelope";
import type { Bytes } from "./crypto/bytes";
import { ApiError, createDoc, readDoc, updateDoc } from "./lib/api";
import { fromPayload, toPayload } from "./lib/docStore";
import { DEFAULT_WORDS, cryptoRandomInt, randomSlug } from "./lib/slug";
import { DocGate } from "./ui/DocGate";

const BLOCK_WIDTH = 420;
const COMMIT_DEBOUNCE_MS = 300;
/** Long enough that a drag produces one save, short enough to feel saved. */
const SAVE_DEBOUNCE_MS = 1200;
/** How long the post-unlock baseline window stays open. Long enough for
 *  Excalidraw's first `onChange` to land, short enough that a real edit made
 *  straight after unlocking is still recorded. */
const LOADED_BASELINE_MS = 1000;

type Capability = "view" | "edit";

type Session = {
  slug: string;
  capability: Capability;
  /** Needed to re-encrypt on save; kept for the session only. */
  envelope: Envelope;
  contentKey: Bytes;
  writeSecret: Bytes | null;
  revision: number;
};

/** Read the slug out of `/d/{slug}` without a router. */
function slugFromLocation(pathname: string): string | null {
  const match = /^\/d\/([^/]+)\/?$/.exec(pathname);
  return match ? decodeURIComponent(match[1]) : null;
}

/** Turn a failure into something a person can act on. */
function describeError(error: unknown): string {
  if (error instanceof WrongPasswordError) return error.message;
  if (error instanceof DocumentCorruptError) return error.message;
  if (error instanceof ApiError) return error.message;
  if (error instanceof Error) return error.message;
  return "Something went wrong.";
}

/**
 * Identify a scene by element identity and version.
 *
 * Used to suppress writes that would change nothing. Comparing array
 * references is the cheap scheduling test, but it cannot tell "a new array
 * holding the same content" from a real edit -- and Excalidraw hands over a
 * fresh array when a document loads, which otherwise makes every reopen cost
 * a revision and collide with anyone editing at the same time.
 */
function sceneSignature(elements: readonly ExcalidrawElement[], background?: string): string {
  let out = background ?? "";
  for (const element of elements) out += `${element.id}:${element.version}|`;
  return out;
}

export default function App() {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const apiRef = useRef<ExcalidrawImperativeAPI | null>(null);

  const [blocks, setBlocks] = useState<RichTextBlock[]>([]);
  const [viewport, setViewport] = useState<Viewport | null>(null);
  const [hostRect, setHostRect] = useState<DOMRect | null>(null);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [selectedRtId, setSelectedRtId] = useState<string | null>(null);
  const [activeMarkdown, setActiveMarkdown] = useState("");
  const [showInspector, setShowInspector] = useState(true);

  const [slug, setSlug] = useState<string | null>(() => slugFromLocation(window.location.pathname));
  const [session, setSession] = useState<Session | null>(null);
  const [gateBusy, setGateBusy] = useState(false);
  const [gateError, setGateError] = useState<string | null>(null);
  const [saveState, setSaveState] = useState<"idle" | "saving" | "saved" | "error">("idle");
  const [saveErrorText, setSaveErrorText] = useState<string | null>(null);

  // Ref mirrors so the DOM listeners below never capture a stale closure.
  const sessionRef = useRef<Session | null>(null);
  const savingRef = useRef(false);
  const dirtyRef = useRef(false);
  const saveTimerRef = useRef<number | undefined>(undefined);
  /** Suppresses autosave while a document is being loaded: the empty default
   *  scene must never be written back over the real one. */
  const loadingRef = useRef(false);
  /** Set while a document is being unlocked. The first `onChange` after that
   *  is Excalidraw reporting the scene we just loaded, and it -- not our own
   *  immediate read -- is what the save baseline must be taken from, because
   *  Excalidraw assigns its own version numbers when it ingests elements. */
  const loadedRef = useRef(false);
  const loadedTimerRef = useRef<number | undefined>(undefined);
  /** Fingerprint of the last scene written, so reopening does not immediately
   *  save back and bump the revision. */
  const lastSavedSignatureRef = useRef<string | null>(null);

  const blocksRef = useRef<RichTextBlock[]>([]);
  const viewportRef = useRef<Viewport | null>(null);
  const activeRef = useRef<string | null>(null);
  const selectedRtIdRef = useRef<string | null>(null);
  const seedsRef = useRef<Map<string, string>>(new Map());
  const seenIdsRef = useRef<Set<string>>(new Set());
  const pendingRef = useRef<Map<string, { json: JSONContent; markdown: string }>>(new Map());
  const timersRef = useRef<Map<string, number>>(new Map());

  /* ------------------------------------------------------------------ scene */

  const commitBlock = useCallback((id: string, json: JSONContent) => {
    const api = apiRef.current;
    if (!api) return;
    const elements = api.getSceneElements();
    const index = elements.findIndex((element) => element.id === id);
    if (index < 0) return;

    const element = elements[index];
    const current = (element.customData as Record<string, unknown> | undefined)?.doc;
    if (JSON.stringify(current ?? null) === JSON.stringify(json)) return;

    const patched = newElementWith(element, {
      customData: { ...(element.customData ?? {}), kind: RICHTEXT_KIND, doc: json },
    });
    const next = elements.slice();
    next[index] = patched;
    api.updateScene({
      elements: next,
      captureUpdate: CaptureUpdateAction.NEVER,
    });
  }, []);

  const setBlockHeight = useCallback((id: string, height: number) => {
    const api = apiRef.current;
    if (!api) return;
    const elements = api.getSceneElements();
    const index = elements.findIndex((element) => element.id === id);
    if (index < 0) return;
    if (Math.abs(elements[index].height - height) < 0.5) return;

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
      commitBlock(id, pending.json);
      if (activeRef.current === id) setActiveMarkdown(pending.markdown);
    },
    [commitBlock],
  );

  const handleContentChange = useCallback(
    (id: string, json: JSONContent, markdown: string) => {
      pendingRef.current.set(id, { json, markdown });
      const existing = timersRef.current.get(id);
      if (existing !== undefined) clearTimeout(existing);
      timersRef.current.set(
        id,
        window.setTimeout(() => flushBlock(id), COMMIT_DEBOUNCE_MS),
      );
      if (activeRef.current === id) setActiveMarkdown(markdown);
    },
    [flushBlock],
  );

  /* ---------------------------------------------------------- persistence */

  const saveNow = useCallback(async () => {
    const current = sessionRef.current;
    const api = apiRef.current;
    if (!current || !api || current.capability !== "edit" || !current.writeSecret) return;

    // A save already in flight would race this one and lose on the revision
    // check. Mark the work dirty instead and retry when it lands.
    if (savingRef.current) {
      dirtyRef.current = true;
      return;
    }
    savingRef.current = true;
    setSaveState("saving");

    try {
      const elements = api.getSceneElementsIncludingDeleted();
      const appState = api.getAppState();

      // Nothing changed since the last write (or since load). Skipping here
      // keeps the revision honest, which matters as soon as a second person
      // has the document open.
      const signature = sceneSignature(api.getSceneElements(), appState.viewBackgroundColor);
      if (signature === lastSavedSignatureRef.current) {
        setSaveState("saved");
        return;
      }

      const payload = toPayload(elements, appState.viewBackgroundColor);
      // Reuses the session's content key, so this is one AES operation rather
      // than another password derivation.
      const envelope = await resealPayload(current.envelope, current.contentKey, encodePayload(payload));
      const result = await updateDoc(
        current.slug,
        envelope,
        current.revision,
        toBase64(current.writeSecret),
      );

      lastSavedSignatureRef.current = signature;
      const next: Session = { ...current, envelope, revision: result.revision };
      sessionRef.current = next;
      setSession(next);
      setSaveState("saved");
      setSaveErrorText(null);
    } catch (error) {
      setSaveState("error");
      setSaveErrorText(error instanceof ApiError ? error.message : "Could not save this document.");
    } finally {
      savingRef.current = false;
      if (dirtyRef.current) {
        dirtyRef.current = false;
        void saveNow();
      }
    }
  }, []);

  const scheduleSave = useCallback(() => {
    if (sessionRef.current?.capability !== "edit") return;
    window.clearTimeout(saveTimerRef.current);
    saveTimerRef.current = window.setTimeout(() => void saveNow(), SAVE_DEBOUNCE_MS);
  }, [saveNow]);

  // Flush when the tab is hidden: closing it must not cost the last edit.
  useEffect(() => {
    const flush = () => {
      if (saveTimerRef.current === undefined) return;
      window.clearTimeout(saveTimerRef.current);
      saveTimerRef.current = undefined;
      void saveNow();
    };
    const onVisibility = () => {
      if (document.visibilityState === "hidden") flush();
    };
    document.addEventListener("visibilitychange", onVisibility);
    window.addEventListener("pagehide", flush);
    return () => {
      document.removeEventListener("visibilitychange", onVisibility);
      window.removeEventListener("pagehide", flush);
      window.clearTimeout(saveTimerRef.current);
      window.clearTimeout(loadedTimerRef.current);
    };
  }, [saveNow]);

  const handleSceneChange = useCallback(
    (elements: readonly ExcalidrawElement[], appState: AppState) => {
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

      // Save on any element change -- not just rich text ones, since drawn
      // shapes belong to the same document. The signature, not the array
      // reference, is the test: a fresh array holding identical content must
      // not cost a revision, and a revision is what two people editing the
      // same document would collide on.
      const signature = sceneSignature(elements, appState.viewBackgroundColor);
      if (loadedRef.current) {
        loadedRef.current = false;
        lastSavedSignatureRef.current = signature;
      } else if (!loadingRef.current && signature !== lastSavedSignatureRef.current) {
        scheduleSave();
      }

      // Retire an edit session or a pending seed only once the scene has
      // actually shown us that id and it has since gone. Waiting for "seen"
      // avoids the create race, where onChange lands after setActiveId but a
      // naive `id in blocks` check would still be false.
      const retired = (id: string) =>
        seenIdsRef.current.has(id) && !rich.some((block) => block.id === id);

      if (activeRef.current && retired(activeRef.current)) {
        activeRef.current = null;
        setActiveId(null);
        setActiveMarkdown("");
      }
      for (const id of [...seedsRef.current.keys()]) {
        if (retired(id)) seedsRef.current.delete(id);
      }

      // Only track the viewport while there is something to position; a plain
      // drawing canvas should not re-render our layer on every pan frame.
      if (rich.length > 0) syncViewport(appState);
    },
    [scheduleSave, syncViewport],
  );

  /* ------------------------------------------------------------ open/create */

  /**
   * Mark a freshly unlocked document as the save baseline.
   *
   * Excalidraw assigns its own version numbers when it ingests elements, so
   * the signature we read immediately after `updateScene` will not match the
   * one `onChange` reports. Taking the baseline from that first `onChange`
   * instead is what stops every reopen from costing a revision -- and a
   * gratuitous revision is exactly what two people editing at once collide on.
   *
   * The timer is the safety net: if `onChange` never arrives, the flag must
   * still clear, or the next real edit would be mistaken for the loaded scene
   * and dropped on the floor.
   */
  const markLoaded = useCallback((api: ExcalidrawImperativeAPI) => {
    loadedRef.current = true;
    window.clearTimeout(loadedTimerRef.current);
    loadedTimerRef.current = window.setTimeout(() => {
      loadedRef.current = false;
    }, LOADED_BASELINE_MS);

    // Fallback baseline for the ordering where no further onChange arrives.
    lastSavedSignatureRef.current = sceneSignature(
      api.getSceneElements(),
      api.getAppState().viewBackgroundColor,
    );
  }, []);

  const handleOpen = useCallback(async (slugToOpen: string, password: string) => {
    setGateBusy(true);
    setGateError(null);
    loadingRef.current = true;
    try {
      const stored = await readDoc(slugToOpen);
      const opened = await openEnvelope(stored.envelope, password);
      const scene = fromPayload(opened.plaintext);

      const api = apiRef.current;
      if (api) {
        api.updateScene({
          elements: scene.elements,
          appState: { viewBackgroundColor: scene.viewBackgroundColor ?? "#ffffff" },
          captureUpdate: CaptureUpdateAction.NEVER,
        });
        markLoaded(api);
      }

      const next: Session = {
        slug: stored.slug,
        capability: opened.capability,
        envelope: stored.envelope,
        contentKey: opened.contentKey,
        writeSecret: opened.writeSecret,
        revision: stored.revision,
      };
      sessionRef.current = next;
      setSession(next);
      setSlug(stored.slug);
      setSaveState("saved");
      if (window.location.pathname !== `/d/${stored.slug}`) {
        window.history.replaceState(null, "", `/d/${stored.slug}`);
      }
    } catch (error) {
      setGateError(describeError(error));
    } finally {
      setGateBusy(false);
      loadingRef.current = false;
    }
  }, []);

  const handleCreate = useCallback(
    async (input: { slug: string | null; editPassword: string; viewPassword?: string }) => {
      setGateBusy(true);
      setGateError(null);
      loadingRef.current = true;
      try {
        const api = apiRef.current;
        if (!api) throw new Error("The canvas is not ready yet.");

        const payload = toPayload(
          api.getSceneElementsIncludingDeleted(),
          api.getAppState().viewBackgroundColor,
        );
        const { envelope, writeSecret, contentKey } = await createEnvelope(encodePayload(payload), {
          editPassword: input.editPassword,
          viewPassword: input.viewPassword,
        });
        if (!writeSecret) throw new Error("No write capability was created.");

        const chosen = input.slug ?? randomSlug(DEFAULT_WORDS, cryptoRandomInt);
        const result = await createDoc(chosen, envelope, await computeWriteSecretHash(writeSecret));
        markLoaded(api);

        const next: Session = {
          slug: result.slug,
          capability: "edit",
          envelope,
          contentKey,
          writeSecret,
          revision: result.revision,
        };
        sessionRef.current = next;
        setSession(next);
        setSlug(result.slug);
        setSaveState("saved");
        window.history.replaceState(null, "", `/d/${result.slug}`);
      } catch (error) {
        setGateError(describeError(error));
      } finally {
        setGateBusy(false);
        loadingRef.current = false;
      }
    },
    [],
  );

  /* ------------------------------------------------------------- edit state */

  const enterEdit = useCallback((id: string) => {
    if (activeRef.current === id) return;
    // A viewer can read the text on the card; they just cannot enter it.
    if (sessionRef.current?.capability === "view") return;
    activeRef.current = id;
    setActiveId(id);
    setActiveMarkdown("");
  }, []);

  const exitEdit = useCallback(() => {
    const id = activeRef.current;
    if (!id) return;
    flushBlock(id);
    activeRef.current = null;
    setActiveId(null);
    setActiveMarkdown("");
  }, [flushBlock]);

  // A block can be removed out from under the editor (delete key while the
  // canvas has focus, undo, clear). Handled inside handleSceneChange, which
  // is the only place that sees the authoritative scene contents.

  /* --------------------------------------------------------------- gestures */

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;

    const onDoubleClick = (event: MouseEvent) => {
      if (activeRef.current) return;
      const viewportState = viewportRef.current;
      if (!viewportState) return;

      const scene = viewportCoordsToSceneCoords(
        { clientX: event.clientX, clientY: event.clientY },
        viewportState,
      );

      // Topmost first, matching what Excalidraw would have hit-tested.
      const hit = [...blocksRef.current].reverse().find(
        (block) =>
          scene.x >= block.x &&
          scene.x <= block.x + block.width &&
          scene.y >= block.y &&
          scene.y <= block.y + block.height,
      );

      if (hit) {
        event.preventDefault();
        event.stopPropagation();
        enterEdit(hit.id);
      }
    };

    const onPointerDown = (event: PointerEvent) => {
      if (!activeRef.current) return;
      const target = event.target as Element | null;
      if (target?.closest?.("[data-rt-block]")) return;
      exitEdit();
    };

    const onKeyDown = (event: KeyboardEvent) => {
      if (activeRef.current || event.key !== "Enter") return;
      if (event.metaKey || event.ctrlKey || event.altKey) return;
      if (selectedRtIdRef.current) {
        event.preventDefault();
        event.stopPropagation();
        enterEdit(selectedRtIdRef.current);
      }
    };

    host.addEventListener("dblclick", onDoubleClick);
    host.addEventListener("pointerdown", onPointerDown);
    host.addEventListener("keydown", onKeyDown);
    return () => {
      host.removeEventListener("dblclick", onDoubleClick);
      host.removeEventListener("pointerdown", onPointerDown);
      host.removeEventListener("keydown", onKeyDown);
    };
  }, [enterEdit, exitEdit]);

  // Keep Enter-to-edit reading the latest selection.
  selectedRtIdRef.current = selectedRtId;

  /* ------------------------------------------------------------ host metrics */

  useLayoutEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    const measure = () => {
      const rect = host.getBoundingClientRect();
      setHostRect((prev) =>
        prev &&
        prev.left === rect.left &&
        prev.top === rect.top &&
        prev.width === rect.width &&
        prev.height === rect.height
          ? prev
          : rect,
      );
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(host);
    window.addEventListener("resize", measure);
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", measure);
    };
  }, []);

  /* ------------------------------------------------------------- block ops */

  const createBlock = useCallback(async (fromClipboard: boolean) => {
    const api = apiRef.current;
    if (!api) return;
    if (sessionRef.current?.capability === "view") return;

    let seed: string | undefined;
    if (fromClipboard) {
      try {
        const text = await navigator.clipboard.readText();
        if (text?.trim()) seed = text;
      } catch {
        // Clipboard permission denied -- fall back to an empty block.
      }
    }

    const state = api.getAppState();
    const centre = viewportCoordsToSceneCoords(
      { clientX: state.offsetLeft + state.width / 2, clientY: state.offsetTop + state.height / 2 },
      state,
    );
    const id = newBlockId();
    const width = BLOCK_WIDTH;
    const height = MIN_BLOCK_HEIGHT;

    if (seed) seedsRef.current.set(id, seed);

    const skeleton = [
      {
        type: "rectangle",
        id,
        x: Math.round(centre.x - width / 2),
        y: Math.round(centre.y - height / 2),
        width,
        height,
        // A clean paper card rather than Excalidraw's hand-drawn default.
        strokeColor: "#e5e7eb",
        backgroundColor: "#ffffff",
        fillStyle: "solid",
        strokeWidth: 1,
        strokeStyle: "solid",
        roughness: 0,
        roundness: { type: 3 },
        opacity: 100,
        customData: { kind: RICHTEXT_KIND, doc: null },
      },
    ] as unknown as ExcalidrawElement[];

    const [element] = restoreElements(skeleton, api.getSceneElements());

    // Seed our own view of the scene *before* updateScene. Excalidraw's
    // onChange lands on a later tick, and the effect that clears a stale
    // activeId would otherwise see an empty blocks list and cancel the edit
    // we just started.
    const seeded: RichTextBlock = { id, x: element.x, y: element.y, width, height, doc: null };
    if (!blocksRef.current.some((block) => block.id === id)) {
      blocksRef.current = [...blocksRef.current, seeded];
      setBlocks((prev) => (prev.some((block) => block.id === id) ? prev : [...prev, seeded]));
    }
    syncViewport(state);

    api.updateScene({
      elements: [...api.getSceneElements(), element],
      appState: { selectedElementIds: { [id]: true } },
      captureUpdate: CaptureUpdateAction.IMMEDIATELY,
    });

    activeRef.current = id;
    setActiveId(id);
    setActiveMarkdown("");
  }, [syncViewport]);

  const selectedBlock = blocks.find((block) => block.id === activeId) ?? null;

  // Dev-only handles so the browser harness can inspect the real scene rather
  // than inferring it from the DOM.
  if (import.meta.env.DEV) {
    (window as unknown as Record<string, unknown>).__drawkey = {
      api: () => apiRef.current,
      blocks: () => blocksRef.current,
      activeId: () => activeRef.current,
      seeds: () => [...seedsRef.current.keys()],
      editors: () => [...editorRegistry],
      // Cached overlay inputs, so a harness can tell a stale cache apart from
      // wrong scene math without guessing.
      viewport: () => viewport,
      hostRect: () => (hostRect ? { top: hostRect.top, left: hostRect.left, width: hostRect.width, height: hostRect.height } : null),
      session: () =>
        sessionRef.current
          ? {
              slug: sessionRef.current.slug,
              capability: sessionRef.current.capability,
              revision: sessionRef.current.revision,
            }
          : null,
      saveState: () => saveState,
    };
  }

  /* -------------------------------------------------------------------- ui */

  return (
    <div className="shell">
      <div className="canvas-host" ref={hostRef}>
        <Excalidraw
          excalidrawAPI={(api) => {
            apiRef.current = api;
          }}
          onChange={handleSceneChange}
          viewModeEnabled={session?.capability === "view"}
        />
        <RichTextLayer
          blocks={blocks}
          viewport={viewport}
          hostRect={hostRect}
          activeId={activeId}
          seeds={seedsRef.current}
          onContentChange={handleContentChange}
          onHeightChange={setBlockHeight}
          onExit={exitEdit}
        />
      </div>

      <div className="topbar">
        <div className="brand">
          <strong>drawkey</strong>
          <span className="brand-sub">canvas + writing</span>
        </div>

        {session && (
          <div className="doc-info">
            <button
              type="button"
              className="link-chip"
              title={`Copy link to /d/${session.slug}`}
              onClick={() => void navigator.clipboard?.writeText(`${window.location.origin}/d/${session.slug}`)}
            >
              /d/{session.slug} <span className="link-copy">copy</span>
            </button>
            <span className={`capability capability--${session.capability}`}>
              {session.capability === "edit" ? "can edit" : "read only"}
            </span>
            <span className={`save save--${saveState}`}>
              {saveState === "saving" && "saving…"}
              {saveState === "saved" && "saved"}
              {saveState === "error" && (saveErrorText ?? "not saved")}
              {saveState === "idle" && ""}
            </span>
          </div>
        )}

        <div className="actions">
          <button
            type="button"
            className="btn btn-primary"
            disabled={session?.capability !== "edit"}
            onClick={() => createBlock(false)}
          >
            + Writing block
          </button>
          <button
            type="button"
            className="btn"
            title="Create a block seeded from the system clipboard"
            disabled={session?.capability !== "edit"}
            onClick={() => createBlock(true)}
          >
            Paste as block
          </button>
        </div>
        <p className="hint">
          {session?.capability === "edit" ? (
            <>
              Double-click a writing block to write. <kbd>Esc</kbd> to leave.
              <br />
              Paste markdown to get rich text; copy rich text to get markdown.
            </>
          ) : (
            <>Read only. Share the edit password with anyone who should be able to change this.</>
          )}
        </p>
      </div>

      <aside className={`inspector ${showInspector ? "" : "inspector--collapsed"}`}>
        <button
          type="button"
          className="inspector-toggle"
          onClick={() => setShowInspector((value) => !value)}
        >
          markdown {showInspector ? "▾" : "▸"}
        </button>
        {showInspector && (
          <>
            <div className="inspector-meta">
              {activeId
                ? selectedBlock
                  ? `${Math.round(selectedBlock.width)} × ${Math.round(selectedBlock.height)}`
                  : ""
                : "double-click a block to inspect"}
            </div>
            <pre className="inspector-body">{activeMarkdown || (activeId ? "" : "—")}</pre>
          </>
        )}
      </aside>

      {!session && (
        <DocGate
          slug={slug}
          onCreate={handleCreate}
          onOpen={handleOpen}
          busy={gateBusy}
          error={gateError}
        />
      )}
    </div>
  );
}
