import type { JSONContent } from "@tiptap/core";
import type { Note } from "./model";

/** Plain text of a document, for search and previews. */
export function docText(doc: JSONContent | undefined): string {
  if (!doc) return "";
  const out: string[] = [];
  const walk = (node: JSONContent) => {
    if (node.type === "text" && node.text) out.push(node.text);
    else if (node.type === "wikiLink") out.push(String(node.attrs?.label ?? ""));
    else if (node.type === "hardBreak") out.push("\n");
    else if (node.type === "embed") out.push([node.attrs?.title, node.attrs?.text ?? node.attrs?.description, node.attrs?.url].filter(Boolean).join(" — ") + "\n");
    node.content?.forEach(walk);
    if (node.type && /^(paragraph|heading|listItem|taskItem|codeBlock|blockquote)$/.test(node.type)) out.push("\n");
  };
  walk(doc);
  return out.join("").replace(/\n{3,}/g, "\n\n").trim();
}

/** Text of a canvas: the rich text cards and plain text elements on it. */
export function sceneText(scene: Note["scene"]): string {
  if (!scene) return "";
  const parts: string[] = [];
  for (const el of scene.elements as { type?: string; text?: string; isDeleted?: boolean; customData?: { doc?: JSONContent } }[]) {
    if (el.isDeleted) continue;
    if (el.type === "text" && el.text) parts.push(el.text);
    if (el.customData?.doc) parts.push(docText(el.customData.doc));
  }
  return parts.join("\n");
}

export const noteText = (note: Note): string =>
  note.type === "canvas" ? sceneText(note.scene) : [docText(note.doc), sceneText(note.ink)].filter(Boolean).join("\n");

/** Ids of notes this note links to with [[wiki links]]. */
export function outgoingLinks(note: Note): Set<string> {
  const ids = new Set<string>();
  const walk = (node: JSONContent) => {
    if (node.type === "wikiLink" && typeof node.attrs?.id === "string") ids.add(node.attrs.id);
    node.content?.forEach(walk);
  };
  if (note.doc) walk(note.doc);
  if (note.scene) {
    for (const el of note.scene.elements as { customData?: { doc?: JSONContent } }[]) {
      if (el.customData?.doc) walk(el.customData.doc);
    }
  }
  return ids;
}

