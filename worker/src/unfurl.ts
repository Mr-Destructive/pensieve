/**
 * Link previews: title, description, image and favicon for a URL, plus
 * richer data for tweets and YouTube. The browser can't read other sites
 * (CORS), so the Worker fetches the page and returns only metadata.
 *
 * Guard rails: http(s) only, no private/loopback hosts (checked again on
 * every redirect hop), a short timeout, and a size cap on what's read.
 */
import { detectEmbed, isPrivateHost, type Unfurl } from "../../src/lib/embedProviders";

const UA = "Mozilla/5.0 (compatible; PensieveLinkPreview/1.0)";
const TIMEOUT_MS = 7000;
const MAX_HTML = 700_000;
const MAX_IMAGE = 6_000_000;

export class UnfurlError extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message);
  }
}

export function checkTarget(raw: string | null): URL {
  if (!raw) throw new UnfurlError(400, "Missing url.");
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new UnfurlError(400, "Not a valid URL.");
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") throw new UnfurlError(400, "Only http(s) links can be previewed.");
  if (url.username || url.password) throw new UnfurlError(400, "Links with credentials can't be previewed.");
  if (isPrivateHost(url.hostname)) throw new UnfurlError(400, "Private addresses can't be previewed.");
  return url;
}

/** fetch with manual redirects, so every hop is checked against private hosts. */
async function safeFetch(start: URL, init: RequestInit = {}): Promise<{ res: Response; url: URL }> {
  let url = start;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  try {
    for (let hop = 0; hop < 5; hop++) {
      const res = await fetch(url.toString(), {
        ...init,
        redirect: "manual",
        signal: controller.signal,
        headers: { "user-agent": UA, "accept-language": "en", ...(init.headers ?? {}) },
      });
      if (res.status >= 300 && res.status < 400 && res.headers.get("location")) {
        url = checkTarget(new URL(res.headers.get("location")!, url).toString());
        await res.body?.cancel();
        continue;
      }
      return { res, url };
    }
    throw new UnfurlError(502, "Too many redirects.");
  } catch (error) {
    if (error instanceof UnfurlError) throw error;
    throw new UnfurlError(502, controller.signal.aborted ? "The site took too long to answer." : "Couldn't reach that site.");
  } finally {
    clearTimeout(timer);
  }
}

async function readCapped(res: Response, cap: number): Promise<Uint8Array> {
  const reader = res.body?.getReader();
  if (!reader) return new Uint8Array();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    size += value.byteLength;
    if (size >= cap) {
      await reader.cancel();
      break;
    }
  }
  const out = new Uint8Array(Math.min(size, cap));
  let offset = 0;
  for (const c of chunks) {
    const part = c.subarray(0, Math.min(c.byteLength, out.length - offset));
    out.set(part, offset);
    offset += part.byteLength;
    if (offset >= out.length) break;
  }
  return out;
}

/* ------------------------------------------------------------- HTML meta */

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", "#39": "'", hellip: "…", mdash: "—", ndash: "–", rsquo: "’", lsquo: "‘", rdquo: "”", ldquo: "“" };

export function decodeEntities(text: string): string {
  return text.replace(/&(#x[0-9a-f]+|#\d+|[a-z0-9]+);/gi, (whole, code: string) => {
    if (code[0] === "#") {
      const n = code[1].toLowerCase() === "x" ? parseInt(code.slice(2), 16) : parseInt(code.slice(1), 10);
      return Number.isFinite(n) && n > 0 && n < 0x110000 ? String.fromCodePoint(n) : whole;
    }
    return ENTITIES[code.toLowerCase()] ?? whole;
  });
}

function attrs(tag: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const m of tag.matchAll(/([a-zA-Z_:][-\w:.]*)\s*=\s*("([^"]*)"|'([^']*)'|([^\s"'>]+))/g)) {
    out[m[1].toLowerCase()] = decodeEntities(m[3] ?? m[4] ?? m[5] ?? "");
  }
  return out;
}

const clean = (text: string | undefined, max: number) => {
  const t = text?.replace(/\s+/g, " ").trim();
  if (!t) return undefined;
  return t.length > max ? `${t.slice(0, max - 1).trimEnd()}…` : t;
};

function absolute(href: string | undefined, base: URL): string | undefined {
  if (!href) return undefined;
  try {
    const u = new URL(href, base);
    return u.protocol === "http:" || u.protocol === "https:" ? u.toString() : undefined;
  } catch {
    return undefined;
  }
}

