import StarterKit from "@tiptap/starter-kit";
import { Markdown } from "tiptap-markdown";
import type { Extensions, JSONContent } from "@tiptap/core";
import TaskList from "@tiptap/extension-task-list";
import TaskItem from "@tiptap/extension-task-item";
import Highlight from "@tiptap/extension-highlight";
import Typography from "@tiptap/extension-typography";
import TextAlign from "@tiptap/extension-text-align";
import Image from "@tiptap/extension-image";
import { WikiLink, WikiLinkSuggest } from "../editor/WikiLink";
import { SlashCommand } from "../editor/SlashCommand";
import { Embed } from "../editor/Embed";
import { currentNoteId } from "../lib/router";

/**
 * The writing block's schema.
 *
 * Two things here are load-bearing for the product:
 *
 * 1. `transformCopiedText` -- copying a rich block puts markdown in
 *    `text/plain` and rich HTML in `text/html`, so pasting into Notion/Slack
 *    gives rich text while pasting into a terminal gives markdown.
 *
 * 2. `html: false` -- raw HTML inside pasted markdown is shown as literal
 *    text rather than executed. Rich HTML pastes are unaffected: they never
 *    touch markdown-it, they go through the schema's `parseHTML`.
 *
 * `transformPastedText` is deliberately OFF. Paste interception lives in
 * RichTextEditor instead, because the paste path needs a heuristic
 * (`looksLikeMarkdown`) to tell markdown apart from ordinary prose.
 */
export const richtextExtensions: Extensions = [
  StarterKit.configure({
    heading: { levels: [1, 2, 3] },
    link: { openOnClick: false, autolink: true, HTMLAttributes: { rel: "noopener noreferrer nofollow", target: "_blank" } },
  }),
  TaskList,
  TaskItem.configure({ nested: true }),
  Highlight,
  Typography,
  TextAlign.configure({ types: ["heading", "paragraph"] }),
  Image.configure({ allowBase64: true, HTMLAttributes: { class: "doc-image" } }),
  Embed,
  WikiLink,
  WikiLinkSuggest.configure({ currentNoteId }),
  SlashCommand,
  Markdown.configure({
    html: false,
    linkify: true,
    breaks: true,
    transformPastedText: false,
    transformCopiedText: true,
  }),
];

export const EMPTY_DOC: JSONContent = {
  type: "doc",
  content: [{ type: "paragraph" }],
};

export const getMarkdown = (editor: { storage: Record<string, any> }): string =>
  editor.storage?.markdown?.getMarkdown?.() ?? "";

/**
 * Line-level markdown syntax. Cheap and high precision.
 */
const BLOCK_SYNTAX = [
  /^ {0,3}#{1,6}\s*\S/, // ATX heading
  /^ {0,3}[-*+]\s+\S/, // bullet list item
  /^ {0,3}\d+[.)]\s+\S/, // ordered list item
  /^ {0,3}>\s?\S/, // blockquote
  /^ {0,3}(```|~~~)/, // fenced code
  /^ {0,3}(\*\s*){3,}$/, // thematic break
  /^ {0,3}(-\s*){3,}$/,
  /^ {0,3}(_\s*){3,}$/,
  /^\|.*\|/, // table row
];

/**
 * Inline markdown. Deliberately conservative about `_`, which is common in
 * prose ("snake_case", "file_name"), so it must be whitespace-delimited.
 */
const INLINE_SYNTAX =
  /(\*\*[^*\n]+\*\*|__[^_\n]+__|~~[^~\n]+~~|\[[^\]\n]+\]\([^)\n]+\)|!\[[^\]\n]*\]\([^)\n]+\)|(^|\s)\*[^*\s][^*\n]*\*(?=\s|$)|(^|\s)_[^_\s][^_\n]*_(?=\s|$)|(^|[^`])`[^`\n]+`)/;

/**
 * Decide whether a plain-text clipboard payload should be parsed as markdown.
 *
 * This matters more than it looks. Pasting ordinary prose must keep its exact
 * whitespace and go through ProseMirror's normal plain-text path; only real
 * markdown should be promoted to rich structure. The one lossy case -- leading
 * indentation on the first line -- is also what makes indented-code detection
 * impossible, so it is accepted and documented rather than hidden.
 */
export function looksLikeMarkdown(text: string): boolean {
  const lines = text.split(/\r?\n/);
  for (const line of lines) {
    if (BLOCK_SYNTAX.some((re) => re.test(line))) return true;
  }
  return INLINE_SYNTAX.test(text);
}
