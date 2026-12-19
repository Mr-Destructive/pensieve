import { useSyncExternalStore } from "react";
import { createVaultKey, deriveAccountKeys, normaliseUsername, unwrapVaultKey } from "../crypto/vault";
import { ApiError, api } from "./api";
import { deleteMeta, getMeta, setMeta, wipeVault, type SessionRecord } from "./localdb";
import { store } from "./store";
import { sync } from "./sync";

/**
 * Who is using this device, and how.
 *
 * Everyone starts anonymous: a local vault on this device, no sign-up. An
 * account is optional, for syncing to other devices. Signing in happens once
 * per device. Afterwards the session token and the (non-extractable) vault key
 * live in IndexedDB, so reopening the app goes straight to your notes -- no
 * password prompt, no "you were logged out".
 */

type State = { ready: boolean; session: SessionRecord | null };

let state: State = { ready: false, session: null };
const listeners = new Set<() => void>();
const set = (next: State) => {
  state = next;
  for (const l of listeners) l();
};

/** The current session, outside React. */
export const currentSession = (): SessionRecord | null => state.session;

export function useSession(): State {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => state,
  );
}

async function activate(session: SessionRecord) {
  await setMeta("session", session);
  set({ ready: true, session });
  if (session.mode === "synced") sync.start({ token: session.token, vaultKey: session.vaultKey });
  else sync.stop();
}

export async function restoreSession(): Promise<void> {
  const session = await getMeta<SessionRecord>("session");
  await store.load();
  if (!session) {
    await startLocal();
    return;
  }
  await activate(session);
}

/** Use the app with no account; everything stays on this device. */
export async function startLocal(): Promise<void> {
  await activate({ mode: "local" });
}

export async function signUp(username: string, masterPassword: string): Promise<void> {
  const name = normaliseUsername(username);
  const { authKey, wrapKey } = await deriveAccountKeys(name, masterPassword);
  const { wrapped, vaultKey } = await createVaultKey(wrapKey);
  const { token } = await api.register(name, authKey, wrapped);
  // Anything written in local mode joins the new account.
  store.markAllForUpload();
  await setMeta("cursor", 0);
  await activate({ mode: "synced", username: name, token, vaultKey });
}

/**
 * A device that has only the welcome pack (and nothing edited) signing in to an
 * existing account: drop the pack, so the account's notes don't arrive
 * alongside a second copy of the starter templates and welcome note.
 */
async function dropUntouchedStarter(): Promise<void> {
  const starter = await getMeta<Record<string, number>>("starter");
  if (!starter) return;
  const records = store.allRecords();
  const untouched = records.length === Object.keys(starter).length && records.every((r) => starter[r.id] === r.item.updatedAt);
  if (untouched) store.dropLocal(records.map((r) => r.id));
  await deleteMeta("starter");
}

export async function signIn(username: string, masterPassword: string): Promise<void> {
  const name = normaliseUsername(username);
  const { authKey, wrapKey } = await deriveAccountKeys(name, masterPassword);
  const result = await api.login(name, authKey);
  const vaultKey = await unwrapVaultKey(wrapKey, result.wrappedVaultKey);
  if (await getMeta<boolean>("reconnect")) {
    // Same account coming back after a revoked session: keep sync state.
    await deleteMeta("reconnect");
  } else {
    // Notes made on this device merge into the account rather than being discarded.
    await dropUntouchedStarter();
    store.markAllForUpload();
    await setMeta("cursor", 0);
  }
  await activate({ mode: "synced", username: name, token: result.token, vaultKey });
}

/**
 * Signs out and wipes this device's copy. The server copy is untouched. The
 * device goes back to an anonymous local vault (seeded by the app shell).
 */
export async function signOut(): Promise<void> {
  const session = state.session;
  sync.stop();
  if (session?.mode === "synced") {
    await api.logout(session.token).catch((error) => {
      if (!(error instanceof ApiError)) throw error;
    });
  }
  await wipeVault();
  await deleteMeta("session");
  store.reset();
  await startLocal();
}

sync.onUnauthorized = () => {
  // The server revoked this session. Keep local data (it may have unsynced
  // edits) and ask for the password again to reconnect.
  void (async () => {
    await activate({ mode: "local" });
    await setMeta("reconnect", true);
  })();
};
