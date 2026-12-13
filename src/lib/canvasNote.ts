import type { JSONContent } from "@tiptap/core";
import { EMPTY_DOC, newId, type Note, type Scene } from "./model";

/**
 * Every note is one canvas. Writing lives on it as rich text blocks: plain
 * Excalidraw rectangles tagged `customData.kind = "richtext"`, with a live
 * editor overlaid (see canvas/RichTextLayer). The rectangle is filled with
 * the canvas colour and has no stroke, so the text reads as if it were
 * written straight onto the canvas -- there is no "box" and no embedding.
 *
 * Elements here are skeletons; the canvas runs them through Excalidraw's
 * restoreElements on load, which fills in versions, seeds and the rest.
 * Keeping Excalidraw out of this module keeps it out of the main bundle.
 */

export const RICHTEXT_KIND = "richtext";
export const PAGE_WIDTH = 720;
export const CARD_WIDTH = 420;

export function textBlock(doc: JSONContent | null, x: number, y: number, width = PAGE_WIDTH, height = 120, background = "#ffffff"): Record<string, unknown> {
  return {
    type: "rectangle",
    id: `rt-${newId()}`,
    x,
    y,
    width,
    height,
    angle: 0,
    strokeColor: "transparent",
    backgroundColor: background,
    fillStyle: "solid",
    strokeWidth: 1,
    strokeStyle: "solid",
    roughness: 0,
    roundness: null,
    opacity: 100,
    customData: { kind: RICHTEXT_KIND, doc },
  };
}

/** Page width for a new note: a book column, or the screen on a phone. */
const pageWidth = () => (typeof window !== "undefined" && window.innerWidth < 860 ? Math.max(280, window.innerWidth - 24) : PAGE_WIDTH);

/** A fresh note: one writing block, ready to type in. */
export const pageScene = (doc: JSONContent = EMPTY_DOC, background?: string): Scene => ({
  elements: [textBlock(doc, 0, 0, pageWidth(), 120, background ?? "#ffffff")],
  ...(background ? { background } : {}),
});

/** First text block on a canvas, top-most then left-most: "the page". */
export function primaryBlockId(scene: Scene | undefined): string | null {
  const blocks = ((scene?.elements ?? []) as { id: string; x: number; y: number; isDeleted?: boolean; customData?: { kind?: string } }[])
    .filter((e) => !e.isDeleted && e.customData?.kind === RICHTEXT_KIND)
    .sort((a, b) => a.y - b.y || a.x - b.x);
  return blocks[0]?.id ?? null;
}

type Element = { id?: string; x: number; y: number; width?: number; height?: number; isDeleted?: boolean; [k: string]: unknown };

/**
 * Convert a note from the earlier page format (a document, with drawings
 * embedded as blocks and an optional drawing layer) into a single canvas:
 * the text becomes one writing block, page drawings keep their positions
 * around it, and embedded drawings are laid out to the right of the text,
 * level with where they used to sit.
 */
export function migrateDocNote(note: Note): Note {
  if (note.type === "canvas") return note;
  const doc = note.doc ?? EMPTY_DOC;
  const elements: Element[] = [];
  const kept: JSONContent[] = [];
  const files: Record<string, unknown> = {};
  let sideY = 0;
  let blockIndex = 0;

  for (const node of doc.content ?? []) {
    if (node.type !== "drawing") {
      kept.push(node);
      blockIndex++;
      continue;
    }
    const scene = node.attrs?.scene as Scene | null;
    const els = ((scene?.elements ?? []) as Element[]).filter((e) => !e.isDeleted);
    Object.assign(files, scene?.files ?? {});
    if (!els.length) continue;
    const minX = Math.min(...els.map((e) => e.x));
    const minY = Math.min(...els.map((e) => e.y));
    const maxY = Math.max(...els.map((e) => e.y + (e.height ?? 0)));
    // Roughly where the drawing sat in the text: ~32px per preceding block.
    const top = Math.max(sideY, blockIndex * 32);
    for (const e of els) elements.push({ ...e, x: e.x - minX + PAGE_WIDTH + 80, y: e.y - minY + top });
    sideY = top + (maxY - minY) + 60;
  }

  // Page drawings were measured from the top of the scrolling page, which
  // started ~150px above the first line of text (toolbar, title, meta).
  for (const e of ((note.ink?.elements ?? []) as Element[]).filter((x) => !x.isDeleted)) elements.push({ ...e, y: e.y - 150 });
  Object.assign(files, note.ink?.files ?? {});

  const block = textBlock({ type: "doc", content: kept.length ? kept : EMPTY_DOC.content }, 0, 0);
  const { doc: _d, ink: _i, ...rest } = note;
  return { ...rest, type: "canvas", scene: { elements: [block, ...elements], files } };
}

/** Notes just created by the user: open them with the caret in the text. */
export const freshNotes = new Set<string>();
/** Blank canvases started as sketches: open them with the pen in hand. */
export const sketchNotes = new Set<string>();
