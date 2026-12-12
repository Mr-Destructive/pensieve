import type { Envelope } from "../crypto/envelope";

/**
 * Client for the Drawkey control plane.
 *
 * The server is treated as untrusted: it hands back ciphertext, and every
 * value it returns is validated before it is used. A hostile or buggy server
 * must not be able to crash the app or trick it into trusting plaintext.
 */

const BASE = (import.meta.env.VITE_API_BASE as string | undefined) ?? "http://127.0.0.1:8787";

export class ApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
    this.name = "ApiError";
  }
}

/** The document changed under us; the caller should reload before retrying. */
export class StaleRevisionError extends ApiError {
  constructor() {
    super("This document changed elsewhere.", 409);
    this.name = "StaleRevisionError";
  }
}

export class NotAuthorisedError extends ApiError {
  constructor() {
    super("You do not have permission to write to this document.", 401);
    this.name = "NotAuthorisedError";
  }
}

export type StoredDoc = {
  slug: string;
  envelope: Envelope;
  revision: number;
  updatedAt: number;
};

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  let response: Response;
  try {
    response = await fetch(`${BASE}${path}`, init);
  } catch {
    throw new ApiError("Could not reach the server. Are the API and this app both running?", 0);
  }

  let body: unknown = null;
  try {
    body = await response.json();
  } catch {
    // A non-JSON body is a server fault; fall through to the status check.
  }

  if (!response.ok) {
    const message =
      typeof (body as { error?: unknown })?.error === "string"
        ? (body as { error: string }).error
        : `Request failed (${response.status}).`;

    if (response.status === 401) throw new NotAuthorisedError();
    if (response.status === 409 && message.toLowerCase().includes("changed")) {
      throw new StaleRevisionError();
    }
    throw new ApiError(message, response.status);
  }

  return body as T;
}

const jsonInit = (method: string, body: unknown, extra: RequestInit = {}): RequestInit => ({
  method,
  headers: { "content-type": "application/json", ...(extra.headers ?? {}) },
  body: JSON.stringify(body),
  ...extra,
});

export function createDoc(slug: string, envelope: Envelope, writeSecretHash: string): Promise<{ slug: string; revision: number }> {
  return request("/api/docs", jsonInit("POST", { slug, envelope, writeSecretHash }));
}

export function readDoc(slug: string): Promise<StoredDoc> {
  return request(`/api/docs/${encodeURIComponent(slug)}`);
}

export function updateDoc(
  slug: string,
  envelope: Envelope,
  baseRevision: number,
  writeToken: string,
): Promise<{ slug: string; revision: number }> {
  return request(
    `/api/docs/${encodeURIComponent(slug)}`,
    jsonInit("PUT", { envelope, baseRevision }, { headers: { authorization: `Bearer ${writeToken}` } }),
  );
}

export const apiBase = BASE;
