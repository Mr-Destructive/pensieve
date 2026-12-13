import { Node, mergeAttributes, type Editor } from "@tiptap/core";
import { NodeViewWrapper, ReactNodeViewRenderer, type NodeViewProps } from "@tiptap/react";
import { useEffect, useState } from "react";
import { detectEmbed, normalizeUrl, type EmbedKind } from "../lib/embedProviders";
import { resolveEmbed } from "../lib/unfurl";

/**
 * Rich embeds inside a text block: YouTube/Vimeo/Loom/Spotify/Figma/CodePen
 * players, X posts, and bookmark cards for any other website.
 *
 * Paste a link on an empty line (or on the canvas) and it becomes a card.
 * Players stay a still preview until you press play.
 */

export type EmbedAttrs = {
  url: string;
  kind: EmbedKind;
  provider: string;
  status: "loading" | "ready" | "error";
  title: string | null;
  description: string | null;
  site: string | null;
  image: string | null;
  favicon: string | null;
  author: string | null;
  authorHandle: string | null;
  authorAvatar: string | null;
  text: string | null;
  date: string | null;
  photos: string[] | null;
};

const ATTRS: (keyof EmbedAttrs)[] = ["url", "kind", "provider", "status", "title", "description", "site", "image", "favicon", "author", "authorHandle", "authorAvatar", "text", "date", "photos"];

/** Attributes for a freshly pasted link, before its preview loads. */
export function embedAttrsFor(url: string): Partial<EmbedAttrs> {
  const target = detectEmbed(url);
  return { url, kind: target.kind, provider: target.provider, status: "loading", image: target.thumbnail ?? null };
}

/** Doc for a text block holding just this embed. */
export function embedDoc(url: string) {
  return { type: "doc", content: [{ type: "embed", attrs: embedAttrsFor(url) }] };
}

declare module "@tiptap/core" {
  interface Commands<ReturnType> {
    embed: {
      /** Insert a link as an embed card (or an image, for image links). */
      insertEmbed: (url: string) => ReturnType;
    };
  }
}

const hostOf = (url: string) => {
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return url;
  }
};

const PROVIDER_LABEL: Record<string, string> = { youtube: "YouTube", vimeo: "Vimeo", loom: "Loom", spotify: "Spotify", figma: "Figma", codepen: "CodePen", x: "X" };

function formatDate(iso: string | null) {
  if (!iso) return "";
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? "" : d.toLocaleDateString(undefined, { year: "numeric", month: "short", day: "numeric" });
}

function SiteIcon({ favicon, url }: { favicon: string | null; url: string }) {
  const [broken, setBroken] = useState(false);
  if (favicon && !broken) return <img className="embed-favicon" src={favicon} alt="" onError={() => setBroken(true)} />;
  return <span className="embed-favicon embed-favicon--letter">{hostOf(url).charAt(0).toUpperCase()}</span>;
}

function PlayIcon() {
  return (
    <svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true">
      <path d="M8 5.5v13a1 1 0 0 0 1.5.86l10.5-6.5a1 1 0 0 0 0-1.72L9.5 4.64A1 1 0 0 0 8 5.5z" fill="currentColor" />
    </svg>
  );
}

function XLogo() {
  return (
    <svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true">
      <path fill="currentColor" d="M17.75 3h3.07l-6.7 7.66L22 21h-6.17l-4.83-6.32L5.47 21H2.4l7.17-8.2L2 3h6.33l4.37 5.78L17.75 3zm-1.08 16.2h1.7L7.4 4.73H5.58L16.67 19.2z" />
    </svg>
  );
}

