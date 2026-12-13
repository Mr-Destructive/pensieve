import { describe, expect, it } from "vitest";
import {
  createVaultKey,
  decryptItem,
  deriveAccountKeys,
  encryptItem,
  generatePassphrase,
  unwrapVaultKey,
  WrongPasswordError,
} from "../src/crypto/vault";

const FAST = 1_000;

describe("account keys", () => {
  it("is deterministic per username + password, like LessPass", async () => {
    const a = await deriveAccountKeys("Ada", "correct horse battery", FAST);
    const b = await deriveAccountKeys("  ada ", "correct horse battery", FAST);
    expect(a.authKey).toBe(b.authKey);
    expect(a.authKey).toMatch(/^[A-Za-z0-9+/]{43}=$/);
  });

  it("changes with the username or the password", async () => {
    const base = await deriveAccountKeys("ada", "pw-one-two-three", FAST);
    expect((await deriveAccountKeys("other", "pw-one-two-three", FAST)).authKey).not.toBe(base.authKey);
    expect((await deriveAccountKeys("ada", "pw-one-two-three!", FAST)).authKey).not.toBe(base.authKey);
  });

  it("unwraps the vault key only with the right password", async () => {
    const right = await deriveAccountKeys("ada", "right password", FAST);
    const { wrapped, vaultKey } = await createVaultKey(right.wrapKey);
    const blob = await encryptItem(vaultKey, "n1", "note", { title: "secret" });

    const again = await deriveAccountKeys("ada", "right password", FAST);
    const unwrapped = await unwrapVaultKey(again.wrapKey, wrapped);
    expect(await decryptItem(unwrapped, "n1", "note", blob)).toEqual({ title: "secret" });

    const wrong = await deriveAccountKeys("ada", "wrong password", FAST);
    await expect(unwrapVaultKey(wrong.wrapKey, wrapped)).rejects.toBeInstanceOf(WrongPasswordError);
  });

  it("keeps the vault key non-extractable", async () => {
    const { wrapKey } = await deriveAccountKeys("ada", "pw", FAST);
    const { vaultKey } = await createVaultKey(wrapKey);
    expect(vaultKey.extractable).toBe(false);
    await expect(crypto.subtle.exportKey("raw", vaultKey)).rejects.toThrow();
  });
});

describe("item encryption", () => {
  it("binds ciphertext to the item id and kind", async () => {
    const { wrapKey } = await deriveAccountKeys("ada", "pw", FAST);
    const { vaultKey } = await createVaultKey(wrapKey);
    const blob = await encryptItem(vaultKey, "note-a", "note", { body: "hello" });
    await expect(decryptItem(vaultKey, "note-b", "note", blob)).rejects.toThrow();
    await expect(decryptItem(vaultKey, "note-a", "folder", blob)).rejects.toThrow();
    expect(blob).not.toContain("hello");
  });
});

it("suggests multi-word passphrases", () => {
  const phrase = generatePassphrase();
  expect(phrase.split("-")).toHaveLength(7);
  expect(generatePassphrase()).not.toBe(phrase);
});
