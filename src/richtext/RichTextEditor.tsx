import { useEffect, useRef, useState } from "react";
import { EditorContent, useEditor } from "@tiptap/react";
import { DOMParser, Slice, type ResolvedPos } from "@tiptap/pm/model";
import type { EditorProps } from "@tiptap/pm/view";
import type { Editor, JSONContent } from "@tiptap/core";
import { EMPTY_DOC, getMarkdown, looksLikeMarkdown, richtextExtensions } from "./extensions";
import { fileToDataUrl } from "../editor/images";
import { toPlainJson } from "../lib/plainJson";
import { normalizeUrl } from "../lib/embedProviders";
import { embedAttrsFor } from "../editor/Embed";
import type { EditorView } from "@tiptap/pm/view";

/**
 * Pasting a bare link: on an empty line it becomes an embed card (video,
 * post, bookmark); over selected text it links that text; anywhere else it
 * stays an ordinary link.
 */
function pasteLink(view: EditorView, event: ClipboardEvent, editor: Editor | null): boolean {
  const text = event.clipboardData?.getData("text/plain")?.trim() ?? "";
  if (!editor || !/^https?:\/\/\S+$/i.test(text)) return false;
  const url = normalizeUrl(text);
  if (!url) return false;
  const { selection } = view.state;
  if (!selection.empty) return editor.chain().focus().extendMarkRange("link").setLink({ href: url }).run();
  const { $from } = selection;
  const parent = $from.parent;
  if (parent.type.name !== "paragraph" || parent.content.size > 0 || $from.depth !== 1) return false;
  return editor
    .chain()
    .focus()
    .insertContentAt({ from: $from.before(), to: $from.after() }, [{ type: "embed", attrs: embedAttrsFor(url) }, { type: "paragraph" }])
    .run();
}

/** Scene-unit minimum content height for a writing block. */
export const MIN_BLOCK_HEIGHT = 96;

/** Dev-only: lets the browser harness reach live editors. */
export const editorRegistry = new Set<Editor>();

type Props = {
  /** Source of truth from the Excalidraw element's customData. */
  doc: JSONContent | null;
  /** Markdown used to seed the block the first time it is created. */
  seedMarkdown?: string;
  editable: boolean;
  onChange: (json: JSONContent, markdown: string) => void;
  onHeight: (sceneHeight: number) => void;
  onExit?: () => void;
  /** Client point the user clicked to start writing: the caret goes there. */
  focusAt?: { x: number; y: number } | null;
  /** The live editor while this block is being written in (for the toolbar). */
  onActive?: (editor: Editor | null) => void;
  /** Caret moved: client rect, so the canvas can keep it on screen. */
  onCaret?: (rect: { top: number; bottom: number; left: number }) => void;
};

