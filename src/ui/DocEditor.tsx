import { useEffect, useRef } from "react";
import { EditorContent, useEditor, useEditorState, type Editor } from "@tiptap/react";
import type { JSONContent } from "@tiptap/core";
import { docExtensions } from "../editor/extensions";
import { fileToDataUrl, pickImage } from "../editor/images";
import { toPlainJson } from "../lib/plainJson";
import { promptText } from "./dialogs";
import { Icon, type IconName } from "./icons";

/**
 * The page editor: a Google-Docs-like writing surface with a formatting
 * toolbar, plus Obsidian-style [[links]] and "/" blocks, and drawings that
 * sit inline between paragraphs.
 */

const SAVE_DEBOUNCE_MS = 400;

type Props = {
  /** Identity of the document; the editor is recreated when it changes. */
  docKey: string;
  doc: JSONContent | undefined;
  onChange: (doc: JSONContent) => void;
  onStats?: (stats: { words: number; characters: number }) => void;
  placeholder?: string;
  autoFocus?: boolean;
  editorRef?: React.MutableRefObject<Editor | null>;
  /** Rendered inside the page, above and below the text (title, backlinks). */
  header?: React.ReactNode;
  footer?: React.ReactNode;
  pageClassName?: string;
};

function ToolButton({ icon, label, active, onClick, disabled }: { icon: IconName; label: string; active?: boolean; onClick: () => void; disabled?: boolean }) {
  return (
    <button
      type="button"
      className={`tool ${active ? "is-active" : ""}`}
      aria-label={label}
      aria-pressed={active}
      title={label}
      disabled={disabled}
      onMouseDown={(e) => e.preventDefault()} // keep the selection
      onClick={onClick}
    >
      <Icon name={icon} size={17} />
    </button>
  );
}

export function Toolbar({ editor }: { editor: Editor }) {
  const s = useEditorState({
    editor,
    selector: ({ editor: e }) => ({
      block: e.isActive("heading", { level: 1 })
        ? "h1"
        : e.isActive("heading", { level: 2 })
          ? "h2"
          : e.isActive("heading", { level: 3 })
            ? "h3"
            : "p",
      bold: e.isActive("bold"),
      italic: e.isActive("italic"),
      underline: e.isActive("underline"),
      strike: e.isActive("strike"),
      highlight: e.isActive("highlight"),
      code: e.isActive("code"),
      link: e.isActive("link"),
      bullet: e.isActive("bulletList"),
      ordered: e.isActive("orderedList"),
      task: e.isActive("taskList"),
      quote: e.isActive("blockquote"),
      center: e.isActive({ textAlign: "center" }),
      canUndo: e.can().undo(),
      canRedo: e.can().redo(),
    }),
  });
  const chain = () => editor.chain().focus();

  return (
    <div className="toolbar" role="toolbar" aria-label="Formatting">
      <ToolButton icon="undo" label="Undo (Ctrl+Z)" disabled={!s.canUndo} onClick={() => chain().undo().run()} />
      <ToolButton icon="redo" label="Redo (Ctrl+Shift+Z)" disabled={!s.canRedo} onClick={() => chain().redo().run()} />
      <span className="tool-sep" />
      <select
        className="tool-select"
        aria-label="Text style"
        value={s.block}
        onChange={(e) => {
          const v = e.target.value;
          if (v === "p") chain().setParagraph().run();
          else chain().setHeading({ level: Number(v.slice(1)) as 1 | 2 | 3 }).run();
        }}
      >
        <option value="p">Normal text</option>
        <option value="h1">Heading 1</option>
        <option value="h2">Heading 2</option>
        <option value="h3">Heading 3</option>
      </select>
      <span className="tool-sep" />
      <ToolButton icon="bold" label="Bold (Ctrl+B)" active={s.bold} onClick={() => chain().toggleBold().run()} />
      <ToolButton icon="italic" label="Italic (Ctrl+I)" active={s.italic} onClick={() => chain().toggleItalic().run()} />
      <ToolButton icon="underline" label="Underline (Ctrl+U)" active={s.underline} onClick={() => chain().toggleUnderline().run()} />
      <ToolButton icon="strike" label="Strikethrough" active={s.strike} onClick={() => chain().toggleStrike().run()} />
      <ToolButton icon="highlight" label="Highlight" active={s.highlight} onClick={() => chain().toggleHighlight().run()} />
      <ToolButton icon="code" label="Inline code" active={s.code} onClick={() => chain().toggleCode().run()} />
      <ToolButton
        icon="link"
        label="Link"
        active={s.link}
        onClick={async () => {
          if (editor.isActive("link")) return void chain().unsetLink().run();
          const url = await promptText("Link to", "https://", { confirm: "Add link" });
          if (url && url !== "https://") editor.chain().focus().extendMarkRange("link").setLink({ href: url }).run();
        }}
      />
      <span className="tool-sep" />
      <ToolButton icon="list" label="Bulleted list" active={s.bullet} onClick={() => chain().toggleBulletList().run()} />
      <ToolButton icon="listOrdered" label="Numbered list" active={s.ordered} onClick={() => chain().toggleOrderedList().run()} />
      <ToolButton icon="listTodo" label="To-do list" active={s.task} onClick={() => chain().toggleTaskList().run()} />
      <ToolButton icon="quote" label="Quote" active={s.quote} onClick={() => chain().toggleBlockquote().run()} />
      <ToolButton
        icon={s.center ? "alignCenter" : "alignLeft"}
        label={s.center ? "Align left" : "Center"}
        active={s.center}
        onClick={() => chain().setTextAlign(s.center ? "left" : "center").run()}
      />
      <span className="tool-sep" />
      <ToolButton
        icon="image"
        label="Insert image"
        onClick={async () => {
          const src = await pickImage();
          if (src) editor.chain().focus().setImage({ src }).run();
        }}
      />
    </div>
  );
}

