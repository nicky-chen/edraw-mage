import type { Decoration } from "@/lib/types/bindings/Decoration";
import type { TextLine } from "@/lib/types/bindings/TextLine";

/**
 * 页面装饰的渲染层（边框和标题、水印）：几何全由引擎按页面坐标算好，这里只照着画。
 * 装饰不是元素——不响应指针，不进命中 / 选中 / 对齐，调用方把它画在背景之后、元素之前。
 */

/** 对齐方式 → SVG 的 text-anchor（与画元素文字是同一套约定：x 是文字行的锚点）。 */
function textAnchorOf(align: TextLine["style"]["align"]): "start" | "middle" | "end" {
  switch (align) {
    case "left":
      return "start";
    case "right":
      return "end";
    case "center":
      return "middle";
  }
}

/** 装饰里的一行文字（标题的一行，或水印的一个锚点上的一行）。 */
function DecorationText({ line }: { line: TextLine }) {
  return (
    <text
      x={line.x}
      y={line.y}
      fontFamily={line.style.font_family}
      fontSize={line.style.font_size}
      fill={line.style.color}
      fontWeight={line.style.bold ? "bold" : undefined}
      fontStyle={line.style.italic ? "italic" : undefined}
      textAnchor={textAnchorOf(line.style.align)}
      dominantBaseline="central"
    >
      {line.content}
    </text>
  );
}

/**
 * 一页的装饰，按引擎给的顺序画（水印 → 边框 → 标题）。
 * `thin` 给缩略图（页面导航小窗）用：边框线按屏幕像素画细一点，缩得再小也看得见。
 */
export function PageDecorations({
  decorations,
  thin = false,
}: {
  decorations: readonly Decoration[];
  thin?: boolean;
}) {
  if (decorations.length === 0) return null;
  return (
    <g data-canvas="decorations" aria-hidden="true" pointerEvents="none">
      {decorations.map((decoration, index) => {
        switch (decoration.kind) {
          case "frame":
            return (
              <path
                key={index}
                data-decoration="frame"
                d={decoration.path}
                fill="none"
                stroke={decoration.stroke}
                strokeWidth={decoration.stroke_width}
                strokeOpacity={decoration.stroke_opacity !== 1 ? decoration.stroke_opacity : undefined}
                strokeDasharray={decoration.stroke_dasharray ?? undefined}
                strokeLinejoin="round"
                strokeLinecap="round"
                vectorEffect={thin ? "non-scaling-stroke" : undefined}
              />
            );
          case "title":
            return (
              <g key={index} data-decoration="title">
                {decoration.lines.map((line, lineIndex) => (
                  <DecorationText key={lineIndex} line={line} />
                ))}
              </g>
            );
          case "watermark":
            return (
              <g
                key={index}
                data-decoration="watermark"
                opacity={decoration.opacity !== 1 ? decoration.opacity : undefined}
              >
                {decoration.tiles.map((tile, tileIndex) => (
                  <g
                    key={tileIndex}
                    transform={`translate(${tile.x} ${tile.y}) rotate(${decoration.rotation})`}
                  >
                    {decoration.lines.map((line, lineIndex) => (
                      <DecorationText key={lineIndex} line={line} />
                    ))}
                  </g>
                ))}
              </g>
            );
        }
      })}
    </g>
  );
}