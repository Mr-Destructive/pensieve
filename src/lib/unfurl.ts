import type { Unfurl } from "./embedProviders";

/**
 * Link previews come from the Worker (`/api/unfurl`), because a browser
 * can't read other sites. Preview images are fetched once through the
 * Worker, shrunk, and stored inside the note (encrypted like everything
 * else), so a note with embeds opens offline and doesn't call out to
 * YouTube or X every time it's viewed.
 */

const memo = new Map<string, Promise<Unfurl>>();

export function fetchUnfurl(url: string): Promise<Unfurl> {
  let hit = memo.get(url);
  if (!hit) {
    hit = fetch(`/api/unfurl?url=${encodeURIComponent(url)}`).then(async (res) => {
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error((body as { error?: string }).error ?? `Preview failed (${res.status})`);
      return body as Unfurl;
    });
    hit.catch(() => memo.delete(url));
    memo.set(url, hit);
  }
  return hit;
}

/** Fetch an image through the Worker and shrink it to a data URL; null if that fails. */
export async function inlineImage(src: string | undefined | null, maxSize = 720, quality = 0.8): Promise<string | null> {
  if (!src) return null;
  if (src.startsWith("data:")) return src;
  try {
    const res = await fetch(`/api/unfurl/image?url=${encodeURIComponent(src)}`);
    if (!res.ok) return null;
    const blob = await res.blob();
    if (blob.type === "image/svg+xml" || blob.type === "image/gif") {
      if (blob.size > 400_000) return null;
      return await new Promise((resolve) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result));
        reader.onerror = () => resolve(null);
        reader.readAsDataURL(blob);
      });
    }
    const bitmap = await createImageBitmap(blob);
    const scale = Math.min(1, maxSize / Math.max(bitmap.width, bitmap.height));
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(bitmap.width * scale));
    canvas.height = Math.max(1, Math.round(bitmap.height * scale));
    canvas.getContext("2d")!.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    bitmap.close();
    return canvas.toDataURL(blob.type === "image/png" ? "image/png" : "image/jpeg", quality);
  } catch {
    return null;
  }
}

/** Everything an embed node stores, previews already inlined. */
export async function resolveEmbed(url: string): Promise<Partial<Unfurl> & { status: "ready" | "error"; error?: string }> {
  try {
    const data = await fetchUnfurl(url);
    const [image, favicon, authorAvatar, ...photos] = await Promise.all([
      inlineImage(data.image, data.kind === "link" ? 480 : 720),
      inlineImage(data.favicon, 64, 0.9),
      inlineImage(data.authorAvatar, 96, 0.9),
      ...(data.photos ?? []).slice(0, 4).map((p) => inlineImage(p, 800)),
    ]);
    return {
      ...data,
      image: image ?? data.image,
      favicon: favicon ?? undefined,
      authorAvatar: authorAvatar ?? data.authorAvatar,
      photos: photos.map((p, i) => p ?? data.photos![i]),
      status: "ready",
    };
  } catch (error) {
    return { status: "error", error: error instanceof Error ? error.message : String(error) };
  }
}
