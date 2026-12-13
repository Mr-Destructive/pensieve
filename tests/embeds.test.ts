import { describe, expect, it } from "vitest";
import { detectEmbed, isPrivateHost, normalizeUrl } from "../src/lib/embedProviders";
import { checkTarget, decodeEntities, parseHtmlMeta } from "../worker/src/unfurl";
import { docToMarkdown, docText } from "../src/lib/text";
import { markdownToDoc } from "../src/lib/backup";

describe("detectEmbed", () => {
  it("recognises YouTube in all its shapes, keeping the start time", () => {
    for (const url of [
      "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
      "https://youtu.be/dQw4w9WgXcQ",
      "https://m.youtube.com/watch?v=dQw4w9WgXcQ&list=x",
      "https://www.youtube.com/shorts/dQw4w9WgXcQ",
      "https://www.youtube.com/embed/dQw4w9WgXcQ",
    ]) {
      const e = detectEmbed(url);
      expect(e.kind).toBe("video");
      expect(e.id).toBe("dQw4w9WgXcQ");
      expect(e.embedUrl).toContain("youtube-nocookie.com/embed/dQw4w9WgXcQ");
    }
    expect(detectEmbed("https://youtu.be/dQw4w9WgXcQ?t=1m30s").embedUrl).toContain("start=90");
    expect(detectEmbed("https://www.youtube.com/shorts/dQw4w9WgXcQ").ratio).toBeLessThan(1);
  });

  it("recognises posts on X / Twitter", () => {
    expect(detectEmbed("https://x.com/jack/status/20")).toMatchObject({ kind: "tweet", id: "20" });
    expect(detectEmbed("https://twitter.com/NASA/status/1735365837584457780?s=20")).toMatchObject({ kind: "tweet", id: "1735365837584457780" });
    expect(detectEmbed("https://x.com/jack").kind).toBe("link");
  });

  it("knows the other players, images, and falls back to a bookmark", () => {
    expect(detectEmbed("https://vimeo.com/76979871")).toMatchObject({ kind: "video", provider: "vimeo" });
    expect(detectEmbed("https://www.loom.com/share/0281766fa2d04bb788eaf19e65135184")).toMatchObject({ kind: "video", provider: "loom" });
    expect(detectEmbed("https://open.spotify.com/track/4uLU6hMCjMI75M1A2tKUQC")).toMatchObject({ kind: "player", provider: "spotify" });
    expect(detectEmbed("https://www.figma.com/design/abc/My-file")).toMatchObject({ kind: "player", provider: "figma" });
    expect(detectEmbed("https://codepen.io/someone/pen/abcXYZ")).toMatchObject({ kind: "player", provider: "codepen" });
    expect(detectEmbed("https://example.com/cat.JPG?x=1").kind).toBe("image");
    expect(detectEmbed("https://obsidian.md").kind).toBe("link");
  });
});

describe("normalizeUrl", () => {
  it("accepts links, adds https to bare domains, rejects the rest", () => {
    expect(normalizeUrl(" https://example.com/a ")).toBe("https://example.com/a");
    expect(normalizeUrl("example.com/path")).toBe("https://example.com/path");
    expect(normalizeUrl("javascript:alert(1)")).toBeNull();
    expect(normalizeUrl("hello world")).toBeNull();
    expect(normalizeUrl("notalink")).toBeNull();
  });
});

describe("link preview guard rails", () => {
  it("refuses private and local addresses", () => {
    for (const h of ["localhost", "127.0.0.1", "10.1.2.3", "192.168.0.10", "172.20.1.1", "169.254.169.254", "[::1]", "router.local", "intranet"]) {
      expect(isPrivateHost(h), h).toBe(true);
    }
    for (const h of ["example.com", "8.8.8.8", "172.32.0.1"]) expect(isPrivateHost(h), h).toBe(false);
    expect(() => checkTarget("http://127.0.0.1:8091/")).toThrow(/Private/);
    expect(() => checkTarget("file:///etc/passwd")).toThrow(/http/);
    expect(() => checkTarget("https://user:pw@example.com")).toThrow(/credentials/);
    expect(checkTarget("https://example.com/x").hostname).toBe("example.com");
  });
});

describe("parseHtmlMeta", () => {
  const base = new URL("https://blog.example.com/posts/1");
  it("reads Open Graph, falls back to <title>, resolves relative URLs", () => {
    const html = `<!doctype html><html><head>
      <title>Fallback &amp; title</title>
      <meta property="og:title" content="The &quot;real&quot; title">
      <meta name="description" content="Plain description">
      <meta property="og:image" content="/img/cover.png">
      <meta property="og:site_name" content="Example Blog">
      <link rel="icon" href="/favicon.svg">
    </head><body><meta property="og:title" content="ignored"></body></html>`;
    const m = parseHtmlMeta(html, base);
    expect(m.title).toBe('The "real" title');
    expect(m.description).toBe("Plain description");
    expect(m.image).toBe("https://blog.example.com/img/cover.png");
    expect(m.site).toBe("Example Blog");
    expect(m.favicon).toBe("https://blog.example.com/favicon.svg");
  });

  it("copes with a bare page", () => {
    const m = parseHtmlMeta("<html><head><title>  Just a\n title </title></head></html>", base);
    expect(m.title).toBe("Just a title");
    expect(m.favicon).toBe("https://blog.example.com/favicon.ico");
    expect(m.image).toBeUndefined();
  });

  it("decodes entities", () => {
    expect(decodeEntities("a &amp; b &#39;c&#39; &#x2014; &hellip;")).toBe("a & b 'c' — …");
  });
});

describe("embeds in text and markdown", () => {
  const doc = {
    type: "doc",
    content: [
      { type: "paragraph", content: [{ type: "text", text: "Watch:" }] },
      { type: "embed", attrs: { url: "https://youtu.be/dQw4w9WgXcQ", kind: "video", provider: "youtube", title: "Never Gonna Give You Up" } },
      { type: "embed", attrs: { url: "https://obsidian.md/", kind: "link", provider: "web", title: "Obsidian" } },
    ],
  };
  it("are searchable and export Obsidian-style", () => {
    expect(docText(doc)).toContain("Never Gonna Give You Up");
    const md = docToMarkdown(doc, { titleOf: () => "", drawingPath: () => "" });
    expect(md).toContain("![Never Gonna Give You Up](https://youtu.be/dQw4w9WgXcQ)");
    expect(md).toContain("[Obsidian](https://obsidian.md/)");
  });
  it("come back as embeds when importing markdown", () => {
    const back = markdownToDoc("![](https://www.youtube.com/watch?v=dQw4w9WgXcQ)\n![cat](https://example.com/cat.png)\n");
    expect(back.content?.[0]).toMatchObject({ type: "embed", attrs: { kind: "video", provider: "youtube" } });
    expect(back.content?.[1]).toMatchObject({ type: "image", attrs: { src: "https://example.com/cat.png" } });
  });
});
