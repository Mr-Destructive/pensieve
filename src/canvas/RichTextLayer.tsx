import type { AppState } from "@excalidraw/excalidraw/types";
import { RichTextEditor, MIN_BLOCK_HEIGHT } from "../richtext/RichTextEditor";
import type { RichTextBlock } from "./richTextBlocks";

export type Viewport = {
  scrollX: number;
  scrollY: number;
  zoom: AppState["zoom"];
  offsetLeft: number;
  offsetTop: number;
};

type Props = {
  blocks: RichTextBlock[];
  viewport: Viewport | null;
  hostRect: DOMRect | null;
  activeId: string | null;
  seeds: Map<string, string>;
  onContentChange: (id: string, json: any, markdown: string) => void;
  onHeightChange: (id: string, height: number) => void;
  onExit: () => void;
  focusAt?: { id: string; x: number; y: number } | null;
  onActive?: (editor: import("@tiptap/core").Editor | null) => void;
  onCaret?: (rect: { top: number; bottom: number; left: number }) => void;
};

/**
 * Absolutely-positioned DOM layer sitting above the Excalidraw canvas.
 *
 * `pointer-events: none` on the layer means every click reaches the canvas
 * first -- selection, dragging, marquee and the toolbar all keep working
 * natively. Only the block currently being written to flips to `auto`.
 *
 * Positions are computed relative to the host from scroll and zoom, so they
 * stay right however the host moves in the page.
 */
export function RichTextLayer({
  blocks,
  viewport,
  hostRect,
  activeId,
  seeds,
  onContentChange,
  onHeightChange,
  onExit,
  focusAt,
  onActive,
  onCaret,
}: Props) {
  if (!viewport || !hostRect || blocks.length === 0) return null;

  const zoom = viewport.zoom.value;

  return (
    <div className="rich-layer">
      {blocks.map((block) => {
        // Relative to the host directly (not via Excalidraw's offsets, which can lag).
        const x = (block.x + viewport.scrollX) * zoom;
        const y = (block.y + viewport.scrollY) * zoom;

        return (
          <div
            key={block.id}
            data-rt-block=""
            data-rt-id={block.id}
            data-active={block.id === activeId ? "true" : "false"}
            className="rt-block"
            style={{
              left: x,
              top: y,
              width: block.width * zoom,
              height: Math.max(block.height, MIN_BLOCK_HEIGHT) * zoom,
            }}
          >
            <div
              className="rt-inner"
              style={{ width: block.width, transform: `scale(${zoom})` }}
            >
              <RichTextEditor
                doc={block.doc}
                seedMarkdown={seeds.get(block.id)}
                editable={block.id === activeId}
                onChange={(json, markdown) => onContentChange(block.id, json, markdown)}
                onHeight={(height) => onHeightChange(block.id, height)}
                onExit={onExit}
                focusAt={focusAt && focusAt.id === block.id ? focusAt : null}
                onActive={block.id === activeId ? onActive : undefined}
                onCaret={block.id === activeId ? onCaret : undefined}
              />
            </div>
          </div>
        );
      })}
    </div>
  );
}