/** #tags anywhere in the text. */
export function noteTags(note: Note): string[] {
  const tags = new Set<string>();
  for (const match of noteText(note).matchAll(/(^|\s)#([\p{L}\p{N}_/-]{1,40})/gu)) tags.add(match[2].toLowerCase());
  return [...tags];
}

export type SearchHit = { note: Note; score: number; snippet: string };

/** Simple, fast ranked search: title matches beat body matches. */
export function searchNotes(notes: Note[], query: string, limit = 50): SearchHit[] {
  const q = query.trim().toLowerCase();
  if (!q) return [];
  const terms = q.split(/\s+/).filter(Boolean);
  const hits: SearchHit[] = [];
  for (const note of notes) {
    const title = (note.title || "Untitled").toLowerCase();
    const body = noteText(note);
    const lower = body.toLowerCase();
    let score = 0;
    let ok = true;
    for (const term of terms) {
      const inTitle = title.includes(term);
      const inBody = lower.includes(term);
      if (!inTitle && !inBody) {
        ok = false;
        break;
      }
      score += (inTitle ? 10 : 0) + (title.startsWith(term) ? 5 : 0) + (inBody ? 1 : 0);
    }
    if (!ok) continue;
    const at = lower.indexOf(terms[0]);
    const snippet = at >= 0 ? (at > 40 ? "…" : "") + body.slice(Math.max(0, at - 40), at + 80).replace(/\s+/g, " ") : "";
    hits.push({ note, score: score + note.updatedAt / 1e14, snippet });
  }
  return hits.sort((a, b) => b.score - a.score).slice(0, limit);
}

/** Fuzzy title match for quick switchers: subsequence with gap penalty. */
export function fuzzyScore(text: string, query: string): number {
  const t = text.toLowerCase();
  const q = query.toLowerCase();
  if (!q) return 1;
  if (t.includes(q)) return 100 - t.indexOf(q);
  let ti = 0;
  let score = 0;
  for (const ch of q) {
    const found = t.indexOf(ch, ti);
    if (found < 0) return -1;
    score += found === ti ? 3 : 1;
    ti = found + 1;
  }
  return score;
}

/* --------------------------------------------------------------- markdown */

type MdContext = {
  titleOf: (id: string) => string;
  /** Returns the path a drawing was exported to, relative to the vault root. */
  drawingPath: (attrs: Record<string, unknown>) => string;
};

const escapeMd = (text: string) => text.replace(/([\\`*_[\]])/g, "\\$1");

function inline(nodes: JSONContent[] | undefined, ctx: MdContext): string {
  if (!nodes) return "";
  return nodes
    .map((node) => {
      if (node.type === "hardBreak") return "  \n";
      if (node.type === "wikiLink") return `[[${ctx.titleOf(String(node.attrs?.id ?? "")) || node.attrs?.label}]]`;
      if (node.type === "image") return `![${node.attrs?.alt ?? ""}](${node.attrs?.src ?? ""})`;
      if (node.type !== "text") return "";
      let text = node.marks?.some((m) => m.type === "code") ? `\`${node.text}\`` : escapeMd(node.text ?? "");
      for (const mark of node.marks ?? []) {
        if (mark.type === "bold") text = `**${text}**`;
        else if (mark.type === "italic") text = `*${text}*`;
        else if (mark.type === "strike") text = `~~${text}~~`;
        else if (mark.type === "highlight") text = `==${text}==`;
        else if (mark.type === "underline") text = `<u>${text}</u>`;
        else if (mark.type === "link") text = `[${text}](${mark.attrs?.href ?? ""})`;
      }
      return text;
    })
    .join("");
}

function block(node: JSONContent, ctx: MdContext, indent = ""): string {
  const children = node.content ?? [];
  switch (node.type) {
    case "doc":
      return children.map((c) => block(c, ctx)).join("\n\n");
    case "paragraph":
      return indent + inline(children, ctx);
    case "heading":
      return `${"#".repeat(Number(node.attrs?.level ?? 1))} ${inline(children, ctx)}`;
    case "blockquote":
      return children.map((c) => block(c, ctx)).join("\n\n").split("\n").map((l) => `> ${l}`).join("\n");
    case "codeBlock":
      return `\`\`\`${node.attrs?.language ?? ""}\n${children.map((c) => c.text ?? "").join("")}\n\`\`\``;
    case "horizontalRule":
      return "---";
    case "bulletList":
    case "orderedList":
    case "taskList":
      return children
        .map((item, i) => {
          const marker =
            node.type === "orderedList" ? `${i + 1}.` : node.type === "taskList" ? `- [${item.attrs?.checked ? "x" : " "}]` : "-";
          const [first, ...rest] = item.content ?? [];
          const head = `${indent}${marker} ${first ? inline(first.content, ctx) : ""}`;
          const tail = rest.map((c) => block(c, ctx, indent + "  ")).join("\n");
          return tail ? `${head}\n${tail}` : head;
        })
        .join("\n");
    case "drawing":
      return `![[${ctx.drawingPath(node.attrs ?? {})}]]`;
    case "image":
      return `![${node.attrs?.alt ?? ""}](${node.attrs?.src ?? ""})`;
    case "embed": {
      // Obsidian renders ![](url) as an embed for YouTube and X posts.
      const a = node.attrs ?? {};
      const label = String(a.title ?? "").replace(/[[\]]/g, "");
      return a.kind === "link" ? `[${label || a.url}](${a.url})` : `![${label}](${a.url})`;
    }
    default:
      return inline(children, ctx);
  }
}

export const docToMarkdown = (doc: JSONContent, ctx: MdContext): string => block(doc, ctx).trim() + "\n";
