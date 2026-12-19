import type { Sealed } from "../crypto/vault";

/**
 * Client for the Pensieve API. Same origin in production (one Worker serves
 * the app and the API); Vite proxies `/api` to `wrangler dev` locally.
 */

const BASE = (import.meta.env.VITE_API_BASE as string | undefined) ?? "";

export class ApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
    this.name = "ApiError";
  }
}

/** Offline or the server is unreachable: not an error worth alarming anyone. */
export const isOffline = (error: unknown) => error instanceof ApiError && error.status === 0;

async function request<T>(path: string, init: RequestInit & { token?: string } = {}): Promise<T> {
  const headers: Record<string, string> = { ...(init.headers as Record<string, string> | undefined) };
  if (init.body) headers["content-type"] = "application/json";
  if (init.token) headers.authorization = `Bearer ${init.token}`;

  let response: Response;
  try {
    response = await fetch(`${BASE}${path}`, { ...init, headers });
  } catch {
    throw new ApiError("You're offline. Changes are saved on this device and will sync later.", 0);
  }

  let body: unknown = null;
  try {
    body = await response.json();
  } catch {
    /* non-JSON: handled by status below */
  }
  if (!response.ok) {
    const message = (body as { error?: unknown })?.error;
    throw new ApiError(typeof message === "string" ? message : `Request failed (${response.status}).`, response.status);
  }
  return body as T;
}

const deviceName = (): string => {
  const ua = navigator.userAgent;
  const os = /Android/.test(ua) ? "Android" : /iPhone|iPad/.test(ua) ? "iOS" : /Mac/.test(ua) ? "macOS" : /Win/.test(ua) ? "Windows" : /Linux/.test(ua) ? "Linux" : "Device";
  const browser = /Firefox/.test(ua) ? "Firefox" : /Edg\//.test(ua) ? "Edge" : /Chrome/.test(ua) ? "Chrome" : /Safari/.test(ua) ? "Safari" : "Browser";
  return `${browser} on ${os}`;
};

/**
 * How to prove you may change a share: the manage key it was created with
 * (no account needed), or, for shares made before anonymous sharing, the
 * account's session token.
 */
export type ShareAuth = { manage: string } | { token: string };

const shareAuthInit = (auth: ShareAuth): { token?: string; headers?: Record<string, string> } =>
  "manage" in auth ? { headers: { "x-share-manage": auth.manage } } : { token: auth.token };

export const api = {
  register: (username: string, authKey: string, wrappedVaultKey: Sealed) =>
    request<{ token: string; username: string }>("/api/auth/register", {
      method: "POST",
      body: JSON.stringify({ username, authKey, wrappedVaultKey, device: deviceName() }),
    }),

  login: (username: string, authKey: string) =>
    request<{ token: string; username: string; wrappedVaultKey: Sealed }>("/api/auth/login", {
      method: "POST",
      body: JSON.stringify({ username, authKey, device: deviceName() }),
    }),

  logout: (token: string) => request<{ ok: true }>("/api/auth/logout", { method: "POST", token }),

  pull: (token: string, since: number) =>
    request<{
      items: { id: string; kind: string; blob: string; deleted: boolean; seq: number; updatedAt: number }[];
      cursor: number;
      more: boolean;
    }>(`/api/sync?since=${since}`, { token }),

  putShare: (id: string, data: Sealed, kdf: { salt: string; iterations: number } | null, auth: ShareAuth) =>
    request<{ ok: true; updatedAt: number }>(`/api/shares/${id}`, { method: "PUT", ...shareAuthInit(auth), body: JSON.stringify({ data, kdf }) }),

  deleteShare: (id: string, auth: ShareAuth) => request<{ ok: true }>(`/api/shares/${id}`, { method: "DELETE", ...shareAuthInit(auth) }),

  getShare: (id: string) =>
    request<{ data: Sealed; kdf: { salt: string; iterations: number } | null; updatedAt: number }>(`/api/shares/${id}`),

  push: (token: string, items: { id: string; kind: string; blob: string; deleted: boolean; baseSeq: number }[]) =>
    request<{
      results: (
        | { id: string; status: "ok"; seq: number }
        | { id: string; status: "conflict"; current: { seq: number; blob: string; deleted: boolean; kind: string } | null }
      )[];
    }>("/api/sync/push", { method: "POST", token, body: JSON.stringify({ items }) }),
};
