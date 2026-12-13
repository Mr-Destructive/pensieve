import { Extension, Node, mergeAttributes } from "@tiptap/core";
import { PluginKey } from "@tiptap/pm/state";
import Suggestion from "@tiptap/suggestion";
import { newId, type Note } from "../lib/model";
import { navigate, notePath } from "../lib/router";
import { store } from "../lib/store";
import { fuzzyScore } from "../lib/text";
import { suggestionRenderer, type MenuItem } from "./suggestionMenu";

/**
 * [[Wiki links]], Obsidian style. Links point at a note *id*, so renaming a
 * note never breaks them; the label shown is always the note's current title.
 */

export const WikiLink = Node.create({
  name: "wikiLink",
  group: "inline",
  inline: true,
  atom: true,
  selectable: true,

  addAttributes() {
    return {
      id: { default: null, parseHTML: (el) => el.getAttribute("data-wiki-id") },
      label: { default: "", parseHTML: (el) => el.textContent ?? "" },
    };
  },

  parseHTML() {
    return [{ tag: "a[data-wiki-id]" }];
  },

  renderHTML({ node, HTMLAttributes }) {
    return [
      "a",
      mergeAttributes(HTMLAttributes, {
        class: "wikilink",
        "data-wiki-id": node.attrs.id,
        href: notePath(String(node.attrs.id)),
      }),
      node.attrs.label || "Untitled",
    ];
  },

  renderText({ node }) {
    return `[[${node.attrs.label}]]`;
  },

  addNodeView() {
    return ({ node }) => {
      const dom = document.createElement("a");
      const id = String(node.attrs.id);
      const target = store.get<Note>(id);
      dom.className = `wikilink${target ? "" : " is-missing"}`;
      dom.href = notePath(id);
      dom.dataset.wikiId = id;
      dom.textContent = target?.title || node.attrs.label || "Untitled";
      dom.addEventListener("click", (event) => {
        event.preventDefault();
        if (store.get(id)) navigate(notePath(id));
      });
      return { dom };
    };
  },
});

type LinkItem = MenuItem & { create?: string };

/** Typing `[[` opens a note picker; picking (or creating) inserts a link. */
export const WikiLinkSuggest = Extension.create<{ currentNoteId: () => string | null }>({
  name: "wikiLinkSuggest",

  addOptions() {
    return { currentNoteId: () => null };
  },

  addProseMirrorPlugins() {
    return [
      Suggestion<LinkItem, LinkItem>({
        editor: this.editor,
        pluginKey: new PluginKey("wikiLinkSuggest"),
        char: "[[",
        allowSpaces: true,
        allowedPrefixes: null,
        items: ({ query }) => {
          const self = this.options.currentNoteId();
          const q = query.replace(/\]+$/, "").trim();
          const ranked = store
            .notes()
            .filter((n) => n.id !== self)
            .map((n) => ({ n, s: fuzzyScore(n.title || "Untitled", q) }))
            .filter((x) => x.s >= 0)
            .sort((a, b) => b.s - a.s || b.n.updatedAt - a.n.updatedAt)
            .slice(0, 8)
            .map(({ n }): LinkItem => ({ id: n.id, label: n.title || "Untitled", icon: n.type === "canvas" ? "◇" : n.daily ? "☀" : "¶" }));
          const exact = ranked.some((r) => r.label.toLowerCase() === q.toLowerCase());
          if (q && !exact) ranked.push({ id: `create:${q}`, label: `Create “${q}”`, icon: "+", create: q });
          return ranked;
        },
        command: ({ editor, range, props }) => {
          let id = props.id;
          let label = props.label;
          if (props.create) {
            const current = this.options.currentNoteId();
            const folderId = current ? (store.get<Note>(current)?.folderId ?? null) : null;
            const now = Date.now();
            const note: Note = { id: newId(), kind: "note", type: "doc", title: props.create, folderId, createdAt: now, updatedAt: now, doc: { type: "doc", content: [{ type: "paragraph" }] } };
            store.put(note);
            id = note.id;
            label = note.title;
          }
          editor
            .chain()
            .focus()
            .insertContentAt(range, [{ type: "wikiLink", attrs: { id, label } }, { type: "text", text: " " }])
            .run();
        },
        render: suggestionRenderer<LinkItem>("Type to find a note"),
      }),
    ];
  },
});
