/**
 * Which kind of embed a URL becomes. Pure (no DOM), shared by the web app and
 * the Worker's link-preview endpoint.
 *
 * - "video"/"player": a preview card with a play button; the real iframe
 *   loads only when you press play, so opening a note never pings YouTube
 *   (or anyone) by itself.
 * - "tweet": a static card (author, text, photos) -- no Twitter script.
 * - "image": a direct image link.
 * - "link": a bookmark card from the page's title/description/image.
 */

export type EmbedKind = "video" | "player" | "tweet" | "image" | "link";

export type EmbedTarget = {
  kind: EmbedKind;
  provider: string;
  /** Provider-specific id (video id, tweet id). */
  id?: string;
  /** The iframe to load on play, for video/player kinds. */
  embedUrl?: string;
  /** Aspect ratio (width / height) of the player. */
  ratio?: number;
  /** A thumbnail we can know without fetching anything. */
  thumbnail?: string;
};

const IMAGE_EXT = /\.(png|jpe?g|gif|webp|avif|svg)(\?.*)?$/i;

export function normalizeUrl(raw: string): string | null {
  const text = raw.trim();
  if (!text || /\s/.test(text)) return null;
  const candidate = /^[a-z][a-z0-9+.-]*:/i.test(text) ? text : /^[\w-]+(\.[\w-]+)+(\/|$)/.test(text) ? `https://${text}` : null;
  if (!candidate) return null;
  try {
    const url = new URL(candidate);
    if (url.protocol !== "http:" && url.protocol !== "https:") return null;
    if (!url.hostname.includes(".") && url.hostname !== "localhost") return null;
    return url.toString();
  } catch {
    return null;
  }
}

const host = (url: URL) => url.hostname.replace(/^(www\.|m\.|mobile\.)/, "");

export function youtubeId(url: URL): string | null {
  const h = host(url);
  let id: string | null = null;
  if (h === "youtu.be") id = url.pathname.slice(1).split("/")[0];
  else if (h === "youtube.com" || h === "music.youtube.com" || h === "youtube-nocookie.com") {
    if (url.pathname === "/watch") id = url.searchParams.get("v");
    else {
      const m = url.pathname.match(/^\/(embed|shorts|live|v)\/([^/?#]+)/);
      if (m) id = m[2];
    }
  }
  return id && /^[\w-]{6,20}$/.test(id) ? id : null;
}

function youtubeStart(url: URL): number {
  const t = url.searchParams.get("t") ?? url.searchParams.get("start");
  if (!t) return 0;
  if (/^\d+$/.test(t)) return Number(t);
  const m = t.match(/^(?:(\d+)h)?(?:(\d+)m)?(?:(\d+)s)?$/);
  return m ? Number(m[1] ?? 0) * 3600 + Number(m[2] ?? 0) * 60 + Number(m[3] ?? 0) : 0;
}

export function tweetId(url: URL): string | null {
  const h = host(url);
  if (!["twitter.com", "x.com", "fxtwitter.com", "vxtwitter.com"].includes(h)) return null;
  const m = url.pathname.match(/^\/[^/]+\/status(?:es)?\/(\d{1,25})/);
  return m ? m[1] : null;
}

export function detectEmbed(raw: string): EmbedTarget {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return { kind: "link", provider: "web" };
  }
  const h = host(url);

  const yt = youtubeId(url);
  if (yt) {
    const start = youtubeStart(url);
    const shorts = url.pathname.startsWith("/shorts/");
    return {
      kind: "video",
      provider: "youtube",
      id: yt,
      embedUrl: `https://www.youtube-nocookie.com/embed/${yt}?autoplay=1&rel=0${start ? `&start=${start}` : ""}`,
      ratio: shorts ? 9 / 16 : 16 / 9,
      thumbnail: `https://i.ytimg.com/vi/${yt}/hqdefault.jpg`,
    };
  }

  const tw = tweetId(url);
  if (tw) return { kind: "tweet", provider: "x", id: tw };

  if (h === "vimeo.com" || h === "player.vimeo.com") {
    const m = url.pathname.match(/\/(?:video\/)?(\d{5,12})/);
    if (m) return { kind: "video", provider: "vimeo", id: m[1], embedUrl: `https://player.vimeo.com/video/${m[1]}?autoplay=1&dnt=1`, ratio: 16 / 9 };
  }
  if (h === "loom.com") {
    const m = url.pathname.match(/^\/(?:share|embed)\/([\w-]{10,})/);
    if (m) return { kind: "video", provider: "loom", id: m[1], embedUrl: `https://www.loom.com/embed/${m[1]}?autoplay=1`, ratio: 16 / 9 };
  }
  if (h === "open.spotify.com") {
    const m = url.pathname.match(/^\/(?:intl-[\w-]+\/)?(track|album|playlist|episode|show|artist)\/(\w+)/);
    if (m) {
      const tall = m[1] !== "track" && m[1] !== "episode";
      return { kind: "player", provider: "spotify", id: m[2], embedUrl: `https://open.spotify.com/embed/${m[1]}/${m[2]}`, ratio: tall ? 4 / 3 : 4 };
    }
  }
  if (h === "figma.com" && /^\/(file|design|board|proto)\//.test(url.pathname)) {
    return { kind: "player", provider: "figma", embedUrl: `https://www.figma.com/embed?embed_host=pensieve&url=${encodeURIComponent(url.toString())}`, ratio: 16 / 10 };
  }
  if (h === "codepen.io") {
    const m = url.pathname.match(/^\/([^/]+)\/(?:pen|full|details)\/(\w+)/);
    if (m) return { kind: "player", provider: "codepen", id: m[2], embedUrl: `https://codepen.io/${m[1]}/embed/${m[2]}?default-tab=result`, ratio: 4 / 3 };
  }
  if (IMAGE_EXT.test(url.pathname)) return { kind: "image", provider: "image" };
  return { kind: "link", provider: "web" };
}

/** What the link-preview endpoint returns. Every field is optional. */
export type Unfurl = {
  url: string;
  kind?: EmbedKind;
  provider?: string;
  title?: string;
  description?: string;
  site?: string;
  /** Preview image (absolute URL). */
  image?: string;
  favicon?: string;
  author?: string;
  authorHandle?: string;
  authorAvatar?: string;
  /** Tweet text. */
  text?: string;
  /** ISO date (tweets). */
  date?: string;
  photos?: string[];
};

/** Hosts a link preview must never fetch (no reaching into private networks). */
export function isPrivateHost(hostname: string): boolean {
  const h = hostname.toLowerCase().replace(/^\[|\]$/g, "");
  if (h === "localhost" || h.endsWith(".localhost") || h.endsWith(".local") || h.endsWith(".internal") || h.endsWith(".lan")) return true;
  if (!h.includes(".") && !h.includes(":")) return true;
  if (h.includes(":")) return h === "::1" || h.startsWith("fc") || h.startsWith("fd") || h.startsWith("fe80") || h.startsWith("::ffff:");
  const m = h.match(/^(\d+)\.(\d+)\.(\d+)\.(\d+)$/);
  if (!m) return false;
  const [a, b] = [Number(m[1]), Number(m[2])];
  return a === 0 || a === 10 || a === 127 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127) || a >= 224;
}