/** Pull the preview fields out of a page's <head>. */
export function parseHtmlMeta(html: string, base: URL): Omit<Unfurl, "url"> {
  const head = html.slice(0, html.search(/<\/head>/i) > 0 ? html.search(/<\/head>/i) : 200_000);
  const meta: Record<string, string> = {};
  for (const m of head.matchAll(/<meta\b[^>]*>/gi)) {
    const a = attrs(m[0]);
    const key = (a.property ?? a.name ?? a.itemprop ?? "").toLowerCase();
    if (key && a.content !== undefined && !(key in meta)) meta[key] = a.content;
  }
  let favicon: string | undefined;
  for (const m of head.matchAll(/<link\b[^>]*>/gi)) {
    const a = attrs(m[0]);
    const rel = (a.rel ?? "").toLowerCase().split(/\s+/);
    if (rel.includes("icon") || rel.includes("apple-touch-icon")) {
      favicon ??= absolute(a.href, base);
      if (rel.includes("apple-touch-icon")) favicon = absolute(a.href, base) ?? favicon;
    }
  }
  const titleTag = head.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1];
  return {
    title: clean(meta["og:title"] ?? meta["twitter:title"] ?? (titleTag ? decodeEntities(titleTag) : undefined), 200),
    description: clean(meta["og:description"] ?? meta["twitter:description"] ?? meta["description"], 320),
    site: clean(meta["og:site_name"] ?? meta["application-name"], 80),
    image: absolute(meta["og:image:secure_url"] ?? meta["og:image"] ?? meta["og:image:url"] ?? meta["twitter:image"] ?? meta["twitter:image:src"], base),
    favicon: favicon ?? new URL("/favicon.ico", base).toString(),
    author: clean(meta["author"] ?? meta["article:author"], 80),
  };
}

/* ------------------------------------------------------------- providers */

async function tweet(id: string, url: URL): Promise<Unfurl> {
  const token = ((Number(id) / 1e15) * Math.PI).toString(36).replace(/(0+|\.)/g, "");
  try {
    const { res } = await safeFetch(new URL(`https://cdn.syndication.twimg.com/tweet-result?id=${id}&lang=en&token=${token}`));
    if (res.ok) {
      const data = (await res.json()) as {
        text?: string;
        created_at?: string;
        display_text_range?: [number, number];
        user?: { name?: string; screen_name?: string; profile_image_url_https?: string };
        mediaDetails?: { media_url_https?: string; type?: string }[];
        photos?: { url?: string }[];
        video?: { poster?: string };
        entities?: { urls?: { url: string; expanded_url: string; display_url: string }[] };
      };
      if (data.text || data.user) {
        let text = data.text ?? "";
        if (data.display_text_range) text = [...text].slice(data.display_text_range[0], data.display_text_range[1]).join("");
        for (const u of data.entities?.urls ?? []) text = text.split(u.url).join(u.display_url);
        const photos = (data.mediaDetails ?? []).map((m) => m.media_url_https).filter((x): x is string => !!x);
        if (!photos.length) for (const p of data.photos ?? []) if (p.url) photos.push(p.url);
        if (!photos.length && data.video?.poster) photos.push(data.video.poster);
        return {
          url: url.toString(),
          kind: "tweet",
          provider: "x",
          site: "X",
          author: data.user?.name,
          authorHandle: data.user?.screen_name,
          authorAvatar: data.user?.profile_image_url_https?.replace("_normal.", "_bigger."),
          text: decodeEntities(text).trim(),
          date: data.created_at,
          photos: photos.slice(0, 4),
          title: data.user?.name ? `${data.user.name} on X` : "Post on X",
          description: decodeEntities(text).trim().slice(0, 300),
        };
      }
    }
  } catch {
    /* fall back to oEmbed */
  }
  const { res } = await safeFetch(new URL(`https://publish.twitter.com/oembed?omit_script=1&dnt=true&url=${encodeURIComponent(url.toString())}`));
  if (!res.ok) throw new UnfurlError(404, "That post couldn't be loaded (deleted or private?).");
  const o = (await res.json()) as { author_name?: string; author_url?: string; html?: string };
  const para = o.html?.match(/<p[^>]*>([\s\S]*?)<\/p>/i)?.[1] ?? "";
  const text = decodeEntities(para.replace(/<br\s*\/?>/gi, "\n").replace(/<[^>]+>/g, "")).trim();
  const date = o.html?.match(/<a [^>]*>([^<]+)<\/a>\s*<\/blockquote>/i)?.[1];
  return {
    url: url.toString(),
    kind: "tweet",
    provider: "x",
    site: "X",
    author: o.author_name,
    authorHandle: o.author_url?.split("/").pop(),
    text,
    date: date ? new Date(date).toString() !== "Invalid Date" ? new Date(date).toISOString() : undefined : undefined,
    title: o.author_name ? `${o.author_name} on X` : "Post on X",
    description: text.slice(0, 300),
  };
}

