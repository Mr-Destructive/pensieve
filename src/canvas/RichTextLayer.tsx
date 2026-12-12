import { sceneCoordsToViewportCoords } from "@excalidraw/excalidraw";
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
};

/**
 * Absolutely-positioned DOM layer sitting above the Excalidraw canvas.
 *
 * `pointer-events: none` on the layer means every click reaches the canvas
 * first -- selection, dragging, marquee and the toolbar all keep working
 * natively. Only the block currently being written to flips to `auto`.
 *
 * Coordinates come from Excalidraw's own exported `sceneCoordsToViewportCoords`
 * (client pixels), minus our host's rect, so they stay correct regardless of
 * how the host is offset in the page.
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
}: Props) {
  if (!viewport || !hostRect || blocks.length === 0) return null;

  const zoom = viewport.zoom.value;

  return (
    <div className="rich-layer">
      {blocks.map((block) => {
        const { x, y } = sceneCoordsToViewportCoords(
          { sceneX: block.x, sceneY: block.y },
          viewport,
        );

        return (
          <div
            key={block.id}
            data-rt-block=""
            data-active={block.id === activeId ? "true" : "false"}
            className="rt-block"
            style={{
              left: x - hostRect.left,
              top: y - hostRect.top,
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
              />
            </div>
          </div>
        );
      })}
    </div>
  );
}