function EmbedView({ node, updateAttributes, editor, selected, deleteNode, getPos }: NodeViewProps) {
  const a = node.attrs as EmbedAttrs;
  const [playing, setPlaying] = useState(false);
  const target = detectEmbed(a.url);

  // Fetch the preview once; the result (images included) is saved in the note.
  useEffect(() => {
    if (a.status !== "loading") return;
    let live = true;
    void resolveEmbed(a.url).then((data) => {
      if (!live) return;
      const patch: Partial<EmbedAttrs> = { status: data.status };
      for (const key of ATTRS) {
        if (key === "url" || key === "status") continue;
        const v = (data as Record<string, unknown>)[key];
        if (v !== undefined && v !== null && v !== "") (patch as Record<string, unknown>)[key] = v;
      }
      // An image link: swap the card for a plain image.
      if (data.status === "ready" && data.kind === "image" && data.image) {
        const pos = typeof getPos === "function" ? getPos() : undefined;
        if (typeof pos === "number") {
          editor
            .chain()
            .command(({ tr }) => {
              tr.replaceWith(pos, pos + node.nodeSize, editor.schema.nodes.image.create({ src: data.image, alt: a.title ?? null }));
              return true;
            })
            .run();
          return;
        }
      }
      updateAttributes(patch);
    });
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [a.url, a.status]);

  const editable = editor.isEditable;
  const site = a.site ?? PROVIDER_LABEL[a.provider] ?? hostOf(a.url);
  const title = a.title || (a.status === "loading" ? "Loading preview…" : hostOf(a.url));

  const tools = editable && selected && (
    <span className="embed-tools" contentEditable={false}>
      <button type="button" onMouseDown={(e) => e.preventDefault()} onClick={() => window.open(a.url, "_blank", "noopener,noreferrer")}>
        Open
      </button>
      <button type="button" onMouseDown={(e) => e.preventDefault()} onClick={() => convertToLink(editor, getPos, node.nodeSize, a)}>
        Show as link
      </button>
      {a.status === "error" && (
        <button type="button" onMouseDown={(e) => e.preventDefault()} onClick={() => updateAttributes({ status: "loading" })}>
          Retry
        </button>
      )}
      <button type="button" onMouseDown={(e) => e.preventDefault()} onClick={() => deleteNode()} aria-label="Remove embed">
        Remove
      </button>
    </span>
  );

  let body: React.ReactNode;
  if ((a.kind === "video" || a.kind === "player") && target.embedUrl) {
    const ratio = target.ratio ?? 16 / 9;
    const compact = a.kind === "player" && ratio >= 3;
    body = (
      <div className={`embed embed--player embed--${a.provider}`}>
        <div className="embed-stage" style={{ aspectRatio: compact ? "auto" : String(ratio), height: compact ? 152 : undefined }}>
          {playing ? (
            <iframe
              src={target.embedUrl}
              title={title}
              allow="autoplay; encrypted-media; picture-in-picture; fullscreen; clipboard-write"
              allowFullScreen
              referrerPolicy="strict-origin-when-cross-origin"
            />
          ) : (
            <button type="button" className="embed-cover" data-embed-click="" onClick={() => setPlaying(true)} aria-label={`Play ${title}`}>
              {a.image ? <img src={a.image} alt="" draggable={false} /> : <span className="embed-cover-blank">{PROVIDER_LABEL[a.provider] ?? site}</span>}
              <span className="embed-play">
                <PlayIcon />
              </span>
            </button>
          )}
        </div>
        <a className="embed-caption" href={a.url} target="_blank" rel="noopener noreferrer">
          <SiteIcon favicon={a.favicon} url={a.url} />
          <span className="embed-caption-title">{title}</span>
          <span className="embed-caption-site">{[a.author, site].filter(Boolean).join(" · ")}</span>
        </a>
      </div>
    );
  } else if (a.kind === "tweet" && a.status !== "error") {
    const photos = a.photos ?? [];
    body = (
      <a className="embed embed--tweet" href={a.url} target="_blank" rel="noopener noreferrer">
        <span className="tweet-head">
          {a.authorAvatar ? <img className="tweet-avatar" src={a.authorAvatar} alt="" /> : <span className="tweet-avatar tweet-avatar--blank" />}
          <span className="tweet-who">
            <strong>{a.author ?? (a.status === "loading" ? "Loading post…" : "Post on X")}</strong>
            {a.authorHandle && <span>@{a.authorHandle}</span>}
          </span>
          <span className="tweet-logo">
            <XLogo />
          </span>
        </span>
        {a.text && <span className="tweet-text">{a.text}</span>}
        {photos.length > 0 && (
          <span className={`tweet-photos tweet-photos--${Math.min(photos.length, 4)}`}>
            {photos.slice(0, 4).map((p) => (
              <img key={p.slice(-40)} src={p} alt="" draggable={false} />
            ))}
          </span>
        )}
        <span className="tweet-foot">{[formatDate(a.date), "View on X"].filter(Boolean).join(" · ")}</span>
      </a>
    );
  } else {
    body = (
      <a className={`embed embed--link ${a.image ? "has-image" : ""} ${a.status === "loading" ? "is-loading" : ""}`} href={a.url} target="_blank" rel="noopener noreferrer">
        <span className="bookmark-text">
          <span className="bookmark-title">{title}</span>
          {a.description && <span className="bookmark-desc">{a.description}</span>}
          <span className="bookmark-site">
            <SiteIcon favicon={a.favicon} url={a.url} />
            <span>{a.status === "error" ? hostOf(a.url) : site}</span>
            <span className="bookmark-url">{a.url.replace(/^https?:\/\/(www\.)?/, "")}</span>
          </span>
        </span>
        {a.image && (
          <span className="bookmark-image">
            <img src={a.image} alt="" draggable={false} />
          </span>
        )}
      </a>
    );
  }

  return (
    <NodeViewWrapper className={`embed-wrap ${selected ? "is-selected" : ""}`} data-drag-handle="">
      {body}
      {tools}
    </NodeViewWrapper>
  );
}

function convertToLink(editor: Editor, getPos: NodeViewProps["getPos"], size: number, a: EmbedAttrs) {
  const pos = typeof getPos === "function" ? getPos() : undefined;
  if (typeof pos !== "number") return;
  const schema = editor.schema;
  const label = a.title || a.url;
  const para = schema.nodes.paragraph.create(null, schema.text(label, [schema.marks.link.create({ href: a.url })]));
  editor
    .chain()
    .focus()
    .command(({ tr }) => {
      tr.replaceWith(pos, pos + size, para);
      return true;
    })
    .run();
}

export const Embed = Node.create({
  name: "embed",
  group: "block",
  atom: true,
  draggable: true,
  selectable: true,

  addAttributes() {
    const out: Record<string, { default: unknown }> = {};
    for (const key of ATTRS) out[key] = { default: key === "kind" ? "link" : key === "provider" ? "web" : key === "status" ? "ready" : key === "url" ? "" : null };
    return out;
  },

  parseHTML() {
    return [
      {
        tag: "div[data-embed]",
        getAttrs: (el) => {
          try {
            return JSON.parse((el as HTMLElement).getAttribute("data-embed") ?? "{}");
          } catch {
            return false;
          }
        },
      },
    ];
  },

  renderHTML({ node, HTMLAttributes }) {
    const a = node.attrs as EmbedAttrs;
    const keep = { url: a.url, kind: a.kind, provider: a.provider, title: a.title, status: "loading" };
    return ["div", mergeAttributes(HTMLAttributes, { "data-embed": JSON.stringify(keep), class: "embed-static" }), ["a", { href: a.url }, a.title || a.url]];
  },

  addNodeView() {
    return ReactNodeViewRenderer(EmbedView);
  },

  addCommands() {
    return {
      insertEmbed:
        (raw: string) =>
        ({ chain }) => {
          const url = normalizeUrl(raw);
          if (!url) return false;
          return chain()
            .insertContent([{ type: "embed", attrs: embedAttrsFor(url) }, { type: "paragraph" }])
            .run();
        },
    };
  },

  addStorage() {
    return {
      markdown: {
        serialize(state: { write: (s: string) => void; closeBlock: (n: unknown) => void }, node: { attrs: EmbedAttrs }) {
          const a = node.attrs;
          const label = (a.title ?? "").replace(/[[\]]/g, "");
          state.write(a.kind === "link" ? `[${label || a.url}](${a.url})` : `![${label}](${a.url})`);
          state.closeBlock(node);
        },
        parse: {},
      },
    };
  },
});
