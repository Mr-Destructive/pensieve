/**
 * Rebuild a ProseMirror JSON tree using ordinary prototype-bearing objects.
 *
 * prosemirror-model constructs every node's `attrs` with `Object.create(null)`
 * (see `computeAttrs`) as an anti-prototype-pollution measure. That is the
 * right call *inside* ProseMirror, but `Node.toJSON()` hands the very same
 * object back by reference, so `editor.getJSON()` is a tree whose `attrs` are
 * null-prototype.
 *
 * That collides with Excalidraw, which deep-copies scene elements with
 * `val.hasOwnProperty(key)`. Our writing blocks are scene elements carrying a
 * ProseMirror doc in `customData`, so the moment a doc contains any node with
 * attributes -- a heading, a list, a link -- the copy throws and the scene
 * update it was part of is aborted.
 *
 * So every doc crossing into the scene gets normalised once, at the boundary.
 * Purely structural: no key renamed, no value touched, and the input is never
 * mutated (ProseMirror keeps its own objects intact).
 */
export function toPlainJson<T>(value: T): T {
  if (value === null || typeof value !== "object") return value;

  if (Array.isArray(value)) {
    const out: unknown[] = new Array(value.length);
    for (let i = 0; i < value.length; i++) out[i] = toPlainJson(value[i]);
    return out as unknown as T;
  }

  const source = value as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  for (const key of Object.keys(source)) out[key] = toPlainJson(source[key]);
  return out as T;
}
