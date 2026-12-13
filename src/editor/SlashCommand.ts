import { Extension, type Editor, type Range } from "@tiptap/core";
import { PluginKey } from "@tiptap/pm/state";
import Suggestion from "@tiptap/suggestion";
import { applyTemplate, formatDate } from "../lib/daily";
import { store } from "../lib/store";
import { fuzzyScore } from "../lib/text";
import { pickImage } from "./images";
import { promptText } from "../ui/dialogs";
import { normalizeUrl } from "../lib/embedProviders";
import { suggestionRenderer, type MenuItem } from "./suggestionMenu";

/** Typing `/` opens a block menu, Notion style. */

type Command = MenuItem & { keywords?: string; run: (editor: Editor, range: Range) => void };

const base = (): Command[] => [
  { id: "p", section: "Basic", icon: "¶", label: "Text", keywords: "paragraph", run: (e, r) => e.chain().focus().deleteRange(r).setParagraph().run() },
  { id: "h1", section: "Basic", icon: "H1", label: "Heading 1", hint: "#", keywords: "title", run: (e, r) => e.chain().focus().deleteRange(r).setHeading({ level: 1 }).run() },
  { id: "h2", section: "Basic", icon: "H2", label: "Heading 2", hint: "##", run: (e, r) => e.chain().focus().deleteRange(r).setHeading({ level: 2 }).run() },
  { id: "h3", section: "Basic", icon: "H3", label: "Heading 3", hint: "###", run: (e, r) => e.chain().focus().deleteRange(r).setHeading({ level: 3 }).run() },
  { id: "todo", section: "Basic", icon: "☐", label: "To-do list", hint: "[]", keywords: "task check", run: (e, r) => e.chain().focus().deleteRange(r).toggleTaskList().run() },
  { id: "ul", section: "Basic", icon: "•", label: "Bulleted list", hint: "-", run: (e, r) => e.chain().focus().deleteRange(r).toggleBulletList().run() },
  { id: "ol", section: "Basic", icon: "1.", label: "Numbered list", hint: "1.", run: (e, r) => e.chain().focus().deleteRange(r).toggleOrderedList().run() },
  { id: "quote", section: "Basic", icon: "❝", label: "Quote", hint: ">", run: (e, r) => e.chain().focus().deleteRange(r).toggleBlockquote().run() },
  { id: "code", section: "Basic", icon: "</>", label: "Code block", hint: "```", run: (e, r) => e.chain().focus().deleteRange(r).toggleCodeBlock().run() },
  { id: "hr", section: "Basic", icon: "—", label: "Divider", hint: "---", run: (e, r) => e.chain().focus().deleteRange(r).setHorizontalRule().run() },
  {
    id: "image",
    section: "Create",
    icon: "🖼",
    label: "Image",
    keywords: "photo picture upload",
    run: (e, r) => {
      e.chain().focus().deleteRange(r).run();
      void pickImage().then((src) => src && e.chain().focus().setImage({ src }).run());
    },
  },
  {
    id: "embed",
    section: "Create",
    icon: "▶",
    label: "Embed a link",
    hint: "paste",
    keywords: "youtube video tweet x twitter bookmark website url vimeo spotify figma loom codepen",
    run: (e, r) => {
      e.chain().focus().deleteRange(r).run();
      void promptText("Embed a link", "", {
        placeholder: "https://youtube.com/watch?v=…",
        hint: "YouTube, Vimeo, Loom, Spotify, Figma, CodePen, posts on X, or any website. Tip: paste a link on an empty line to embed it.",
        confirm: "Embed",
        validate: (v) => (!v.trim() || normalizeUrl(v) ? null : "That doesn't look like a link"),
      }).then((url) => {
        if (url && normalizeUrl(url)) e.chain().focus().insertEmbed(url).run();
        else e.commands.focus();
      });
    },
  },
  {
    id: "link",
    section: "Create",
    icon: "[[",
    label: "Link to note",
    keywords: "wiki backlink",
    run: (e, r) => e.chain().focus().deleteRange(r).insertContent("[[").run(),
  },
  {
    id: "date",
    section: "Create",
    icon: "📅",
    label: "Today's date",
    run: (e, r) => e.chain().focus().deleteRange(r).insertContent(formatDate(new Date(), "dddd, MMMM D, YYYY")).run(),
  },
  {
    id: "time",
    section: "Create",
    icon: "🕑",
    label: "Current time",
    run: (e, r) => e.chain().focus().deleteRange(r).insertContent(formatDate(new Date(), "HH:mm")).run(),
  },
];

const templateCommands = (): Command[] =>
  store.templates().map((t) => ({
    id: `tpl:${t.id}`,
    section: "Templates",
    icon: "❏",
    label: t.name,
    keywords: "template",
    run: (e, r) => {
      const doc = applyTemplate(t.doc, { date: new Date(), title: "" });
      e.chain().focus().deleteRange(r).insertContent(doc.content ?? []).run();
    },
  }));

export const SlashCommand = Extension.create({
  name: "slashCommand",

  addProseMirrorPlugins() {
    return [
      Suggestion<Command, Command>({
        editor: this.editor,
        pluginKey: new PluginKey("slashCommand"),
        char: "/",
        allowSpaces: false,
        startOfLine: false,
        items: ({ query }) => {
          const all = [...base(), ...templateCommands()];
          if (!query) return all;
          return all
            .map((c) => ({ c, s: Math.max(fuzzyScore(c.label, query), fuzzyScore(c.keywords ?? "", query) - 1) }))
            .filter((x) => x.s >= 0)
            .sort((a, b) => b.s - a.s)
            .map((x) => x.c);
        },
        command: ({ editor, range, props }) => props.run(editor, range),
        render: suggestionRenderer<Command>("No matching blocks"),
      }),
    ];
  },
});