async function oembed(endpoint: string, url: URL): Promise<Partial<Unfurl>> {
  try {
    const { res } = await safeFetch(new URL(`${endpoint}?format=json&url=${encodeURIComponent(url.toString())}`));
    if (!res.ok) return {};
    const o = (await res.json()) as { title?: string; author_name?: string; thumbnail_url?: string; provider_name?: string };
    return { title: clean(o.title, 200), author: clean(o.author_name, 80), image: o.thumbnail_url, site: o.provider_name };
  } catch {
    return {};
  }
}

export async function unfurl(target: URL): Promise<Unfurl> {
  const embed = detectEmbed(target.toString());
  if (embed.kind === "tweet" && embed.id) return tweet(embed.id, target);

  const base: Unfurl = { url: target.toString(), kind: embed.kind, provider: embed.provider };
  if (embed.provider === "youtube") {
    const o = await oembed("https://www.youtube.com/oembed", target);
    return { ...base, ...o, site: "YouTube", image: embed.thumbnail ?? o.image, favicon: "https://www.youtube.com/favicon.ico" };
  }
  if (embed.provider === "vimeo") {
    const o = await oembed("https://vimeo.com/api/oembed.json", target);
    if (o.title) return { ...base, ...o, site: "Vimeo", favicon: "https://vimeo.com/favicon.ico" };
  }

  const { res, url } = await safeFetch(target, { headers: { accept: "text/html,application/xhtml+xml;q=0.9,image/*;q=0.8,*/*;q=0.5" } });
  const type = res.headers.get("content-type") ?? "";
  if (type.startsWith("image/")) {
    await res.body?.cancel();
    return { ...base, kind: "image", provider: "image", image: url.toString(), title: decodeURIComponent(url.pathname.split("/").pop() || url.hostname) };
  }
  if (!res.ok) {
    await res.body?.cancel();
    throw new UnfurlError(res.status === 404 ? 404 : 502, `The site answered ${res.status}.`);
  }
  if (!/html|xml/.test(type) && type) {
    await res.body?.cancel();
    return { ...base, title: decodeURIComponent(url.pathname.split("/").pop() || url.hostname), site: url.hostname.replace(/^www\./, "") };
  }
  const html = new TextDecoder("utf-8").decode(await readCapped(res, MAX_HTML));
  const meta = parseHtmlMeta(html, url);
  return { ...base, ...meta, site: meta.site ?? url.hostname.replace(/^www\./, "") };
}

/** Proxy an image's bytes so the browser can shrink it and keep it in the note. */
export async function fetchImage(target: URL): Promise<Response> {
  const { res } = await safeFetch(target, { headers: { accept: "image/avif,image/webp,image/png,image/jpeg,image/*;q=0.8" } });
  const type = res.headers.get("content-type") ?? "";
  if (!res.ok || !type.startsWith("image/")) {
    await res.body?.cancel();
    throw new UnfurlError(415, "That link isn't an image.");
  }
  const declared = Number(res.headers.get("content-length") ?? 0);
  if (declared > MAX_IMAGE) {
    await res.body?.cancel();
    throw new UnfurlError(413, "That image is too large.");
  }
  const bytes = await readCapped(res, MAX_IMAGE + 1);
  if (bytes.byteLength > MAX_IMAGE) throw new UnfurlError(413, "That image is too large.");
  return new Response(bytes, {
    headers: {
      "content-type": type,
      "cache-control": "private, max-age=86400",
      "x-content-type-options": "nosniff",
      "content-security-policy": "default-src 'none'; sandbox",
    },
  });
}

/** Wrap a handler with the Workers edge cache when it exists (not in tests). */
export async function withEdgeCache(request: Request, make: () => Promise<Response>): Promise<Response> {
  const cache = (globalThis as unknown as { caches?: { default?: Cache } }).caches?.default;
  if (!cache) return make();
  const key = new Request(request.url, { method: "GET" });
  const hit = await cache.match(key);
  if (hit) return hit;
  const res = await make();
  if (res.ok) {
    const copy = new Response(res.clone().body, res);
    copy.headers.set("cache-control", "public, max-age=86400");
    await cache.put(key, copy).catch(() => {});
  }
  return res;
}
