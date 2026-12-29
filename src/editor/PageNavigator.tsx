import { useRef, type PointerEvent as ReactPointerEvent } from "react";
import { useTranslation } from "react-i18next";

import type { Decoration } from "@/lib/types/bindings/Decoration";
import type { BackgroundImageRef } from "@/lib/types/bindings/BackgroundImageRef";
import type { Point } from "@/lib/types/bindings/Point";
import type { RenderItem } from "@/lib/types/bindings/RenderItem";

import { itemTransform } from "@/rendering/SvgScene";
import { PageDecorations } from "@/rendering/Decorations";
import { PageBackground } from "@/rendering/PageBackground";
import {
  fitBounds,
  navigatorWorld,
  pagePlacement,
  panCenteredAt,
  viewportRect,
  type PageSize,
  type Pan,
} from "./layout";

/** 导航器小窗的尺寸（px）与内衬：与样式里的 `w-48` / `h-36` 一致。 */
const NAVIGATOR = { width: 192, height: 144, inset: 6 } as const;

/**
 * 页面导航器（画布右下角的小窗）：按比例画出页面与上面的内容，框出视口此刻看得见的范围。
 * 在里面按下 / 拖动就平移画布——点在视口框里拖着走（保持抓取点），点在外面视口中心直接跳到指针处。
 * 只做视图：几何全在 `layout.ts` 里按已有的平移范围算，不碰文档。
 */
export function PageNavigator({
  viewport,
  zoom,
  page,
  pan,
  items,
  decorations,
  backgroundImage,
  onPanChange,
}: {
  /** 画布视口的尺寸（px）。 */
  viewport: { width: number; height: number };
  zoom: number;
  page: PageSize;
  pan: Pan;
  /** 当前页的渲染项：缩略图照它们画（与画布同一份，不另取）。 */
  items: RenderItem[];
  /** 当前页的页面装饰（水印 / 边框与标题）：缩略图里也要看得见。 */
  decorations: readonly Decoration[];
  /** 当前页的背景图；没有就不画。 */
  backgroundImage?: BackgroundImageRef | null;
  onPanChange: (pan: Pan) => void;
}) {
  const { t } = useTranslation();
  /** 正在拖：抓住时「视口中心 − 指针」的偏移（页面坐标）；点在视口框外按下时为 null。 */
  const drag = useRef<{ offset: Point | null } | null>(null);

  const { origin } = pagePlacement(viewport.width, viewport.height, zoom, page, pan);
  const world = navigatorWorld(viewport.width, viewport.height, zoom, page, pan);
  const visible = viewportRect(viewport.width, viewport.height, zoom, origin);
  const fit = fitBounds(world, NAVIGATOR.width, NAVIGATOR.height, NAVIGATOR.inset);

  /** 指针 → 页面坐标：按「装进小窗」的缩放与偏移换算。 */
  const pagePoint = (event: ReactPointerEvent<SVGSVGElement>): Point => {
    const rect = event.currentTarget.getBoundingClientRect();
    return {
      x: world.min_x + (event.clientX - rect.left - fit.left) / fit.scale,
      y: world.min_y + (event.clientY - rect.top - fit.top) / fit.scale,
    };
  };

  /** 让视口跟着指针走：抓着视口框时保持抓取点与视口中心的相对位置。 */
  const seek = (event: ReactPointerEvent<SVGSVGElement>) => {
    const point = pagePoint(event);
    const offset = drag.current?.offset;
    const center = offset ? { x: point.x + offset.x, y: point.y + offset.y } : point;
    onPanChange(panCenteredAt(viewport.width, viewport.height, zoom, page, center));
  };

  return (
    <div
      data-page-navigator=""
      role="group"
      aria-label={t("editor.navigator")}
      className="absolute bottom-5 right-4 rounded-md border border-border bg-background p-1"
    >
      <svg
        width={NAVIGATOR.width}
        height={NAVIGATOR.height}
        viewBox={`${world.min_x} ${world.min_y} ${world.max_x - world.min_x} ${
          world.max_y - world.min_y
        }`}
        data-navigator-frame=""
        className="block touch-none cursor-move"
        onPointerDown={(event) => {
          if (event.button !== 0) return;
          event.preventDefault();
          try {
            event.currentTarget.setPointerCapture(event.pointerId);
          } catch {
            // 捕获不到就只靠小窗内的抬起
          }
          const point = pagePoint(event);
          const inside =
            point.x >= visible.min_x &&
            point.x <= visible.max_x &&
            point.y >= visible.min_y &&
            point.y <= visible.max_y;
          drag.current = {
            offset: inside
              ? {
                  x: (visible.min_x + visible.max_x) / 2 - point.x,
                  y: (visible.min_y + visible.max_y) / 2 - point.y,
                }
              : null,
          };
          seek(event);
        }}
        onPointerMove={(event) => {
          if (drag.current) seek(event);
        }}
        onPointerUp={() => {
          drag.current = null;
        }}
        onPointerCancel={() => {
          drag.current = null;
        }}
        onContextMenu={(event) => event.preventDefault()}
      >
        <rect
          x={world.min_x}
          y={world.min_y}
          width={world.max_x - world.min_x}
          height={world.max_y - world.min_y}
          className="fill-canvas-workspace"
        />
        <rect
          x={0}
          y={0}
          width={page.width}
          height={page.height}
          className="fill-canvas-paper stroke-border"
          vectorEffect="non-scaling-stroke"
        />
        <PageBackground image={backgroundImage} width={page.width} height={page.height} />
        {/* 页面装饰：按屏幕像素描边，缩得再小也看得见 */}
        <PageDecorations decorations={decorations} thin />
        {/* 内容缩略图：只画轮廓与填充（描边宽度不随缩放变细），文字只画底框 */}
        <g data-navigator-content="" aria-hidden="true">
          {items.map((item) =>
            item.kind === "text" || !item.path ? (
              <rect
                key={item.id}
                x={0}
                y={0}
                width={item.width}
                height={item.height}
                transform={itemTransform(item, true)}
                fill={item.fill ?? "none"}
                stroke={item.stroke}
                vectorEffect="non-scaling-stroke"
              />
            ) : (
              <path
                key={item.id}
                d={item.path}
                transform={itemTransform(item, true)}
                fill={item.fill ?? "none"}
                stroke={item.stroke}
                vectorEffect="non-scaling-stroke"
              />
            ),
          )}
        </g>
        {/* 视口框：此刻看得见的范围 */}
        <rect
          data-navigator-viewport=""
          x={visible.min_x}
          y={visible.min_y}
          width={visible.max_x - visible.min_x}
          height={visible.max_y - visible.min_y}
          className="fill-primary/10 stroke-primary"
          vectorEffect="non-scaling-stroke"
        />
      </svg>
    </div>
  );
}