export function DocEditor({ docKey, doc, onChange, onStats, placeholder, autoFocus, editorRef, header, footer, pageClassName }: Props) {
  const handlers = useRef({ onChange, onStats });
  handlers.current = { onChange, onStats };
  const timer = useRef<number | undefined>(undefined);
  const lastSaved = useRef<string>(JSON.stringify(doc ?? null));
  const keyRef = useRef(docKey);
  keyRef.current = docKey;

  const editor = useEditor(
    {
      extensions: docExtensions({ currentNoteId: () => keyRef.current, placeholder }),
      content: doc ?? { type: "doc", content: [{ type: "paragraph" }] },
      autofocus: autoFocus ? "end" : false,
      editorProps: {
        attributes: { class: "doc-prose", spellcheck: "true" },
        handlePaste: (view, event) => {
          const files = [...(event.clipboardData?.files ?? [])].filter((f) => f.type.startsWith("image/"));
          if (!files.length) return false;
          void Promise.all(files.map(fileToDataUrl)).then((srcs) => {
            for (const src of srcs) view.dispatch(view.state.tr.replaceSelectionWith(view.state.schema.nodes.image.create({ src })));
          });
          return true;
        },
        handleDrop: (view, event) => {
          const files = [...(event.dataTransfer?.files ?? [])].filter((f) => f.type.startsWith("image/"));
          if (!files.length) return false;
          const pos = view.posAtCoords({ left: event.clientX, top: event.clientY })?.pos;
          void Promise.all(files.map(fileToDataUrl)).then((srcs) => {
            let tr = view.state.tr;
            for (const src of srcs) tr = tr.insert(pos ?? tr.selection.from, view.state.schema.nodes.image.create({ src }));
            view.dispatch(tr);
          });
          return true;
        },
      },
      onUpdate: ({ editor: e }) => {
        window.clearTimeout(timer.current);
        timer.current = window.setTimeout(() => {
          timer.current = undefined;
          const json = toPlainJson(e.getJSON());
          lastSaved.current = JSON.stringify(json);
          handlers.current.onChange(json);
        }, SAVE_DEBOUNCE_MS);
        const storage = e.storage as unknown as { characterCount?: { words: () => number; characters: () => number } };
        handlers.current.onStats?.({ words: storage.characterCount?.words() ?? 0, characters: storage.characterCount?.characters() ?? 0 });
      },
    },
    [docKey],
  );

  // Flush a pending save when switching documents or unmounting.
  useEffect(() => {
    if (!editor) return;
    if (editorRef) editorRef.current = editor;
    const storage = editor.storage as unknown as { characterCount?: { words: () => number; characters: () => number } };
    handlers.current.onStats?.({ words: storage.characterCount?.words() ?? 0, characters: storage.characterCount?.characters() ?? 0 });
    return () => {
      if (timer.current !== undefined) {
        window.clearTimeout(timer.current);
        handlers.current.onChange(toPlainJson(editor.getJSON()));
      }
      if (editorRef?.current === editor) editorRef.current = null;
    };
  }, [editor, editorRef]);

  // A newer version arrived from sync while open: show it, unless the user
  // is mid-edit here (their pending save will produce a conflict copy rather
  // than silently clobbering either side).
  useEffect(() => {
    if (!editor || !doc) return;
    const incoming = JSON.stringify(doc);
    if (incoming === lastSaved.current) return;
    if (editor.isFocused || timer.current !== undefined) return;
    lastSaved.current = incoming;
    editor.commands.setContent(doc, { emitUpdate: false });
  }, [editor, doc]);

  if (!editor) return null;
  return (
    <>
      <div className="toolbar-wrap">
        <Toolbar editor={editor} />
      </div>
      <article className={`page ${pageClassName ?? ""}`}>
        {header}
        <EditorContent editor={editor} className="doc-content" />
        {footer}
      </article>
    </>
  );
}
