import { restoreElements } from "@excalidraw/excalidraw";
import type { ExcalidrawElement } from "@excalidraw/excalidraw/element/types";

/**
 * The plaintext stored inside an envelope: an Excalidraw scene, plus the few
 * bits of view state worth keeping.
 *
 * Elements carry the rich text blocks, so this is where a document's writing
 * actually lives -- which is why restoring goes through Excalidraw's own
 * `restoreElements` rather than trusting the JSON. Stored data may have been
 * written by an older version, hand-edited, or produced by someone who never
 * had the key and simply pasted bytes into the database. It must never be
 * able to crash the app or inject fields we did not ask for.
 */

export const PAYLOAD_VERSION = 1;

export type DocPayload = {
  v: typeof PAYLOAD_VERSION;
  elements: ExcalidrawElement[];
  viewBackgroundColor?: string;
};

export function toPayload(
  elements: readonly ExcalidrawElement[],
  viewBackgroundColor?: string,
): DocPayload {
  return {
    v: PAYLOAD_VERSION,
    // `isDeleted` is stripped so a document does not grow without bound as
    // things are deleted and undeleted; the tombstones only matter locally.
    elements: elements.filter((element) => !element.isDeleted) as ExcalidrawElement[],
    ...(viewBackgroundColor ? { viewBackgroundColor } : {}),
  };
}

export type RestoredScene = {
  elements: ExcalidrawElement[];
  viewBackgroundColor: string | undefined;
};

export function fromPayload(bytes: Uint8Array): RestoredScene {
  const parsed = JSON.parse(new TextDecoder().decode(bytes)) as Partial<DocPayload>;

  if (!parsed || typeof parsed !== "object" || !Array.isArray(parsed.elements)) {
    throw new Error("This document does not contain a recognisable scene.");
  }

  const elements = restoreElements(
    parsed.elements as unknown as ExcalidrawElement[],
    [],
  ) as unknown as ExcalidrawElement[];

  return {
    elements: elements.filter((element) => !element.isDeleted),
    viewBackgroundColor:
      typeof parsed.viewBackgroundColor === "string" ? parsed.viewBackgroundColor : undefined,
  };
}
