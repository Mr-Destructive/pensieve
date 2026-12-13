import { describe, expect, it } from "vitest";
import { b64url, deriveShareKey, fromB64url, openSealed, seal, shareSnapshot } from "../src/lib/share";
import type { Note } from "../src/lib/model";

const note: Note = {
  id: "n1",
  kind: "note",
  type: "canvas",
  title: "Trip plan",
  folderId: null,
  createdAt: 1,
  updatedAt: 2,
  scene: {
    elements: [
      {
        id: "rt-1",
        type: "rectangle",
        customData: {
          kind: "richtext",
          doc: { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "See " }, { type: "wikiLink", attrs: { id: "secret-note", label: "Private diary" } }] }] },
        },
      },
    ],
  },
};

describe("shared notes", () => {
  it("round-trips through encryption with only the link secret", async () => {
    const secret = crypto.getRandomValues(new Uint8Array(32));
    const key = await deriveShareKey(secret);
    const sealed = await seal(key, "share-1", shareSnapshot(note));
    const back = await openSealed(await deriveShareKey(fromB64url(b64url(secret))), "share-1", sealed);
    expect(back.title).toBe("Trip plan");
    // A sealed copy is bound to its id.
    await expect(openSealed(key, "share-2", sealed)).rejects.toThrow();
  });

  it("needs the password too when one is set", async () => {
    const secret = crypto.getRandomValues(new Uint8Array(32));
    const kdf = { salt: b64url(crypto.getRandomValues(new Uint8Array(16))), iterations: 100_000 };
    const key = await deriveShareKey(secret, "correct horse", kdf);
    const sealed = await seal(key, "s", shareSnapshot(note));
    await expect(openSealed(await deriveShareKey(secret, "wrong", kdf), "s", sealed)).rejects.toThrow();
    await expect(openSealed(await deriveShareKey(secret), "s", sealed)).rejects.toThrow();
    expect((await openSealed(await deriveShareKey(secret, "correct horse", kdf), "s", sealed)).title).toBe("Trip plan");
  });

  it("turns links to private notes into plain text", () => {
    const json = JSON.stringify(shareSnapshot(note));
    expect(json).not.toContain("secret-note");
    expect(json).toContain("Private diary");
  });

  it("encodes large payloads without overflowing", () => {
    const big = new Uint8Array(3_000_000).fill(7);
    expect(fromB64url(b64url(big)).length).toBe(big.length);
  });
});
