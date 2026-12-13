import type { Extensions } from "@tiptap/core";
import StarterKit from "@tiptap/starter-kit";
import { Placeholder, CharacterCount } from "@tiptap/extensions";
import TaskList from "@tiptap/extension-task-list";
import TaskItem from "@tiptap/extension-task-item";
import Highlight from "@tiptap/extension-highlight";
import Typography from "@tiptap/extension-typography";
import TextAlign from "@tiptap/extension-text-align";
import Image from "@tiptap/extension-image";
import { WikiLink, WikiLinkSuggest } from "./WikiLink";
import { SlashCommand } from "./SlashCommand";
import { Embed } from "./Embed";

/** The page editor's schema: used by the template editor. */
export function docExtensions(options: { currentNoteId: () => string | null; placeholder?: string }): Extensions {
  return [
    StarterKit.configure({
      heading: { levels: [1, 2, 3] },
      link: { openOnClick: false, autolink: true, HTMLAttributes: { rel: "noopener noreferrer nofollow", target: "_blank" } },
    }),
    Placeholder.configure({
      includeChildren: false,
      placeholder: ({ node, editor }) => {
        if (node.type.name === "heading") return `Heading ${node.attrs.level}`;
        if (editor.state.doc.childCount <= 1) return options.placeholder ?? "Start writing… type / for blocks, [[ to link a note";
        return "Type / for blocks";
      },
    }),
    CharacterCount,
    TaskList,
    TaskItem.configure({ nested: true }),
    Highlight,
    Typography,
    TextAlign.configure({ types: ["heading", "paragraph"] }),
    Image.configure({ allowBase64: true, HTMLAttributes: { class: "doc-image" } }),
    Embed,
    WikiLink,
    WikiLinkSuggest.configure({ currentNoteId: options.currentNoteId }),
    SlashCommand,
  ];
}