export function RichTextEditor({ doc, seedMarkdown, editable, onChange, onHeight, onExit, focusAt, onActive, onCaret }: Props) {
  // ProseMirror captures these at creation time, so route through a ref.
  const handlers = useRef({ onChange, onHeight, onExit, doc, onActive, onCaret, focusAt });
  handlers.current = { onChange, onHeight, onExit, doc, onActive, onCaret, focusAt };

  const editorRef = useRef<Editor | null>(null);

  // Read exactly once: the markdown seed must not re-trigger on later renders.
  const [initialContent] = useState<JSONContent | string>(
    () => doc ?? seedMarkdown ?? EMPTY_DOC,
  );

  const [isEmpty, setIsEmpty] = useState(true);
  const reportedRef = useRef(false);

  const measure = (editor: { view: { dom: HTMLElement } }) => {
    const el = editor.view.dom;
    // offsetHeight ignores the CSS scale() used for zoom, so this reads as a
    // clean scene-unit measurement at any zoom level.
    const height = Math.max(MIN_BLOCK_HEIGHT, Math.ceil(el.offsetHeight));
    handlers.current.onHeight(height);
  };

  const report = (editor: Editor) => {
    // Normalise here, once, so every doc that leaves the editor is safe to
    // store on a scene element. See toPlainJson for why this is required.
    handlers.current.onChange(toPlainJson(editor.getJSON()), getMarkdown(editor));
    measure(editor);
  };

  const caret = (e: Editor) => {
    if (!e.isEditable || !e.isFocused) return;
    try {
      const c = e.view.coordsAtPos(e.state.selection.head);
      handlers.current.onCaret?.({ top: c.top, bottom: c.bottom, left: c.left });
    } catch {
      /* position not rendered yet */
    }
  };

  const editor = useEditor({
    extensions: richtextExtensions,
    content: initialContent,
    editable,
    onUpdate: ({ editor }) => {
      setIsEmpty(editor.isEmpty);
      report(editor);
    },
    onSelectionUpdate: ({ editor }) => caret(editor),
    editorProps: {
      handlePaste: (view, event) => {
        const files = [...(event.clipboardData?.files ?? [])].filter((f) => f.type.startsWith("image/"));
        if (!files.length) return pasteLink(view, event, editorRef.current);
        void Promise.all(files.map(fileToDataUrl)).then((srcs) => {
          for (const src of srcs) view.dispatch(view.state.tr.replaceSelectionWith(view.state.schema.nodes.image.create({ src })));
        });
        return true;
      },
      attributes: {
        // Excalidraw's isWritableElement/isInputLike guards only recognise
        // `data-type="wysiwyg"`, textarea and input. Without this attribute
        // every keystroke would also hit Excalidraw's window-level key
        // handlers: R would swap to the rectangle tool, Backspace would
        // delete the selected shape.
        "data-type": "wysiwyg",
        class: "doc-prose rt-prose",
        spellcheck: "true",
        autocorrect: "on",
      },
      /**
       * Paste, hook 1 of 2: turn *markdown* text into real rich nodes.
       *
       * Returning `null` for everything that is not markdown is the important
       * half. It hands ordinary prose straight back to ProseMirror, which
       * builds `<div><p>…</p></div>` with `preserveWhitespace: true` -- so a
       * pasted sentence keeps its exact spacing and indentation. tiptap-markdown
       * is configured with `transformPastedText: false` precisely so that our
       * `null` is a real fall-through and not "fall through to markdown-it
       * anyway", which would strip leading whitespace on every prose paste.
       *
       * Shift+V sets `plainText`, which is the standard escape hatch for
       * pasting text verbatim.
       *
       * Note this hook cannot fix block structure on its own: ProseMirror
       * unconditionally re-opens whatever we return via `Slice.maxOpen()` (see
       * `normalizeSiblings` in `parseFromClipboard`), which would swallow a
       * pasted `# Heading` into the caret's paragraph. That is hook 2's job.
       */
      clipboardTextParser: ((text: string, _context: ResolvedPos, plainText: boolean) => {
        if (plainText || !looksLikeMarkdown(text)) return null;

        const live = editorRef.current;
        if (!live) return null;

        const storage = live.storage as {
          markdown?: { parser: { parse(content: string, options?: { inline?: boolean }): string } };
        };
        if (!storage.markdown) return null;

        const html = storage.markdown.parser.parse(text, { inline: false });
        const holder = document.createElement("div");
        holder.innerHTML = html;
        const fragment = DOMParser.fromSchema(live.schema).parse(holder).content;

        // Closed or not, ProseMirror re-opens this below. Asking for maxOpen
        // here is simply honest about what will actually happen.
        return Slice.maxOpen(fragment);
      }) as EditorProps["clipboardTextParser"],

      /**
       * Paste, hook 2 of 2: restore block structure after ProseMirror flattens
       * it.
       *
       * `transformPasted` is the last thing `parseFromClipboard` calls, so
       * unlike hook 1 its result survives untouched. When the pasted content is
       * nothing but block nodes -- i.e. real structured content such as a
       * heading, a list or a table -- close the slice fully so it splits the
       * caret's paragraph and inserts as blocks.
       *
       * Anything containing inline content (a pasted sentence, or a partial
       * selection copied back from this very document) keeps ProseMirror's
       * inline-friendly behaviour untouched. That constraint is what makes this
       * safe to apply to rich HTML pastes as well as markdown ones: the rule
       * only ever changes behaviour for content that was already all blocks.
       */
      transformPasted: ((slice: Slice) => {
        const fragment = slice.content;
        if (fragment.childCount === 0) return slice;

        let allBlocks = true;
        for (let i = 0; i < fragment.childCount; i++) {
          if (!fragment.child(i).isBlock) {
            allBlocks = false;
            break;
          }
        }
        if (!allBlocks) return slice;

        const only = fragment.childCount === 1 ? fragment.child(0) : null;
        if (only && only.type.name === "paragraph") return slice;

        return new Slice(fragment, 0, 0);
      }) as EditorProps["transformPasted"],
    },
  });

  // Populate customData.doc for blocks that start life as `doc: null` (either
  // a brand new block or one seeded from markdown). Done in an effect, never in
  // onCreate -- useEditor can construct the editor during render, and we must
  // not call updateScene from inside a render pass.
  useEffect(() => {
    if (!editor || reportedRef.current) return;
    reportedRef.current = true;
    setIsEmpty(editor.isEmpty);
    report(editor);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [editor]);

  // `editorRef` is load-bearing: the clipboard hooks above run inside
  // ProseMirror, where the editor instance is not in scope yet at the time
  // `editorProps` is built. Registry is dev-only (browser harness).
  useEffect(() => {
    if (!editor) return;
    editorRef.current = editor;
    editorRegistry.add(editor);
    return () => {
      editorRegistry.delete(editor);
      if (editorRef.current === editor) editorRef.current = null;
    };
  }, [editor]);

  // Belt and braces for keydown: stop the bubble from reaching Excalidraw's
  // window/document listeners even where it doesn't check isWritableElement.
  // Runs at the target, after ProseMirror's own handler, so editing still works.
  useEffect(() => {
    if (!editor) return;
    const dom = editor.view.dom;
    const onKeyDown = (event: KeyboardEvent) => {
      // App shortcuts (search, today, new note, sidebar) must still work
      // while writing; everything else stays away from Excalidraw.
      const k = event.key.toLowerCase();
      const appShortcut =
        (event.metaKey || event.ctrlKey) && (k === "k" || k === "\\" || (event.shiftKey && (k === "d" || k === "f")) || (event.altKey && k === "n"));
      if (!appShortcut) event.stopPropagation();
      // Escape first closes an open "/" or "[[" menu; only then leaves the block.
      if (event.key === "Escape" && !document.querySelector(".suggest")) {
        event.preventDefault();
        handlers.current.onExit?.();
      }
    };
    dom.addEventListener("keydown", onKeyDown);
    return () => dom.removeEventListener("keydown", onKeyDown);
  }, [editor]);

  useEffect(() => {
    if (!editor) return;
    editor.setEditable(editable);
    if (editable) {
      handlers.current.onActive?.(editor);
      const raf = requestAnimationFrame(() => {
        const at = handlers.current.focusAt;
        const pos = at ? editor.view.posAtCoords({ left: at.x, top: at.y })?.pos : undefined;
        if (pos !== undefined) {
          editor.view.dom.focus();
          editor.commands.setTextSelection(pos);
        } else editor.commands.focus("end");
        measure(editor);
      });
      return () => {
        cancelAnimationFrame(raf);
        handlers.current.onActive?.(null);
      };
    }
    editor.commands.blur();
  }, [editor, editable]);

  // Re-measure once webfonts land, otherwise heights are computed against a
  // fallback face and the card clips the first line.
  useEffect(() => {
    if (!editor || !document.fonts) return;
    let cancelled = false;
    document.fonts.ready.then(() => {
      if (!cancelled) measure(editor);
    });
    return () => {
      cancelled = true;
    };
  }, [editor]);

  // Width changes (the user drags the side handle) reflow the text, so height
  // has to follow. Only width is observed -- height changes originate with us.
  useEffect(() => {
    if (!editor) return;
    const dom = editor.view.dom;
    const ro = new ResizeObserver(() => measure(editor));
    ro.observe(dom);
    return () => ro.disconnect();
  }, [editor]);

  // Never push a prop change into an editor that is mid-keystroke.
  useEffect(() => {
    if (!editor || !doc) return;
    if (editor.isFocused) return;
    if (JSON.stringify(editor.getJSON()) === JSON.stringify(doc)) return;
    editor.commands.setContent(doc, { emitUpdate: false });
    setIsEmpty(editor.isEmpty);
  }, [editor, doc]);

  return (
    <div className="rt-editor">
      <EditorContent editor={editor} />
      {isEmpty && <div className="rt-placeholder">{editable ? "Write… type / for blocks, [[ to link a note" : "Empty text — click to write"}</div>}
    </div>
  );
}
