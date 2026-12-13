import type { ExcalidrawElement } from "@excalidraw/excalidraw/element/types";
import type { JSONContent } from "@tiptap/core";

export { RICHTEXT_KIND } from "../lib/canvasNote";
import { RICHTEXT_KIND } from "../lib/canvasNote";

export type RichTextBlock = {
  id: string;
  x: number;
  y: number;
  width: number;
  height: number;
  doc: JSONContent | null;
};

export const isRichTextElement = (element: ExcalidrawElement): boolean =>
  (element.customData as Record<string, unknown> | undefined)?.kind === RICHTEXT_KIND;

/** Excalidraw has no ids of its own we can trust across restores; make one. */
export const newBlockId = (): string =>
  `rt-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 9)}`;

/**
 * Value comparison for the overlay. Element references churn on every scene
 * update, but `customData` is carried over by reference for untouched
 * elements -- so compare geometry by value and `doc` by reference first,
 * falling back to a deep compare only when the reference moved.
 *
 * When only the reference moved, the caller's array is normalised to keep the
 * previous reference so React skips the render entirely.
 */
export function sameBlocks(a: RichTextBlock[], b: RichTextBlock[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    const prev = a[i];
    const next = b[i];
    if (
      prev.id !== next.id ||
      prev.x !== next.x ||
      prev.y !== next.y ||
      prev.width !== next.width ||
      prev.height !== next.height
    ) {
      return false;
    }
    if (prev.doc === next.doc) continue;
    if (JSON.stringify(prev.doc) !== JSON.stringify(next.doc)) return false;
    next.doc = prev.doc;
  }
  return true;
}
