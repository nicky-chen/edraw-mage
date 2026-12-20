import {
  type PointerEvent as ReactPointerEvent,
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { useTranslation } from "react-i18next";

import { Icon } from "@/components/icons/Icon";
import { isSymbolDrag, readSymbolDrop, type SymbolDragPayload } from "@/library/symbolDrag";
import { insertShape, pickAt } from "@/lib/ipc";
import type { ConnectorKind } from "@/lib/types/bindings/ConnectorKind";
import type { Endpoint } from "@/lib/types/bindings/Endpoint";
import type { GestureKind } from "@/lib/types/bindings/GestureKind";
import type { Handle } from "@/lib/types/bindings/Handle";
import type { Point } from "@/lib/types/bindings/Point";
import type { RenderItem } from "@/lib/types/bindings/RenderItem";
import type { TextStyle } from "@/lib/types/bindings/TextStyle";
import type { SceneDto } from "@/lib/types/bindings/SceneDto";
import {
  formatShortcutField,
  formatToggle,
  useEditorActions,
  type DrawTool,
  type Tool,
  type ViewSettings,
} from "@/lib/editorActions";import {
  PAGE,
  PAGE_MARGIN,
  RULER,
  pageOrigin,
  pagePlacement,
  rulerTicks,
  type PageSize,
  type Pan,
  type ViewportPoint,
} from "./layout";
import { unconstrained, type EditorSession, type GestureModifiers } from "./useEditorSession";

/** 取色色带：色块 8×16，间距 1。色值是内容数据（调色板），不走界面令牌。 */
const HUES = [0, 15, 30, 45, 60, 90, 120, 150, 180, 210, 240, 270, 300, 330];
const SHADES = [72, 55, 40, 27, 15];
const GRAYS = [100, 92, 82, 70, 58, 45, 32, 18, 8, 0];
const PALETTE = [
  ...HUES.flatMap((hue) => SHADES.map((light) => `hsl(${hue} 78% ${light}%)`)),
  ...GRAYS.map((light) => `hsl(0 0% ${light}%)`),
];

function ColorStrip() {
  const { t } = useTranslation();
  return (
    <div className="flex h-colorstrip shrink-0 items-center border-t border-border bg-background">
      <button
        type="button"
        aria-label={t("library.colorStrip")}
        title={t("library.colorStrip")}
        className="flex h-full w-ruler items-center justify-center text-tertiary hover:text-foreground"
      >
        <Icon name="chevronRight" size={10} />
      </button>
      <div className="flex min-w-0 flex-1 items-center gap-px overflow-hidden px-0.5">
        {PALETTE.map((color) => (
          <button
            key={color}
            type="button"
            aria-label={color}
            title={color}
            className="h-4 w-2 shrink-0"
            style={{ backgroundColor: color }}
          />
        ))}
      </div>
      <button
        type="button"
        aria-label={t("library.colorStripSettings")}
        title={t("library.colorStripSettings")}
        className="flex h-full w-6 items-center justify-center text-foreground hover:text-primary"
      >
        <Icon name="settings" size={14} />
      </button>
    </div>
  );
}

/** 标尺刻度：页面原点为 0，向左 / 上为负。 */
function useRuler(length: number, origin: number, zoom: number) {
  return {
    minor: rulerTicks(length, origin, zoom, RULER.minor),
    major: rulerTicks(length, origin, zoom, RULER.major),
    labels: rulerTicks(length, origin, zoom, RULER.label),
  };
}

function HRuler({ width, origin, zoom }: { width: number; origin: number; zoom: number }) {
  const { minor, major, labels } = useRuler(width, origin, zoom);
  return (
    <svg width={width} height={21} className="shrink-0 block" aria-hidden="true">
      <rect width={width} height={21} className="fill-background" />
      {minor.map((v) => {
        const x = origin + v * zoom;
        return (
          <line
            key={`m${v}`}
            x1={x}
            x2={x}
            y1={12}
            y2={21}
            className="stroke-icon-gray"
            strokeWidth={0.5}
          />
        );
      })}
      {major.map((v) => {
        const x = origin + v * zoom;
        return (
          <line
            key={`M${v}`}
            x1={x}
            x2={x}
            y1={8}
            y2={21}
            className="stroke-icon-gray"
            strokeWidth={0.5}
          />
        );
      })}
      {labels.map((v) => (
        <text key={`l${v}`} x={origin + v * zoom + 3} y={10} fontSize={9} className="fill-tertiary">
          {v}
        </text>
      ))}
    </svg>
  );
}

function VRuler({ height, origin, zoom }: { height: number; origin: number; zoom: number }) {
  const { minor, major, labels } = useRuler(height, origin, zoom);
  return (
    <svg width={21} height={height} className="block shrink-0" aria-hidden="true">
      <rect width={21} height={height} className="fill-background" />
      {minor.map((v) => {
        const y = origin + v * zoom;
        return (
          <line
            key={`m${v}`}
            x1={12}
            x2={21}
            y1={y}
            y2={y}
            className="stroke-icon-gray"
            strokeWidth={0.5}
          />
        );
      })}
      {major.map((v) => {
        const y = origin + v * zoom;
        return (
          <line
            key={`M${v}`}
            x1={8}
            x2={21}
            y1={y}
            y2={y}
            className="stroke-icon-gray"
            strokeWidth={0.5}
          />
        );
      })}
      {labels.map((v) => (
        <text key={`l${v}`} x={2} y={origin + v * zoom + 9} fontSize={9} className="fill-tertiary">
          {v}
        </text>
      ))}
    </svg>
  );
}

/** 滚动条滑块的最短长度（px）：能滚的范围再大，滑块也要好点中。 */
const MIN_SCROLL_THUMB = 24;

interface ScrollbarProps {
  vertical?: boolean;
  /** 轨道长度（px）。 */
  track: number;
  /** 视口里看得见的长度（px）：决定滑块有多长。 */
  visible: number;
  /** 一共能滚动的距离（px）。 */
  range: number;
  /** 当前滚到的位置（0 = 最靠上 / 左，1 = 最靠下 / 右）。 */
  fraction: number;
  label: string;
  onChange: (fraction: number) => void;
}

/** 画布的滚动条：滑块长度 = 看得见的部分占「可滚动总长度」的比例；拖滑块、点轨道都平移画布。 */
function Scrollbar({ vertical, track, visible, range, fraction, label, onChange }: ScrollbarProps) {
  /** 抓取点离滑块开头的距离（px）；没在拖为 null。 */
  const grab = useRef<number | null>(null);
  const thumb = Math.max(MIN_SCROLL_THUMB, (track * visible) / Math.max(1, visible + range));
  const travel = Math.max(1, track - thumb);
  const start = travel * fraction;
  const positionOf = (event: ReactPointerEvent<HTMLDivElement>) => {
    const rect = event.currentTarget.getBoundingClientRect();
    return vertical ? event.clientY - rect.top : event.clientX - rect.left;
  };
  const seek = (startPosition: number) =>
    onChange(Math.min(1, Math.max(0, startPosition / travel)));
  return (
    <div
      role="scrollbar"
      aria-label={label}
      aria-orientation={vertical ? "vertical" : "horizontal"}
      aria-valuenow={Math.round(fraction * 100)}
      aria-valuemin={0}
      aria-valuemax={100}
      data-scrollbar={vertical ? "vertical" : "horizontal"}
      className={vertical ? "relative w-scrollbar shrink-0" : "relative h-scrollbar w-full"}
      onPointerDown={(event) => {
        event.preventDefault();
        capturePointer(event.currentTarget, event.pointerId);
        const position = positionOf(event);
        // 点在滑块上：记住抓取点，拖动时保持相对位置；点在轨道上：先把滑块中心挪过去
        const onThumb = position >= start && position <= start + thumb;
        if (!onThumb) seek(position - thumb / 2);
        grab.current = onThumb ? position - start : thumb / 2;
      }}
      onPointerMove={(event) => {
        if (grab.current === null) return;
        seek(positionOf(event) - grab.current);
      }}
      onPointerUp={() => {
        grab.current = null;
      }}
      onPointerCancel={() => {
        grab.current = null;
      }}
    >
      <span
        className={
          vertical
            ? "absolute left-1/2 w-1.5 -translate-x-1/2 rounded-full bg-scrollbar-thumb"
            : "absolute top-1/2 h-1.5 -translate-y-1/2 rounded-full bg-scrollbar-thumb"
        }
        style={vertical ? { top: start, height: thumb } : { left: start, width: thumb }}
      />
    </div>
  );
}

// ---------------------------------------------------------------------------
// 场景渲染：几何全部由 Rust 算好（渲染项），这里只把字段设置到 SVG 节点上
// ---------------------------------------------------------------------------

/** 图形路径的变换（含镜像）；文字行不镜像，保持可读。 */
function itemTransform(item: RenderItem, withFlip: boolean): string {
  return `translate(${item.x} ${item.y})${itemLocalTransform(item, withFlip)}`;
}

/** 元素框内的变换：绕中心旋转 + 镜像，不含位移。 */
function itemLocalTransform(item: RenderItem, withFlip: boolean): string {
  let transform = "";
  if (item.rotation !== 0) {
    transform += ` rotate(${item.rotation} ${item.width / 2} ${item.height / 2})`;
  }
  if (withFlip) {
    if (item.flip_h) transform += ` translate(${item.width} 0) scale(-1 1)`;
    if (item.flip_v) transform += ` translate(0 ${item.height}) scale(1 -1)`;
  }
  return transform;
}

function textAnchorOf(
  align: RenderItem["text"][number]["style"]["align"],
): "start" | "middle" | "end" {
  switch (align) {
    case "left":
      return "start";
    case "center":
      return "middle";
    case "right":
      return "end";
  }
}

/** 元素阴影滤镜的 id（同一页里每个带阴影的元素一个滤镜，定义在页面 `<defs>` 里）。 */
const shadowFilterId = (id: string) => `canvas-shadow-${id}`;

/** 元素外阴影的 SVG 滤镜：偏移按文档坐标，模糊半径是高斯标准差的两倍（与 CSS 的 blur 一致）。 */
export function ShadowFilter({ item }: { item: RenderItem }) {
  const shadow = item.shadow;
  if (!shadow) return null;
  return (
    <filter
      id={shadowFilterId(item.id)}
      // 滤镜区域默认只比图形大一成，大阴影会被裁掉：按图形包围盒放宽
      x="-100%"
      y="-100%"
      width="300%"
      height="300%"
    >
      <feDropShadow
        dx={shadow.offset_x}
        dy={shadow.offset_y}
        stdDeviation={shadow.blur / 2}
        floodColor={shadow.color}
        floodOpacity={shadow.opacity}
      />
    </filter>
  );
}

/** 元素渐变填充的 id（每个渐变填充的元素一份，定义在页面 `<defs>` 里）。 */
const gradientIdOf = (id: string) => `canvas-gradient-${id}`;

/** 渐变填充的 SVG 定义：端点是元素局部坐标（引擎按 CSS 线性渐变的规则算好），旋转 / 镜像跟着元素走。 */
function GradientDef({ item }: { item: RenderItem }) {
  const gradient = item.gradient;
  if (!gradient || item.fill === null) return null;
  return (
    <linearGradient
      id={gradientIdOf(item.id)}
      gradientUnits="userSpaceOnUse"
      x1={gradient.x1}
      y1={gradient.y1}
      x2={gradient.x2}
      y2={gradient.y2}
    >
      <stop offset="0" stopColor={item.fill} />
      <stop offset="1" stopColor={gradient.to} />
    </linearGradient>
  );
}

/** 悬浮「+」离图形边的间距、半径与十字半长（屏幕 px，随缩放换算成文档单位）。 */
const QUICK_ADD_GAP = 18;
const QUICK_ADD_RADIUS = 9;
/** 悬浮图形外围的「+」活动带：外接框向外扩这么宽（屏幕 px）之内指针仍算悬浮着。 */
const HOVER_MARGIN = QUICK_ADD_GAP + QUICK_ADD_RADIUS + 4;
/** 渲染项的呈现外接框（文档坐标）：旋转过的元素按旋转后的占位算，「+」与悬浮带跟着视觉走。 */
function presentedBox(item: RenderItem) {
  if (item.rotation % 360 === 0)
    return { x: item.x, y: item.y, width: item.width, height: item.height };
  const theta = (item.rotation * Math.PI) / 180;
  const width = Math.abs(item.width * Math.cos(theta)) + Math.abs(item.height * Math.sin(theta));
  const height = Math.abs(item.width * Math.sin(theta)) + Math.abs(item.height * Math.cos(theta));
  return {
    x: item.x + item.width / 2 - width / 2,
    y: item.y + item.height / 2 - height / 2,
    width,
    height,
  };
}

/** 胶点 ✕ 的半臂长（屏幕 px）。 */
const GLUE_MARK = 3.5;
/** 连接线端点手柄 / 拐点手柄的半径（屏幕 px）。 */
const ENDPOINT_RADIUS = 5;
const WAYPOINT_RADIUS = 4;
/** 连接线的命中区宽度（屏幕 px）：线本身很细，垫一条透明宽线才好点中。 */
const CONNECTOR_HIT_WIDTH = 12;
/** 「文本」工具单击（与双击空白）时放进页面的文本框尺寸（pt）；拖出多大就是多大。 */
const TEXT_BOX = { width: 160, height: 40 };
/** 绘图工具单击时落下的默认尺寸（pt）：取参考软件的默认设置（RectWidth / RectHeight / EllipseWidth / EllipseHeight）。 */
const DRAW_DEFAULTS = {
  rectangle: { width: 100, height: 22 },
  ellipse: { width: 160, height: 100 },
} as const;
/** 按下到松开不超过这么多屏幕像素算「点了一下」（没拖动）。 */
/** 拖动阈值（屏幕像素）：指针挪出这么多才算拖，否则按下再松开只是点击（手抖、双击的第二下不算拖）。 */
const DRAG_THRESHOLD = 4;
/** 画完一个图形 / 文本框之后这么久之内（毫秒）的双击不算数：那是画的那一下点快了，不是要编辑文字或再放文本框。 */
const AFTER_PLACE_DBLCLICK_MS = 500;

/** 单个元素的渲染节点。`data-element-id` 是前端识别点中元素的唯一依据。
 *  `hideText`：双击编辑期间文字由 HTML 覆盖层显示，这里的文字行先藏起来。
 *  `hitInterior`：在节点内部垫一块透明的命中区（已选中且无填充的图形用）——外观不变，但能从图形内部按下、拖动。 */
export function ItemNode({
  item,
  zoom,
  hideText,
  hitInterior = false,
}: {
  item: RenderItem;
  zoom: number;
  hideText: boolean;
  hitInterior?: boolean;
}) {
  const shapeTransform = itemTransform(item, true);
  const textTransform = itemTransform(item, false);
  // 填充：单色是色值，渐变指向 <defs> 里的定义；填充 / 线条的透明度不是 1 时才写属性
  const fillPaint =
    item.gradient && item.fill !== null
      ? `url(#${gradientIdOf(item.id)})`
      : (item.fill ?? "none");
  const fillOpacity = item.fill_opacity !== 1 ? item.fill_opacity : undefined;
  const strokeOpacity = item.stroke_opacity !== 1 ? item.stroke_opacity : undefined;
  const pathProps = {
    d: item.path ?? undefined,
    fill: fillPaint,
    fillOpacity,
    stroke: item.stroke,
    strokeOpacity,
    strokeWidth: item.stroke_width,
    strokeDasharray: item.stroke_dasharray ?? undefined,
    strokeLinejoin: "round" as const,
    strokeLinecap: "round" as const,
  };
  // 文本框的底与边框：没有填充时垫一块透明的（放大命中区），有线就照画
  const boxStroke = item.stroke_width > 0 && item.stroke_opacity > 0;
  const boxProps = {
    x: 0,
    y: 0,
    width: item.width,
    height: item.height,
    transform: textTransform,
    fill: item.fill === null ? "transparent" : fillPaint,
    fillOpacity,
    stroke: boxStroke ? item.stroke : "none",
    strokeOpacity,
    strokeWidth: boxStroke ? item.stroke_width : undefined,
    strokeDasharray: boxStroke ? (item.stroke_dasharray ?? undefined) : undefined,
  };
  return (
    <g data-element-id={item.id}>
      {/* 已选中且无填充的图形：轮廓以内垫一块透明命中区。没填充时内部点不中（引擎也只认描边），
          从图形里面就拖不动它；这块不描边、全透明，除了能点中什么都没画出来 */}
      {hitInterior && item.path && (
        <path
          data-hit="interior"
          d={item.path}
          transform={shapeTransform}
          fill="transparent"
          stroke="none"
          pointerEvents="all"
        />
      )}
      {/* 连接线很细：垫一条透明的宽线放大命中区；文本框同理垫一块透明底 */}
      {item.path && item.kind === "connector" && (
        <path
          d={item.path}
          transform={shapeTransform}
          fill="none"
          stroke="transparent"
          strokeWidth={CONNECTOR_HIT_WIDTH / zoom}
        />
      )}
      {item.kind === "text" && <rect data-text-box {...boxProps} />}
      {item.path && item.shadow && (
        // 带阴影：滤镜挂在外层组上（坐标系只平移、不旋转），投影方向不随图形旋转
        <g transform={`translate(${item.x} ${item.y})`} filter={`url(#${shadowFilterId(item.id)})`}>
          <path {...pathProps} transform={itemLocalTransform(item, true)} />
        </g>
      )}
      {item.path && !item.shadow && <path {...pathProps} transform={shapeTransform} />}
      {/* 形状的细节线（分隔线、折角）：只描边，跟随图形的位移、旋转与镜像 */}
      {item.detail_path && (
        <path
          d={item.detail_path}
          transform={shapeTransform}
          fill="none"
          stroke={item.stroke}
          strokeOpacity={strokeOpacity}
          strokeWidth={item.stroke_width}
          strokeDasharray={item.stroke_dasharray ?? undefined}
          strokeLinejoin="round"
          strokeLinecap="round"
        />
      )}
      {item.marker_path && (
        <path
          d={item.marker_path}
          transform={shapeTransform}
          fill={item.stroke}
          fillOpacity={strokeOpacity}
          stroke="none"
        />
      )}
      {!hideText &&
        item.text.map((line, index) => (
          <g key={index}>
            {/* 高光色块：垫在文字下面，跟着文字的位移与对齐 */}
            {line.highlight && (
              <rect
                data-text-highlight
                x={line.highlight.min_x}
                y={line.highlight.min_y}
                width={line.highlight.max_x - line.highlight.min_x}
                height={line.highlight.max_y - line.highlight.min_y}
                fill={line.style.highlight ?? "none"}
                transform={textTransform}
              />
            )}
            <text
              x={line.x}
              y={line.y}
              // 上标 / 下标：基线位移向上为正，SVG 的 dy 向下为正
              dy={line.baseline_shift !== 0 ? -line.baseline_shift : undefined}
              transform={textTransform}
              fontFamily={line.style.font_family}
              fontSize={line.style.font_size}
              fill={line.style.color}
              fontWeight={line.style.bold ? "bold" : undefined}
              fontStyle={line.style.italic ? "italic" : undefined}
              // 下划线与删除线可以同时有；都没有就不写（CSS 的 text-decoration 多个值用空格隔开）
              textDecoration={
                [line.style.underline && "underline", line.style.strike && "line-through"]
                  .filter(Boolean)
                  .join(" ") || undefined
              }
              textAnchor={textAnchorOf(line.style.align)}
              dominantBaseline="central"
            >
              {line.content}
            </text>
          </g>
        ))}
    </g>
  );
}

type ResizeHandle = Exclude<Handle, "rotate">;

/** 缩放手柄在未旋转的选区上的拖动方向（度；屏幕坐标，顺时针为正）：
 *  东西向 0°、西北—东南 45°、南北向 90°、东北—西南 135°。 */
const RESIZE_DIRECTION: Record<ResizeHandle, number> = {
  e: 0,
  w: 0,
  nw: 45,
  se: 45,
  n: 90,
  s: 90,
  ne: 135,
  sw: 135,
};

/** 方向归到最近的 45° 之后的光标：横、左上—右下、竖、右上—左下。方向是一条线，180° 一循环。 */
const DIRECTION_CURSORS = [
  "cursor-ew-resize",
  "cursor-nwse-resize",
  "cursor-ns-resize",
  "cursor-nesw-resize",
];

/** 手柄光标：按手柄的实际朝向取最近的 45°——选区转了多少度，手柄的拖动方向跟着转。 */
function handleCursor(handle: Handle, rotation: number): string {
  // 旋转手柄单独画、不在这张表里；真传进来也不给它定光标（维持现状）
  if (handle === "rotate") return "";
  const degrees = (((RESIZE_DIRECTION[handle] + rotation) % 180) + 180) % 180;
  return DIRECTION_CURSORS[Math.round(degrees / 45) % 4];
}

/** 选中框：虚线随元素旋转、8 个缩放手柄 + 旋转手柄（位置与屏幕恒定尺寸都来自 Rust）。
 *  选区不可缩放（`resizable` 为假：选中有锁定的元素、或只有连接线）时不画缩放手柄。 */
function SelectionOverlay({ scene, zoom }: { scene: SceneDto; zoom: number }) {
  const selection = scene.selection;
  if (!selection) return null;
  const { geometry } = selection;
  const handleSize = 8 / zoom;
  const points = geometry.corners.map((p) => `${p.x},${p.y}`).join(" ");
  return (
    <g data-selection aria-hidden="true">
      <polygon
        points={points}
        fill="none"
        className="stroke-primary"
        strokeWidth={1 / zoom}
        strokeDasharray={`${5 / zoom} ${3 / zoom}`}
      />
      {selection.resizable !== false &&
        geometry.handles.map((handle) => (
          <rect
            key={handle.handle}
            data-handle={handle.handle}
            x={handle.x - handleSize / 2}
            y={handle.y - handleSize / 2}
            width={handleSize}
            height={handleSize}
            className={`fill-background stroke-primary ${handleCursor(handle.handle, geometry.rotation)}`}
            strokeWidth={1 / zoom}
          />
        ))}
      <circle
        data-handle="rotate"
        cx={geometry.rotate_handle.x}
        cy={geometry.rotate_handle.y}
        r={5 / zoom}
        className="fill-background stroke-primary"
        strokeWidth={1 / zoom}
      />
    </g>
  );
}

/** 胶点标记（✕）：从胶点按下即拉连接线。外圈透明的圆放大命中区。
 *  `owner` 是胶点所属的元素：极速连接时悬浮着的图形也画胶点，按下要知道从谁拉线。 */
function GlueMarkers({ points, zoom, owner }: { points: Point[]; zoom: number; owner?: string }) {
  const arm = GLUE_MARK / zoom;
  return (
    <g aria-hidden="true">
      {points.map((point, index) => (
        <g
          key={index}
          data-glue={index}
          data-for={owner}
          data-canvas="glue"
          className="cursor-crosshair"
        >
          <line
            x1={point.x - arm}
            y1={point.y - arm}
            x2={point.x + arm}
            y2={point.y + arm}
            className="stroke-primary"
            strokeWidth={1.5 / zoom}
          />
          <line
            x1={point.x - arm}
            y1={point.y + arm}
            x2={point.x + arm}
            y2={point.y - arm}
            className="stroke-primary"
            strokeWidth={1.5 / zoom}
          />
          <circle cx={point.x} cy={point.y} r={10 / zoom} fill="transparent" />
        </g>
      ))}
    </g>
  );
}

/** 连接线的端点手柄（拖 = 改接别的图形或拉成自由端）与拐点手柄（拖 = 改线形）。 */
function ConnectorHandles({
  item,
  waypoints,
  zoom,
}: {
  item: RenderItem;
  waypoints: Point[];
  zoom: number;
}) {
  return (
    <g aria-hidden="true">
      {item.ends.map((end, index) => (
        <circle
          key={`end${index}`}
          data-endpoint={index}
          cx={end.x}
          cy={end.y}
          r={ENDPOINT_RADIUS / zoom}
          className="fill-background stroke-primary"
          strokeWidth={1.5 / zoom}
        />
      ))}
      {waypoints.map((point, index) => (
        <circle
          key={`way${index}`}
          data-waypoint={index}
          cx={point.x}
          cy={point.y}
          r={WAYPOINT_RADIUS / zoom}
          className="fill-primary stroke-background"
          strokeWidth={1 / zoom}
        />
      ))}
    </g>
  );
}

/** 悬浮「+」：贴着图形四边中点外侧，点一下在该方向放一个相连的新图形。
 *  位置随图形旋转（与引擎的胶点、快速添加的落点同一个转法）：图形转了 90°，原来看着在上边的「+」就在右边。 */
function QuickAdd({ item, zoom }: { item: RenderItem; zoom: number }) {
  const gap = QUICK_ADD_GAP / zoom;
  const radius = QUICK_ADD_RADIUS / zoom;
  const arm = 4 / zoom;
  // 顺序 = 胶点序号：0 上、1 右、2 下、3 左。先在元素框里写出「边中点往外 gap」，再绕中心转
  const half = { x: item.width / 2, y: item.height / 2 };
  const local: Array<[number, number]> = [
    [half.x, -gap],
    [item.width + gap, half.y],
    [half.x, item.height + gap],
    [-gap, half.y],
  ];
  const theta = (item.rotation * Math.PI) / 180;
  const cos = Math.cos(theta);
  const sin = Math.sin(theta);
  const spots = local.map(([lx, ly]) => {
    const dx = lx - half.x;
    const dy = ly - half.y;
    return [item.x + half.x + dx * cos - dy * sin, item.y + half.y + dx * sin + dy * cos] as [
      number,
      number,
    ];
  });
  return (
    <g aria-hidden="true">
      {spots.map(([x, y], port) => (
        <g key={port} data-quick-add={port} data-for={item.id} className="cursor-pointer">
          <circle
            cx={x}
            cy={y}
            r={radius}
            className="fill-background stroke-muted-foreground/60"
            strokeWidth={1 / zoom}
          />
          <line
            x1={x - arm}
            y1={y}
            x2={x + arm}
            y2={y}
            className="stroke-foreground"
            strokeWidth={1.2 / zoom}
          />
          <line
            x1={x}
            y1={y - arm}
            x2={x}
            y2={y + arm}
            className="stroke-foreground"
            strokeWidth={1.2 / zoom}
          />
        </g>
      ))}
    </g>
  );
}

/** 页边距线与分页符（视图选项卡「显示」组的开关）。分页符：内容伸出页面时，把邻接的「页」
 *  （与页面同尺寸的格子）用虚线框画出来，让人看得出哪些内容印不到这一页上。 */
function PageGuides({
  scene,
  page,
  zoom,
  margins,
  pageBreak,
}: {
  scene: SceneDto;
  page: PageSize;
  zoom: number;
  margins: boolean;
  pageBreak: boolean;
}) {
  const content = pageBreak ? scene.content_bounds : null;
  const tiles: Array<[number, number]> = [];
  if (content) {
    const fromX = Math.floor(content.min_x / page.width);
    const toX = Math.floor(content.max_x / page.width);
    const fromY = Math.floor(content.min_y / page.height);
    const toY = Math.floor(content.max_y / page.height);
    if (fromX < 0 || toX > 0 || fromY < 0 || toY > 0) {
      for (let i = fromX; i <= toX; i++) {
        for (let j = fromY; j <= toY; j++) {
          if (i !== 0 || j !== 0) tiles.push([i, j]);
        }
      }
    }
  }
  const dash = `${4 / zoom} ${3 / zoom}`;
  return (
    <g aria-hidden="true">
      {margins && (
        <rect
          data-canvas="margins"
          x={PAGE_MARGIN}
          y={PAGE_MARGIN}
          width={page.width - 2 * PAGE_MARGIN}
          height={page.height - 2 * PAGE_MARGIN}
          fill="none"
          className="stroke-canvas-grid"
          strokeWidth={1 / zoom}
          strokeDasharray={dash}
        />
      )}
      {tiles.map(([i, j]) => (
        <rect
          key={`${i}:${j}`}
          data-canvas="page-break"
          x={i * page.width}
          y={j * page.height}
          width={page.width}
          height={page.height}
          fill="none"
          className="stroke-canvas-grid"
          strokeWidth={1 / zoom}
          strokeDasharray={dash}
        />
      ))}
    </g>
  );
}

/** 吸附参考线与框选橡皮筋。参考线可以关掉（视图选项卡的「显示」组）。 */
function Overlays({ scene, zoom, guides }: { scene: SceneDto; zoom: number; guides: boolean }) {
  return (
    <g aria-hidden="true">
      {guides && scene.guides.length > 0 && (
        <g data-canvas="guides">
          {scene.guides.map((guide, index) =>
            guide.axis === "x" ? (
              <line
                key={index}
                x1={guide.at}
                y1={0}
                x2={guide.at}
                y2={scene.page.height}
                className="stroke-primary"
                strokeWidth={1 / zoom}
              />
            ) : (
              <line
                key={index}
                x1={0}
                y1={guide.at}
                x2={scene.page.width}
                y2={guide.at}
                className="stroke-primary"
                strokeWidth={1 / zoom}
              />
            ),
          )}
        </g>
      )}
      {scene.marquee && (
        <rect
          x={scene.marquee.min_x}
          y={scene.marquee.min_y}
          width={scene.marquee.max_x - scene.marquee.min_x}
          height={scene.marquee.max_y - scene.marquee.min_y}
          className="fill-primary/10 stroke-primary"
          strokeWidth={1 / zoom}
          strokeDasharray={`${4 / zoom} ${3 / zoom}`}
        />
      )}
    </g>
  );
}

/** 读 contenteditable 的文字：按渲染后的换行取（textContent 不带 `<div>` / `<br>` 的换行）。 */
function readText(element: HTMLElement): string {
  return element.innerText ?? element.textContent ?? "";
}

/** 一行文字的行高（pt）：字体行高 × 用户设的行距倍数，与 Rust 排版用的同一个算法。 */
function lineHeightOf(style: TextStyle | undefined): number {
  if (!style) return 12;
  return style.font_size * 1.2 * Math.min(4, Math.max(0.5, style.line_height));
}

/** 文字编辑覆盖层：原位原字号显示，失焦 / Esc / Cmd+Enter 提交。几何仍由 Rust 排版，
 *  提交后以渲染项为准。 */
function TextEditor({
  item,
  zoom,
  left,
  top,
  onCommit,
}: {
  item: RenderItem;
  zoom: number;
  left: number;
  top: number;
  onCommit: (content: string) => void;
}) {
  const { t } = useTranslation();
  const { setTextStyle } = useEditorActions();
  const ref = useRef<HTMLDivElement>(null);
  const style = item.text[0]?.style;
  const shift = item.text[0]?.baseline_shift;
  // 进入编辑那一刻的文字：只在挂载时写进输入框一次，之后的场景刷新不该重写正在输入的内容。
  // 用原始文字，不用排版后的行——折行是排版推出来的，拿行拼回去会把折行写成真实换行
  const initialText = useRef(item.raw_text ?? item.text.map((line) => line.content).join("\n"));
  /** 输入法正在组字（候选窗开着）。 */
  const [composing, setComposing] = useState(false);

  useLayoutEffect(() => {
    const element = ref.current;
    if (!element) return;
    element.textContent = initialText.current;
    element.focus();
    // 全选：直接打字就覆盖原内容
    const range = document.createRange();
    range.selectNodeContents(element);
    const selection = window.getSelection();
    selection?.removeAllRanges();
    selection?.addRange(range);
  }, []);

  const commit = () => onCommit(ref.current ? readText(ref.current) : "");
  const justify =
    style?.v_align === "top" ? "flex-start" : style?.v_align === "bottom" ? "flex-end" : "center";
  // 编辑框高过元素框时从元素框的顶边往下长（长出来的部分也看得见）；
  // 元素是底对齐时改成从底边往上长，文字位置才和提交后一致
  const growUpward = style?.v_align === "bottom";

  return (
    <div
      ref={ref}
      role="textbox"
      aria-label={t("editor.textEditor")}
      aria-multiline="true"
      contentEditable
      suppressContentEditableWarning
      onBlur={() => {
        // 输入法还在组字：失焦交给输入法处理，别把半截拼音提交上去
        if (!composing) commit();
      }}
      onPointerDown={(event) => event.stopPropagation()}
      onCompositionStart={() => setComposing(true)}
      onCompositionEnd={() => setComposing(false)}
      onKeyDown={(event) => {
        // 按键归输入框：不冒泡到全局快捷键
        event.stopPropagation();
        // 输入法组字期间的按键是给候选窗的（Esc 取候选、回车上屏），不是给编辑器的
        if (composing || event.nativeEvent.isComposing || event.keyCode === 229) return;
        // 文字格式快捷键（Cmd / Ctrl + B / I / U）：改这段文字的整段样式。上面的 stopPropagation
        // 让编辑器的全局快捷键收不到这里的按键，所以在这里单独处理；内容不提交，接着编辑。
        // 当前开着就关，否则开；样式以元素自己的为准（还没输入文字时 text 行是空的）
        const field = formatShortcutField(event.nativeEvent);
        if (field) {
          event.preventDefault();
          setTextStyle(
            formatToggle(field, !((item.text_style ?? style)?.[field] ?? false)),
          );
          return;
        }
        if (event.key === "Escape" || (event.key === "Enter" && (event.metaKey || event.ctrlKey))) {
          event.preventDefault();
          commit();
        } else if (event.key === "Tab") {
          // Tab 不交出去：交出去焦点会离开编辑器、触发失焦提交
          event.preventDefault();
        }
      }}
      onPaste={(event) => {
        // 只收纯文本：富文本的样式与不换行空格不该混进内容
        const plain = event.clipboardData.getData("text/plain");
        if (!plain) return;
        event.preventDefault();
        document.execCommand("insertText", false, plain);
      }}
      className="absolute flex min-w-0 flex-col overflow-visible whitespace-pre-wrap break-words outline-none ring-1 ring-primary"
      style={{
        left,
        // 底对齐的元素：编辑框底边钉在元素框底边，往上长；其余钉顶边往下长。
        // `100%` 是画布容器的 高度，不必另外量
        top: growUpward ? undefined : top,
        bottom: growUpward ? `calc(100% - ${top + item.height * zoom}px)` : undefined,
        width: item.width * zoom,
        // 高度只当最小值：内容超出元素框时编辑框跟着长，打字时看得见后面几行
        minHeight: item.height * zoom,
        justifyContent: justify,
        fontFamily: style?.font_family,
        fontSize: `${(style?.font_size ?? 10) * zoom}px`,
        // 行距用排版的真实行高（字体行高 × 用户设的行距倍数），编辑时和提交后一致
        lineHeight: `${lineHeightOf(style) * zoom}px`,
        // 关了自动换行的文字：编辑框也不折行（每段一行，超出元素框的部分照样显示）
        whiteSpace: item.text_wrap === false ? "pre" : undefined,
        color: style?.color,
        fontWeight: style?.bold ? "bold" : undefined,
        fontStyle: style?.italic ? "italic" : undefined,
        // 下划线与删除线可以同时有；都没有就不写
        textDecoration:
          [style?.underline && "underline", style?.strike && "line-through"]
            .filter(Boolean)
            .join(" ") || undefined,
        textAlign: style?.align ?? "center",
        // 上下标：渲染项里的字号已是缩小后的，这里只补上基线位移；高光在编辑期间先铺满整个文字框
        transform: (shift ?? 0) !== 0 ? `translateY(${-(shift ?? 0) * zoom}px)` : undefined,
        backgroundColor: style?.highlight ?? undefined,
        boxDecorationBreak: "clone",
        WebkitBoxDecorationBreak: "clone",
      }}
    />
  );
}

// ---------------------------------------------------------------------------
// 指针交互：DOM 识别目标（data-element-id / data-handle / data-glue …），坐标换算后转发给命令层
// ---------------------------------------------------------------------------

type Drag =
  | { kind: "idle" }
  | { kind: "gesture" }
  /** 平移视口（空格 / 中键拖拽）：不发手势，只改前端的平移偏移。 */
  | { kind: "pan" }
  /** 绘图 / 文本工具按下了：拖出橡皮筋预览（纯视图，不等引擎往返），松手才落图形 / 文本框。
   *  `tool` 记下按下时用的是哪个工具；画到一半按 Esc 退出了工具，这一下作废（见 `cancelDrawing`）。 */
  | {
      kind: "drawing";
      tool: "draw" | "text";
      press: Point;
      clientX: number;
      clientY: number;
    }
  /** 等引擎往返（拾取、开手势）期间：这时的松开先记下，往返一完成立刻按它收尾。 */
  | { kind: "starting" }
  /** 按下了还没拖起来：指针挪过拖动阈值才真正开手势，原地按下再松开只是一次点击。 */
  | {
      kind: "pending";
      gesture: GestureKind;
      /** 拖出副本：按下时按着 Ctrl / Cmd（在元素上按下才算），开拖时带给引擎。 */
      copy: boolean;
      /** 按下点（文档坐标）：手势从这里开始，阈值内的那几像素不算位移。 */
      press: Point;
      clientX: number;
      clientY: number;
      /** 拖起来之后要打位移预览的元素。 */
      selection: string[];
    };

type PendingDrag = Extract<Drag, { kind: "pending" }>;
type DrawingDrag = Extract<Drag, { kind: "drawing" }>;

/** 橡皮筋预览（文档坐标）：按下点到当前指针的矩形；`kind` 记下按下时用的是哪个工具。 */
interface RubberBand {
  x: number;
  y: number;
  width: number;
  height: number;
  kind: "rectangle" | "ellipse" | "text";
}

/** 绘图 / 文本工具的橡皮筋：矩形 / 椭圆 / 文本框的虚线轮廓。只是预览，几何以引擎落的为准。 */
function DrawPreview({ band, zoom }: { band: RubberBand; zoom: number }) {
  const kind = band.kind;
  const stroke = {
    className: "fill-primary/10 stroke-primary",
    strokeWidth: 1 / zoom,
    strokeDasharray: `${4 / zoom} ${3 / zoom}`,
  };
  return (
    <g data-canvas="draw-preview" aria-hidden="true">
      {kind === "ellipse" ? (
        <ellipse
          cx={band.x + band.width / 2}
          cy={band.y + band.height / 2}
          rx={band.width / 2}
          ry={band.height / 2}
          {...stroke}
        />
      ) : (
        <rect x={band.x} y={band.y} width={band.width} height={band.height} {...stroke} />
      )}
    </g>
  );
}

/** 指针位置（屏幕坐标 + 修饰键）：等引擎往返的异步流程里不再碰 React 事件，先抄下来。 */
type PointerSample = { clientX: number; clientY: number; shift: boolean; alt: boolean };

const sampleOf = (event: ReactPointerEvent<HTMLDivElement>): PointerSample => ({
  clientX: event.clientX,
  clientY: event.clientY,
  shift: event.shiftKey,
  alt: event.altKey,
});

/** 加选键：按住它点选是往选择集里加 / 从里面减，而不是换成点中的那个。 */
const additivePick = (event: { shiftKey: boolean; metaKey: boolean; ctrlKey: boolean }) =>
  event.shiftKey || event.metaKey || event.ctrlKey;

/** 拖出副本的修饰键：Ctrl 或 Cmd。与加选键是同一组——按着它点一下仍是加选 / 减选，拖起来才是拖出副本。 */
const duplicatePick = (event: { ctrlKey: boolean; metaKey: boolean }) =>
  event.ctrlKey || event.metaKey;

/** 拖到视口边缘自动平移：指针进了离边缘这么宽的带（px）就开始平移，贴到边缘时最快。 */
const AUTO_PAN_EDGE = 28;
/** 自动平移的最快速度（px / 秒），按指针扎进边缘带的深度取 0–1 的比例。 */
const AUTO_PAN_MAX_SPEED = 600;

/** 自动平移的循环状态：进行中时记着指针的屏幕位置、手势帧的修饰键与上一帧的时刻。 */
interface AutoPanState {
  clientX: number;
  clientY: number;
  mods: GestureModifiers;
  /** 上一帧的时刻；循环刚起来的第一帧还没有，只记时刻不平移。 */
  last: number | null;
  raf: number;
}

/** 指针捕获：拖出画布后仍能收到移动与抬起。指针已失效时捕获会抛错，不能让它挡住手势开始。 */
function capturePointer(target: HTMLDivElement, pointerId: number) {
  try {
    target.setPointerCapture(pointerId);
  } catch {
    // 捕获不到就只靠画布内的抬起；在画布外松开由「无按键的移动」兜底结束手势
  }
}

/** 指针目标（或其祖先）所属的元素 id。 */
const elementIdAt = (target: EventTarget | null) =>
  target instanceof Element
    ? (target.closest("[data-element-id]")?.getAttribute("data-element-id") ?? null)
    : null;

/** 目标（或其祖先）上某个 data-* 标记的值；没有返回 null。 */
const dataAttr = (target: Element, name: string) =>
  target.closest(`[${name}]`)?.getAttribute(name) ?? null;

export interface CanvasStageProps {
  /** 缩放是编辑器的状态（视口归前端管），画布只读。 */
  zoom: number;
  /** 平移偏移（px，相对页面居中）：滚轮、空格 / 中键拖拽、滚动条经 `onPanChange` 改它。 */
  pan: Pan;
  onPanChange: (pan: Pan) => void;
  /** 围绕视口里的某个点缩放（滚轮 / 触控板捏合）：保持那个点底下的文档内容不动。 */
  onZoomAt: (zoom: number, anchor: ViewportPoint) => void;
  /** 显示开关：标尺、吸附参考线、网格线、吸附。 */
  view: ViewSettings;
  /** 视口（工作区）尺寸变了：整页适配要靠它算缩放。 */
  onViewportChange: (size: { width: number; height: number }) => void;
  /** 正在编辑文字的元素；null 表示没在编辑。双击与回车 / F2 都从这里进。 */
  editingId: string | null;
  onEditingChange: (id: string | null) => void;
  session: EditorSession;
  tool: Tool;
  onToolChange: (tool: Tool) => void;
  /** 从符号库拖了一个符号、在视口里松开：给出拖动载荷与松开处的页面坐标。不走手势协议，是一次性的插入。 */
  onSymbolDrop?: (payload: SymbolDragPayload, point: Point) => void;
  /** 「形状」工具当前画的东西；`line` 是线条工具（两头没有箭头的直线）。 */
  drawTool: DrawTool;
  /** 连接线工具当前的线型：新拉的线按它画。 */
  connectorKind: ConnectorKind;
  /** 新拉的线自动避障（没选中连接线时的默认值）。 */
  avoidObstacles: boolean;
  /** 重复当前工具：画完一个图形 / 一条线 / 一个文本框后不回选择工具。 */
  repeatTool: boolean;
  /** 嵌套选择：点组成员 / 框到组成员只选成员，不扩成整组。 */
  nestedPick: boolean;
  /** 格式刷：已吸取样式的源元素；非空时画布换光标提示「点一下套用」。 */
  formatBrush: string | null;
}

/** 画布：标尺 + 工作区 + 页面（场景 SVG）+ 滚动条 + 取色色带。 */
export function CanvasStage({
  zoom,
  pan,
  onPanChange,
  onZoomAt,
  view,
  onViewportChange,
  editingId,
  onEditingChange,
  session,
  tool,
  onToolChange,
  onSymbolDrop,
  drawTool,
  connectorKind,
  avoidObstacles,
  repeatTool,
  nestedPick,
  formatBrush,
}: CanvasStageProps) {
  const { t } = useTranslation();
  // 「参考线」的开关同时管吸附：关着时拖动不吸附
  const snap = view.guides;
  const [size, setSize] = useState({ width: 0, height: 0 });
  /** 悬浮中的图形：给它显示四向「+」。 */
  const [hovered, setHovered] = useState<string | null>(null);
  /** 悬浮着的图形的胶点（极速连接）：只在它还是悬浮元素时显示。 */
  const [hoverGlue, setHoverGlue] = useState<{ id: string; points: Point[] } | null>(null);
  const viewportRef = useRef<HTMLDivElement>(null);
  const svgRef = useRef<SVGSVGElement>(null);
  /** 网格线图案的 id：同一文档里可能同时挂着不止一个画布（比如测试），要各自唯一。 */
  const gridId = useId();
  const drag = useRef<Drag>({ kind: "idle" });
  /** 按住空格：拖画布 = 平移视口。 */
  const [spaceHeld, setSpaceHeld] = useState(false);
  /** 绘图 / 文本工具的橡皮筋（文档坐标）；没在拖时为 null。 */
  const [rubber, setRubber] = useState<RubberBand | null>(null);
  /** 上一次用绘图 / 文本工具落下东西的时刻（`Date.now()`），给双击识别当冷却。 */
  const placedAt = useRef(0);
  const [panning, setPanning] = useState(false);
  /** 平移拖拽起点：按下时的指针位置与当时的平移偏移。 */
  const panDrag = useRef<{ x: number; y: number; pan: Pan } | null>(null);
  /** 最近一次按下落在元素 / 空白画布上的目标：双击靠它识别元素（见 `onDoubleClick`）。 */
  const pressTarget = useRef<EventTarget | null>(null);
  /** 按在已选中元素上的那一按：松开时没拖动就把多选收窄为它（见 `releaseClick`）。 */
  const pressInSelection = useRef<{ id: string; x: number; y: number } | null>(null);
  /** 最近一次按下的序号：等引擎往返的路上被新的按下 / 窗口失焦打断，旧流程就作废。 */
  const pressSeq = useRef(0);
  /** 最后已知的指针位置（文档坐标 + 修饰键）：拖动被窗口失焦打断时按它收尾。 */
  const lastPointer = useRef<{ x: number; y: number; mods: GestureModifiers }>({
    x: 0,
    y: 0,
    mods: { shift: false, alt: false, snap: true },
  });
  /** 拾取 + 开拖还没完成就到了的松开：开拖一完成立刻按它收尾（见 `onPointerDown`）。 */
  const releasedEarly = useRef<PointerSample | null>(null);
  /** 取走早到的松开（取过即清）。经函数读，免得被同一流程里的赋值收窄成 null。 */
  const takeEarlyRelease = () => {
    const release = releasedEarly.current;
    releasedEarly.current = null;
    return release;
  };
  /** 拖动即时预览：引擎的场景要等一次往返，先给被拖的元素组打 translate，场景回来后再校正。
   *  只做位移，几何仍全在 Rust。只有不受约束的帧敢抢先（见 `paintPreview`）。 */
  const previewIds = useRef<string[]>([]);
  const pointerDoc = useRef<{ x: number; y: number } | null>(null);
  /** 最近一次指针采样能不能打预览（它的修饰键 + 吸附开关）。 */
  const previewable = useRef(false);
  /** 拖到视口边缘的自动平移：循环进行中时非空。 */
  const autoPan = useRef<AutoPanState | null>(null);
  /** 最新的平移偏移：自动平移在动画帧里连续改它，等不及每次都从属性读回来。 */
  const panRef = useRef(pan);
  /** 自动平移每帧调用的闭包：动画帧在渲染之间到来，提交后换成最新一份（缩放、页面与视口尺寸都用当下的值）。 */
  const autoPanTickRef = useRef<(now: number) => void>(() => undefined);
  useLayoutEffect(() => {
    panRef.current = pan;
  });

  /** 指针采样 → 手势帧的修饰状态：事件里的 Shift / Alt，加上吸附开关。 */
  const modsOf = (sample: PointerSample): GestureModifiers => ({
    shift: sample.shift,
    alt: sample.alt,
    snap,
  });

  // 会话里身份稳定的两个函数（预览与收尾的回调靠它们保持引用稳定）
  const { done: gestureDone, appliedGesturePoint } = session;

  const clearPreview = useCallback(() => {
    previewIds.current = [];
    pointerDoc.current = null;
    previewable.current = false;
    for (const node of svgRef.current?.querySelectorAll<SVGGElement>("g[data-element-id]") ?? [])
      node.style.removeProperty("transform");
  }, []);

  /** 重画拖动预览：采样与最近应用的帧都不受约束，才按「指针领先已应用位置多少」给元素组位移，
   *  否则归零、只跟引擎帧——锁轴 / 吸附之后的落点本地推不出来，抢先画只会把元素带到引擎不会给的位置。 */
  const paintPreview = useCallback(() => {
    const applied = appliedGesturePoint();
    const pointer = pointerDoc.current;
    const lead =
      applied?.free && previewable.current && pointer
        ? { x: pointer.x - applied.x, y: pointer.y - applied.y }
        : { x: 0, y: 0 };
    for (const id of previewIds.current) {
      const node = svgRef.current?.querySelector<SVGGElement>(`g[data-element-id="${id}"]`);
      node?.style.setProperty(
        "transform",
        lead.x === 0 && lead.y === 0 ? "none" : `translate(${lead.x}px, ${lead.y}px)`,
      );
    }
  }, [appliedGesturePoint]);

  /** 停掉边缘自动平移（没在跑就什么都不做）。 */
  const stopAutoPan = useCallback(() => {
    const state = autoPan.current;
    if (!state) return;
    autoPan.current = null;
    cancelAnimationFrame(state.raf);
  }, []);

  /** 手势收尾；无论成败都清掉拖动预览。 */
  const finish = useCallback(
    (point: Point, mods: GestureModifiers) =>
      gestureDone(point.x, point.y, zoom, mods).finally(() => {
        if (appliedGesturePoint() === null) clearPreview();
      }),
    [gestureDone, appliedGesturePoint, zoom, clearPreview],
  );
  const scene = session.scene;

  // 场景更新：手势已不在进行中（收尾，或 Esc 在指针流程之外取消）就复位拖动状态、停掉边缘自动平移、
  // 清掉预览，之后的移动 / 抬起不再往引擎送手势帧；仍在进行就按「指针 − 已应用位置」重画预览
  useLayoutEffect(() => {
    if (appliedGesturePoint() === null) {
      if (drag.current.kind === "gesture") drag.current = { kind: "idle" };
      stopAutoPan();
      clearPreview();
      return;
    }
    if (previewIds.current.length === 0) return;
    // 被拖的元素没了（删除 / 撤销）：不再给它打预览
    previewIds.current = previewIds.current.filter((id) =>
      scene?.items.some((item) => item.id === id),
    );
    paintPreview();
  }, [scene, appliedGesturePoint, clearPreview, paintPreview, stopAutoPan]);

  useLayoutEffect(() => {
    const el = viewportRef.current;
    if (!el) return;
    const update = () => {
      const next = { width: el.clientWidth, height: el.clientHeight };
      setSize(next);
      onViewportChange(next);
    };
    update();
    const observer = new ResizeObserver(update);
    observer.observe(el);
    return () => observer.disconnect();
  }, [onViewportChange]);

  // 空格键按住 / 松开：输入控件里的按键不算；窗口失焦时视同松开，免得空格态卡住
  useEffect(() => {
    const typing = (event: KeyboardEvent) =>
      event.target instanceof Element && event.target.closest("input, textarea, [contenteditable]");
    const down = (event: KeyboardEvent) => {
      if (event.key === " " && !typing(event)) setSpaceHeld(true);
    };
    const up = (event: KeyboardEvent) => {
      if (event.key === " ") setSpaceHeld(false);
    };
    const reset = () => setSpaceHeld(false);
    window.addEventListener("keydown", down);
    window.addEventListener("keyup", up);
    window.addEventListener("blur", reset);
    return () => {
      window.removeEventListener("keydown", down);
      window.removeEventListener("keyup", up);
      window.removeEventListener("blur", reset);
    };
  }, []);

  // 滚轮 / 触控板：普通滚动平移画布；带 Ctrl / Cmd（触控板捏合）时围绕指针位置缩放。
  // React 的 onWheel 是被动监听、拦不住浏览器自己的缩放，所以挂原生的监听。
  useEffect(() => {
    const el = viewportRef.current;
    if (!el) return;
    const onWheel = (event: WheelEvent) => {
      const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? 400 : 1;
      if (event.ctrlKey || event.metaKey) {
        event.preventDefault();
        const rect = el.getBoundingClientRect();
        onZoomAt(zoom * Math.exp(-event.deltaY * unit * 0.002), {
          x: event.clientX - rect.left,
          y: event.clientY - rect.top,
        });
        return;
      }
      onPanChange({ x: pan.x - event.deltaX * unit, y: pan.y - event.deltaY * unit });
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
  }, [zoom, pan, onZoomAt, onPanChange]);

  // 拖动途中窗口失焦 / 页面被切到后台（Cmd+Tab、切桌面）：抬起事件再也等不到。按最后已知的
  // 指针位置把手势收掉，免得它悬在引擎里、拖动预览的位移留在元素上；还没拖起来的按下作废。
  useEffect(() => {
    const interrupt = () => {
      const current = drag.current;
      drag.current = { kind: "idle" };
      pressSeq.current += 1;
      releasedEarly.current = null;
      pressInSelection.current = null;
      setRubber(null);
      stopAutoPan();
      if (current.kind !== "gesture") return;
      const last = lastPointer.current;
      void finish({ x: last.x, y: last.y }, last.mods);
    };
    const hidden = () => {
      if (document.hidden) interrupt();
    };
    window.addEventListener("blur", interrupt);
    document.addEventListener("visibilitychange", hidden);
    return () => {
      window.removeEventListener("blur", interrupt);
      document.removeEventListener("visibilitychange", hidden);
      stopAutoPan();
    };
  }, [finish, stopAutoPan]);

  /** 画到一半作废：橡皮筋收掉，松手时不再落图形 / 文本框。 */
  const cancelDrawing = useCallback(() => {
    drag.current = { kind: "idle" };
    setRubber(null);
  }, []);
  // 画到一半工具被切走（拖动中按 Esc 退出工具、功能区换了别的工具）：这一下作废。
  // 还在绘图 / 文本工具上就不算切走（刚挂载、重复模式下重选同一个工具）
  useEffect(() => {
    if (tool === "draw" || tool === "text") return;
    if (drag.current.kind === "drawing") cancelDrawing();
  }, [tool, cancelDrawing]);

  // 缩放变化后重取场景：选中框手柄的位置按屏幕像素恒定，跟缩放相关。
  const loadScene = session.loadScene;
  const zoomed = useRef(zoom);
  useEffect(() => {
    const first = zoomed.current === zoom;
    zoomed.current = zoom;
    if (first || !scene) return;
    loadScene(zoom);
  }, [zoom, scene, loadScene]);

  // 页面尺寸以场景为准（页面可以改大小）；场景还没到时用默认的 A4 横向垫底
  const page: PageSize = scene?.page ?? PAGE;
  // 页面左上角：居中位置减去平移偏移（限制在能滚到的范围内）；标尺、文字编辑层、滚动条都按它算
  const home = pageOrigin(size.width, size.height, zoom, page);
  const { origin, reach } = pagePlacement(size.width, size.height, zoom, page, pan);
  /** 滚动条的位置（0–1）→ 平移偏移：偏移 = 可滚范围的一半 − 位置 × 可滚范围。 */
  const panFor = (axis: "x" | "y", fraction: number) => ({
    ...pan,
    [axis]: reach[axis] - fraction * 2 * reach[axis],
  });

  /** 指针事件 → 文档坐标（页面左上角为原点；页面外的灰色工作区给出负坐标或超页坐标）。 */
  const toDoc = (event: { clientX: number; clientY: number }) => {
    const rect = svgRef.current?.getBoundingClientRect();
    if (!rect) return { x: 0, y: 0 };
    return { x: (event.clientX - rect.left) / zoom, y: (event.clientY - rect.top) / zoom };
  };

  const hoveredItem = scene?.items.find((item) => item.id === hovered);
  const editedItem = scene?.items.find((item) => item.id === editingId);
  // 被编辑的元素没了（删除 / 撤销）：编辑态自然结束
  const editing = editedItem ? editingId : null;
  const selectedIds = new Set(scene?.selection?.ids ?? []);
  /** 已选中且无填充的图形：内部垫透明命中区，从图形里面也能拖动（没填充时内部点不中）。 */
  const hollowSelected = (item: RenderItem) =>
    item.kind === "shape" && item.fill === null && selectedIds.has(item.id);
  const focusId = scene?.selection?.ids.length === 1 ? scene.selection.ids[0] : null;
  const selectedConnector =
    focusId !== null
      ? scene?.items.find((item) => item.id === focusId && item.kind === "connector")
      : undefined;

  /** 工具态「连接线」的起点：压在图形 / 文本上就钉到它的自动端口，否则是自由点。 */
  const freeStart = (target: EventTarget | null, point: Point): Endpoint => {
    const id = elementIdAt(target);
    const kind = id ? scene?.items.find((item) => item.id === id)?.kind : undefined;
    return id && (kind === "shape" || kind === "text")
      ? { kind: "port", element_id: id, port: { kind: "auto" } }
      : { kind: "free", point };
  };
  /** 拉连接线的手势：带上工具当前的线型与避障默认值。都是默认值（直角、避障）就不带字段，
   *  请求与没有这两个选项时一模一样。 */
  const connectGesture = (start: Endpoint): GestureKind => ({
    kind: "connect",
    start,
    ...(connectorKind !== "orthogonal" ? { connector: connectorKind } : {}),
    ...(!avoidObstacles ? { avoid: false } : {}),
  });
  /** 线条工具的手势：两头没有箭头的直线，不钉到图形上。 */
  const lineGesture = (point: Point): GestureKind => ({
    kind: "connect",
    start: { kind: "free", point },
    connector: "straight",
    plain: true,
    ...(!avoidObstacles ? { avoid: false } : {}),
  });
  /** 拾取。嵌套选择时点组成员只选该成员：会话的拾取没有这个开关，直接发带 `nested` 的命令再重取场景
   *  （场景要经会话才会换掉画布手里的那份）。引擎不收时退回会话的拾取，出错由会话报出来。 */
  const pick = (x: number, y: number, additive: boolean): Promise<SceneDto | null> => {
    if (!nestedPick) return session.pick(x, y, zoom, additive);
    return pickAt({ x, y, zoom, additive, nested: true })
      .catch(() => session.pick(x, y, zoom, additive))
      .then(() => session.loadScene(zoom));
  };
  /** 用绘图工具落一个图形：`exact` 让引擎就按给定矩形落、不找空位。会话的插入没有这两个开关，
   *  同样是直接发命令再重取场景。 */
  const drawShape = async (
    x: number,
    y: number,
    width: number,
    height: number,
    square: boolean,
  ) => {
    try {
      await insertShape({
        shape: drawTool === "ellipse" ? "ellipse" : "rectangle",
        x,
        y,
        width,
        height,
        zoom,
        within: null,
        stencil: null,
        exact: true,
        square,
      });
    } catch {
      // 引擎没收下就什么都不落
    }
    await session.loadScene(zoom);
  };
  /** 绘图 / 文本工具松手：拖出过橡皮筋就按拖出来的落下去；只是点了一下，按默认尺寸落在点击处。 */
  const releaseDrawing = async (drawing: DrawingDrag, event: ReactPointerEvent<HTMLDivElement>) => {
    setRubber(null);
    const point = toDoc(event);
    const dx = point.x - drawing.press.x;
    const dy = point.y - drawing.press.y;
    const dragged =
      Math.hypot(event.clientX - drawing.clientX, event.clientY - drawing.clientY) >=
      DRAG_THRESHOLD;
    if (!repeatTool) onToolChange("select");
    placedAt.current = Date.now();
    if (drawing.tool === "text") {
      const box = dragged
        ? {
            x: Math.min(drawing.press.x, point.x),
            y: Math.min(drawing.press.y, point.y),
            width: Math.max(1, Math.abs(dx)),
            height: Math.max(1, Math.abs(dy)),
          }
        : {
            x: drawing.press.x - TEXT_BOX.width / 2,
            y: drawing.press.y - TEXT_BOX.height / 2,
            ...TEXT_BOX,
          };
      const next = await session.insertTextBox(box.x, box.y, box.width, box.height, zoom);
      onEditingChange(next?.selection?.ids[0] ?? null);
      return;
    }
    if (!dragged) {
      // 单击：按参考软件的默认尺寸落在点击处（中心对准点击的位置）
      const { width, height } = DRAW_DEFAULTS[drawTool === "ellipse" ? "ellipse" : "rectangle"];
      await drawShape(
        drawing.press.x - width / 2,
        drawing.press.y - height / 2,
        width,
        height,
        false,
      );
      return;
    }
    // 拖出来的矩形：按下点 + 到当前指针的有向距离交给引擎；等比（Shift）的归一也在引擎里做
    await drawShape(drawing.press.x, drawing.press.y, dx, dy, event.shiftKey);
  };

  // 指针事件挂在视口容器上而不是页面 SVG 上：页面外的灰色工作区同样能清空选择、拉出框选
  /** 待拖的按下真的拖起来了：开手势。开手势也要等引擎往返，点得快时松开会先到——
   *  那就一开完立刻按松开点收掉，不让手势悬在引擎里（悬着的手势会被之后迟到的收尾拿旧快照
   *  盖掉其间的修改）。 */
  const startGesture = async (pending: PendingDrag, current: PointerSample) => {
    drag.current = { kind: "starting" };
    // 拖出副本：按下时按着 Ctrl / Cmd 在元素上。拖的是引擎新复制的元素，原元素不动——
    // 开拖的场景回来前谁也不打位移，回来后预览跟着被选中的副本走
    const copy = pending.copy && pending.gesture.kind === "move";
    // 先登记要预览的元素：`begin` 一调用「已应用点」就有了，跨过阈值的那一下立刻画得出位移
    if (pending.gesture.kind === "move" && !copy) previewIds.current = pending.selection;
    const begun = await session.begin(
      pending.gesture,
      pending.press.x,
      pending.press.y,
      zoom,
      copy,
    );
    if (copy) previewIds.current = begun?.selection?.ids ?? [];
    const released = takeEarlyRelease();
    drag.current = { kind: released ? "idle" : "gesture" };
    const sample = released ?? current;
    const mods = modsOf(sample);
    const point = toDoc(sample);
    pointerDoc.current = point;
    previewable.current = unconstrained(mods);
    if (released) {
      await finish(point, mods);
      return;
    }
    paintPreview();
    session.move(point.x, point.y, zoom, mods);
  };

  /** 自动平移的一帧：按指针扎进边缘带的深度平移视口（越靠边越快），再按指针在页面上的新坐标
   *  补一帧手势——页面在指针底下挪走了，指针不动元素也跟着走。 */
  const autoPanTick = (now: number) => {
    const state = autoPan.current;
    const rect = viewportRef.current?.getBoundingClientRect();
    // 手势已经不在了（松手 / 取消 / 失焦之后场景才回来）：循环到此为止
    if (!state || !rect || appliedGesturePoint() === null) return stopAutoPan();
    // 上一帧到现在的时间；循环刚起来的第一帧只记时刻。卡顿之后的长间隔截断，免得一帧跳太远
    const elapsed = state.last === null ? 0 : Math.min(64, Math.max(0, now - state.last)) / 1000;
    state.last = now;
    const speed = AUTO_PAN_MAX_SPEED * elapsed;
    /** 这条轴上滚动的像素：`low` 侧的边缘带往回滚（负），`high` 侧的往前滚（正）。 */
    const drive = (client: number, low: number, high: number) => {
      const depth = (into: number) => Math.min(1, Math.max(0, into / AUTO_PAN_EDGE));
      return (
        depth(client - (high - AUTO_PAN_EDGE)) * speed - depth(low + AUTO_PAN_EDGE - client) * speed
      );
    };
    const dx = drive(state.clientX, rect.left, rect.right);
    const dy = drive(state.clientY, rect.top, rect.bottom);
    if (dx === 0 && dy === 0) return;
    const place = (offset: Pan) => pagePlacement(size.width, size.height, zoom, page, offset);
    const before = place(panRef.current);
    const after = place({ x: panRef.current.x + dx, y: panRef.current.y + dy });
    // 滚到头了（页面外的工作区已经全让出来）：停
    if (after.origin.x === before.origin.x && after.origin.y === before.origin.y)
      return stopAutoPan();
    const next = { x: after.home.x - after.origin.x, y: after.home.y - after.origin.y };
    panRef.current = next;
    onPanChange(next);
    const point = {
      x: (state.clientX - rect.left - after.origin.x) / zoom,
      y: (state.clientY - rect.top - after.origin.y) / zoom,
    };
    lastPointer.current = { x: point.x, y: point.y, mods: state.mods };
    pointerDoc.current = point;
    paintPreview();
    session.move(point.x, point.y, zoom, state.mods);
  };
  useLayoutEffect(() => {
    autoPanTickRef.current = autoPanTick;
  });

  /** 自动平移的循环：每帧走一步，直到状态被 `stopAutoPan` 清掉。
   *  回调认得出自己属于哪一轮：停掉之后又开了新一轮，旧轮回调即使迟到也不再走（免得两个循环叠加着滚）。 */
  const runAutoPan = useCallback(() => {
    const state = autoPan.current;
    if (!state) return;
    const frame = (now: number) => {
      if (autoPan.current !== state) return;
      autoPanTickRef.current(now);
      if (autoPan.current === state) state.raf = requestAnimationFrame(frame);
    };
    state.raf = requestAnimationFrame(frame);
  }, []);

  /** 手势进行中：指针进到视口边缘带就开始自动平移（指针停着也持续滚），离开边缘带就停。 */
  const trackAutoPan = (sample: PointerSample) => {
    const rect = viewportRef.current?.getBoundingClientRect();
    const inside =
      !!rect &&
      (sample.clientX < rect.left + AUTO_PAN_EDGE ||
        sample.clientX > rect.right - AUTO_PAN_EDGE ||
        sample.clientY < rect.top + AUTO_PAN_EDGE ||
        sample.clientY > rect.bottom - AUTO_PAN_EDGE);
    if (!inside) return stopAutoPan();
    if (autoPan.current) {
      autoPan.current.clientX = sample.clientX;
      autoPan.current.clientY = sample.clientY;
      autoPan.current.mods = modsOf(sample);
    } else {
      autoPan.current = {
        clientX: sample.clientX,
        clientY: sample.clientY,
        mods: modsOf(sample),
        last: null,
        raf: 0,
      };
      runAutoPan();
    }
  };

  const onPointerDown = async (event: ReactPointerEvent<HTMLDivElement>) => {
    // 平移视口：按住空格拖、或按鼠标中键拖（优先于一切画布手势）
    if (event.button === 1 || (event.button === 0 && spaceHeld)) {
      event.preventDefault();
      capturePointer(event.currentTarget, event.pointerId);
      panDrag.current = { x: event.clientX, y: event.clientY, pan };
      drag.current = { kind: "pan" };
      stopAutoPan();
      setPanning(true);
      return;
    }
    if (!scene) return;
    const target = event.target as Element;
    const point = toDoc(event);
    if (event.button === 2) {
      // 右键：选中指针下的元素（已在选择集里就不动——多选的右键菜单作用于整个选择集）
      const id = elementIdAt(target);
      if (id && !(scene.selection?.ids ?? []).includes(id)) {
        void pick(point.x, point.y, false);
      }
      return;
    }
    if (event.button !== 0) return;
    // 新的按下接管指针流程：上一次手势若还留着边缘自动平移，一并停掉
    stopAutoPan();
    const additive = additivePick(event);
    const sample = sampleOf(event);
    setHovered(null);
    // 最近一次按下的目标：双击靠它识别元素与手柄（见 `onDoubleClick`）
    pressTarget.current = target;
    pressInSelection.current = null;
    lastPointer.current = { x: point.x, y: point.y, mods: modsOf(sample) };
    const seq = ++pressSeq.current;
    const pending = (gesture: GestureKind, selection: string[] = [], copy = false) => {
      drag.current = { kind: "pending", gesture, copy, press: point, selection, ...sample };
    };
    /** 等引擎往返回来：被新的按下 / 窗口失焦打断，或者这期间已经松开——这次按下只是点了一下。 */
    const waitOver = () => {
      if (pressSeq.current !== seq) return true;
      if (takeEarlyRelease()) {
        drag.current = { kind: "idle" };
        return true;
      }
      return false;
    };

    // 悬浮「+」：快速添加相连图形（不是手势）
    const quickAdd = target.closest("[data-quick-add]");
    if (quickAdd) {
      const source = quickAdd.getAttribute("data-for");
      if (source) {
        void session.quickAdd(
          source,
          Number(quickAdd.getAttribute("data-quick-add")),
          "rounded_rectangle",
          zoom,
        );
      }
      return;
    }

    capturePointer(event.currentTarget, event.pointerId);

    // 连接线端点手柄：改接 / 拉成自由端
    const endpoint = dataAttr(target, "data-endpoint");
    if (endpoint !== null && selectedConnector) {
      pending({
        kind: "endpoint",
        connector: selectedConnector.id,
        start_side: endpoint === "0",
      });
      return;
    }
    // 拐点手柄：拖动改线形
    const waypoint = dataAttr(target, "data-waypoint");
    if (waypoint !== null && selectedConnector) {
      pending({ kind: "bend", connector: selectedConnector.id, index: Number(waypoint) });
      return;
    }

    // 工具态：绘图 / 文本工具按下后拖出橡皮筋预览，松手落下去（不等引擎往返）；
    // 连接线与线条工具拖一条线。开着「重复当前工具」时画完不回选择工具
    if (tool === "draw" && drawTool !== "line") {
      drag.current = { kind: "drawing", tool: "draw", press: point, ...sample };
      return;
    }
    if (tool === "draw" || tool === "connector") {
      pending(tool === "draw" ? lineGesture(point) : connectGesture(freeStart(target, point)));
      return;
    }
    if (tool === "text") {
      // 正在输入时点画布只是结束这次输入（失焦提交）：重复模式下也不在同一下里接着放新框
      if (editing) return;
      drag.current = { kind: "drawing", tool: "text", press: point, ...sample };
      return;
    }

    // 选中元素的胶点：从这里拉连接线
    const glue = dataAttr(target, "data-glue");
    // 极速连接：悬浮着的图形的胶点也能直接拉线（不必先选中它）
    const glueSource = dataAttr(target, "data-for") ?? focusId;
    if (glue !== null && glueSource) {
      pending(
        connectGesture({
          kind: "port",
          element_id: glueSource,
          port: { kind: "index", index: Number(glue) },
        }),
      );
      return;
    }

    // 手柄优先：拖起来就开始缩放 / 旋转手势
    const handleAttr = dataAttr(target, "data-handle");
    if (handleAttr) {
      const kind: GestureKind =
        handleAttr === "rotate"
          ? { kind: "rotate" }
          : { kind: "resize", handle: handleAttr as Handle };
      pending(kind);
      return;
    }
    const elementId = elementIdAt(target);
    if (elementId) {
      const selected = scene.selection?.ids.includes(elementId) ?? false;
      if (selected) {
        pressInSelection.current = { id: elementId, x: sample.clientX, y: sample.clientY };
        // 已选中的连接线：按在线身上，拖起来就在这里加一个拐点
        const kind: GestureKind =
          elementId === selectedConnector?.id
            ? { kind: "bend", connector: elementId, index: null }
            : { kind: "move" };
        // 按住 Ctrl / Cmd 在元素上拖 = 拖出副本（只对移动手势有意义）
        pending(
          kind,
          kind.kind === "move" ? (scene.selection?.ids ?? []) : [],
          duplicatePick(event),
        );
      } else {
        // 先拾取（选中它）；拖起来再开拖
        drag.current = { kind: "starting" };
        const picked = await pick(point.x, point.y, additive);
        if (waitOver()) return;
        drag.current = {
          kind: "pending",
          gesture: { kind: "move" },
          copy: duplicatePick(event),
          press: point,
          selection: picked?.selection?.ids ?? [],
          ...sample,
        };
      }
      return;
    }
    // 空白处：清空选择（按着加选键不清），拖起来再框选；引擎按容差命中了东西（细线等）就按移动处理
    drag.current = { kind: "starting" };
    const picked = await pick(point.x, point.y, additive);
    if (waitOver()) return;
    const marqueeing = !picked?.selection;
    drag.current = {
      kind: "pending",
      // 嵌套选择：框到组成员只选成员（引擎扩组前先看这个开关）
      gesture: marqueeing
        ? nestedPick
          ? { kind: "marquee", nested: true }
          : { kind: "marquee" }
        : { kind: "move" },
      copy: false,
      press: point,
      selection: picked?.selection?.ids ?? [],
      ...sample,
    };
  };

  const onPointerUp = (event: ReactPointerEvent<HTMLDivElement>) => {
    // 手势要收了（下面各条路径都是）：边缘自动平移立刻停
    stopAutoPan();
    if (drag.current.kind === "pan") {
      drag.current = { kind: "idle" };
      panDrag.current = null;
      setPanning(false);
      return;
    }
    if (drag.current.kind === "starting") {
      releasedEarly.current = sampleOf(event);
      return;
    }
    const current = drag.current;
    drag.current = { kind: "idle" };
    if (current.kind === "drawing") {
      void releaseDrawing(current, event);
      return;
    }
    if (current.kind === "pending") {
      releaseClick(current, event);
      return;
    }
    if (current.kind !== "gesture") return;
    pressInSelection.current = null;
    const point = toDoc(event);
    const mods = modsOf(sampleOf(event));
    lastPointer.current = { x: point.x, y: point.y, mods };
    void finish(point, mods).then(() => {
      if (tool !== "select" && !repeatTool) onToolChange("select");
    });
  };

  /** 待拖的按下原地松开：只是一次点击，没拖动。按住加选键点已选中的元素 = 把它（所在的组）
   *  移出选择集；多选里点其中一个 = 选择收窄为它。空白处和未选中的元素在按下时已经选好了。 */
  const releaseClick = (pending: PendingDrag, event: ReactPointerEvent<HTMLDivElement>) => {
    const press = pressInSelection.current;
    pressInSelection.current = null;
    if (tool !== "select" && !repeatTool) onToolChange("select");
    if (pending.gesture.kind !== "move" && pending.gesture.kind !== "marquee") return;
    if (press === null) return;
    const point = toDoc(event);
    if (additivePick(event)) {
      void pick(point.x, point.y, true);
      return;
    }
    const clicked =
      Math.hypot(event.clientX - press.x, event.clientY - press.y) < DRAG_THRESHOLD &&
      (scene?.selection?.ids.length ?? 0) > 1
        ? press
        : null;
    if (clicked) void session.select([clicked.id], zoom);
  };

  /** 悬浮态的收起：指针离开悬浮图形外围的「+」活动带才收起。「+」画在元素组之外，
   *  只看 pointerover 的话，指针往「+」移动的路上（间隙、「+」本身）悬浮态就没了。 */
  const trackHover = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (editing || hovered === null) return;
    const item = scene?.items.find((candidate) => candidate.id === hovered);
    if (!item) return;
    const box = presentedBox(item);
    const point = toDoc(event);
    const margin = HOVER_MARGIN / zoom;
    const inside =
      point.x >= box.x - margin &&
      point.x <= box.x + box.width + margin &&
      point.y >= box.y - margin &&
      point.y <= box.y + box.height + margin;
    if (!inside) setHovered(null);
  };

  const onPointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    // 平移拖拽：指针往右下走多少，页面就跟着挪多少（只做位移，不经引擎）
    if (drag.current.kind === "pan") {
      if (event.buttons === 0) {
        onPointerUp(event);
        return;
      }
      const start = panDrag.current;
      if (start) {
        onPanChange({
          x: start.pan.x - (event.clientX - start.x),
          y: start.pan.y - (event.clientY - start.y),
        });
      }
      return;
    }
    if (drag.current.kind === "drawing") {
      const drawing = drag.current;
      // 抬起没送到这里（捕获失败后在画布外松开）：无按键的移动视同抬起
      if (event.buttons === 0) {
        onPointerUp(event);
        return;
      }
      // 没挪出拖动阈值：还是「按着没拖」，不出橡皮筋（手抖、双击的第一下都不算）
      if (
        Math.hypot(event.clientX - drawing.clientX, event.clientY - drawing.clientY) <
        DRAG_THRESHOLD
      )
        return;
      const point = toDoc(event);
      lastPointer.current = { x: point.x, y: point.y, mods: modsOf(sampleOf(event)) };
      setRubber({
        x: Math.min(drawing.press.x, point.x),
        y: Math.min(drawing.press.y, point.y),
        width: Math.abs(point.x - drawing.press.x),
        height: Math.abs(point.y - drawing.press.y),
        kind: drawing.tool === "text" ? "text" : drawTool === "ellipse" ? "ellipse" : "rectangle",
      });
      return;
    }
    if (drag.current.kind === "pending") {
      const pending = drag.current;
      // 抬起没送到这里（捕获失败后在画布外松开）：无按键的移动视同抬起
      if (event.buttons === 0) {
        onPointerUp(event);
        return;
      }
      // 没挪出拖动阈值：还是「按着没拖」，不开手势（双击、手抖都不会挪动元素）
      if (
        Math.hypot(event.clientX - pending.clientX, event.clientY - pending.clientY) <
        DRAG_THRESHOLD
      )
        return;
      const point = toDoc(event);
      const sample = sampleOf(event);
      const mods = modsOf(sample);
      lastPointer.current = { x: point.x, y: point.y, mods };
      pointerDoc.current = point;
      previewable.current = unconstrained(mods);
      void startGesture(pending, sample);
      // 开拖的场景还没回来：这一帧不受约束的话，先按「指针领先按下点多少」给元素组打位移
      paintPreview();
      return;
    }
    if (drag.current.kind !== "gesture") {
      trackHover(event);
      return;
    }
    // 抬起没送到这里（捕获失败后在画布外松开）：无按键的移动视同抬起，手势不悬空
    if (event.buttons === 0) {
      onPointerUp(event);
      return;
    }
    const point = toDoc(event);
    const sample = sampleOf(event);
    const mods = modsOf(sample);
    lastPointer.current = { x: point.x, y: point.y, mods };
    pointerDoc.current = point;
    previewable.current = unconstrained(mods);
    paintPreview();
    session.move(point.x, point.y, zoom, mods);
    // 指针扎进视口边缘带：自动平移接管，之后的手势帧由它按新的页面坐标补发
    trackAutoPan(sample);
  };

  /** 悬浮在图形上：显示四向「+」。手势与文字编辑期间不显示。 */
  /** 悬浮到图形上：显示四向「+」。只负责进入；收起见 `trackHover` 与离开画布。 */
  const onPointerOver = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (drag.current.kind !== "idle" || editing) return;
    const id = elementIdAt(event.target);
    if (!id || id === hovered) return;
    setHovered(id);
    // 顺手取它的胶点：开着「极速连接」时悬浮就能拉线
    void session.glueOf(id).then((points) => setHoverGlue({ id, points }));
  };

  /** 双击：图形 / 文本 / 连接线 → 编辑文字；空白处 → 放一个文本框并直接输入。
   *  按下时视口捕获了指针，随后的 click / dblclick 目标是视口容器本身而不是图形，
   *  所以不信任 `event.target`，按最近一次按下的目标识别；编辑中或工具态下的双击不处理。 */
  const onDoubleClick = async (event: ReactPointerEvent<HTMLDivElement>) => {
    if (!scene || editing || tool !== "select") return;
    // 刚用绘图 / 文本工具画过：紧跟着的双击是那一下点快了，不再放文本框 / 进文字编辑
    if (Date.now() - placedAt.current < AFTER_PLACE_DBLCLICK_MS) return;
    const target = pressTarget.current;
    // 按在手柄 / 胶点 / 「+」 / 端点 / 拐点上：那是在操作选区与连线（连点两下多半是手快），
    // 不是双击编辑文字，更不能当成点了空白去放文本框
    if (
      target instanceof Element &&
      target.closest(
        "[data-handle], [data-glue], [data-quick-add], [data-endpoint], [data-waypoint]",
      )
    )
      return;
    const id = elementIdAt(target);
    if (id) {
      onEditingChange(id);
      return;
    }
    const point = toDoc(event);
    const next = await session.insertTextBox(
      point.x - TEXT_BOX.width / 2,
      point.y - TEXT_BOX.height / 2,
      TEXT_BOX.width,
      TEXT_BOX.height,
      zoom,
    );
    onEditingChange(next?.selection?.ids[0] ?? null);
  };

  // 工具态与格式刷：光标提示当前是「画线 / 画图形」还是「放文本」，或「点一下套用样式」
  const canvasCursor = panning
    ? "cursor-grabbing"
    : spaceHeld
      ? "cursor-grab"
      : formatBrush !== null
        ? "cursor-copy"
        : tool === "connector" || tool === "draw"
          ? "cursor-crosshair"
          : tool === "text"
            ? "cursor-text"
            : "";

  return (
    <div className="flex min-w-0 flex-1 flex-col border-l border-border bg-background">
      <div className="flex min-h-0 flex-1">
        {view.ruler && (
          <div
            data-canvas="ruler-v"
            className="flex w-ruler shrink-0 flex-col border-r border-border"
          >
            <div className="h-ruler shrink-0 border-b border-border" />
            <VRuler height={size.height} origin={origin.y} zoom={zoom} />
          </div>
        )}
        <div className="flex min-w-0 flex-1 flex-col">
          {view.ruler && (
            <div data-canvas="ruler-h" className="shrink-0 overflow-hidden border-b border-border">
              <HRuler width={size.width} origin={origin.x} zoom={zoom} />
            </div>
          )}
          <div className="flex min-h-0 flex-1">
            <div
              ref={viewportRef}
              data-canvas-viewport
              className={`relative min-w-0 flex-1 touch-none overflow-hidden bg-canvas-workspace ${canvasCursor}`}
              onPointerDown={onPointerDown}
              onPointerMove={onPointerMove}
              onPointerUp={onPointerUp}
              onPointerCancel={onPointerUp}
              onPointerOver={onPointerOver}
              onPointerLeave={() => setHovered(null)}
              onDoubleClick={onDoubleClick}
              // 右键归画布（选中指针下的元素），不弹网页的默认菜单
              onContextMenu={(event) => event.preventDefault()}
              // 从符号库拖符号过来：拖经时拦下默认行为（否则浏览器不触发 drop），松开时按页面坐标交给编辑器
              onDragOver={(event) => {
                if (!isSymbolDrag(event)) return;
                event.preventDefault();
                event.dataTransfer.dropEffect = "copy";
              }}
              onDrop={(event) => {
                const payload = readSymbolDrop(event);
                if (!payload) return;
                event.preventDefault();
                const point = toDoc(event);
                onSymbolDrop?.(payload, { x: point.x, y: point.y });
              }}
            >
              <svg
                ref={svgRef}
                width={page.width * zoom}
                height={page.height * zoom}
                viewBox={`0 0 ${page.width} ${page.height}`}
                className="absolute bg-canvas-paper shadow-md"
                style={{
                  left: origin.x,
                  top: origin.y,
                  // 页面背景色是文档数据；没设（null）就是纸面白
                  backgroundColor: scene?.page.background ?? undefined,
                }}
                data-canvas="page"
              >
                <defs>
                  {scene?.items.map((item) => (
                    <ShadowFilter key={item.id} item={item} />
                  ))}
                  {scene?.items.map((item) => (
                    <GradientDef key={`gradient-${item.id}`} item={item} />
                  ))}
                  {view.grid && (
                    <pattern
                      id={gridId}
                      width={RULER.minor}
                      height={RULER.minor}
                      patternUnits="userSpaceOnUse"
                    >
                      <path
                        d={`M${RULER.minor} 0L0 0 0 ${RULER.minor}`}
                        fill="none"
                        className="stroke-canvas-grid"
                        strokeWidth={1 / zoom}
                      />
                    </pattern>
                  )}
                </defs>
                {view.grid && (
                  <rect
                    data-canvas="grid"
                    width={page.width}
                    height={page.height}
                    fill={`url(#${gridId})`}
                  />
                )}
                {/* 背景视图：淡化页面内容，只看页面背景 */}
                <g data-canvas="content" className={view.background ? "opacity-20" : undefined}>
                  {scene?.items.map((item) => (
                    <ItemNode
                      key={item.id}
                      item={item}
                      zoom={zoom}
                      hideText={item.id === editing}
                      hitInterior={hollowSelected(item)}
                    />
                  ))}
                </g>
                {view.actionButton && scene && hoveredItem?.kind === "shape" && !editing && (
                  <QuickAdd item={hoveredItem} zoom={zoom} />
                )}
                {scene && (
                  <PageGuides
                    scene={scene}
                    page={page}
                    zoom={zoom}
                    margins={view.margins}
                    pageBreak={view.pageBreak}
                  />
                )}
                {scene && <SelectionOverlay scene={scene} zoom={zoom} />}
                {scene && (
                  <GlueMarkers
                    points={scene.glue_points}
                    zoom={zoom}
                    owner={focusId ?? undefined}
                  />
                )}
                {view.quickLink &&
                  hoverGlue?.id === hovered &&
                  hovered !== focusId &&
                  hoverGlue.points.length > 0 && (
                    <GlueMarkers
                      points={hoverGlue.points}
                      zoom={zoom}
                      owner={hovered ?? undefined}
                    />
                  )}
                {scene && selectedConnector && (
                  <ConnectorHandles
                    item={selectedConnector}
                    waypoints={scene.waypoints}
                    zoom={zoom}
                  />
                )}
                {scene && <Overlays scene={scene} zoom={zoom} guides={view.guides} />}
                {rubber && <DrawPreview band={rubber} zoom={zoom} />}
              </svg>
              {editedItem && (
                <TextEditor
                  key={editedItem.id}
                  item={editedItem}
                  zoom={zoom}
                  left={origin.x + editedItem.x * zoom}
                  top={origin.y + editedItem.y * zoom}
                  onCommit={(content) => {
                    void session.commitText(editedItem.id, content, zoom);
                    onEditingChange(null);
                  }}
                />
              )}
            </div>
            <Scrollbar
              vertical
              track={size.height}
              visible={size.height}
              range={2 * reach.y}
              fraction={(reach.y - (home.y - origin.y)) / (2 * reach.y)}
              label={t("editor.scrollVertical")}
              onChange={(fraction) => onPanChange(panFor("y", fraction))}
            />
          </div>
        </div>
      </div>
      <div className="shrink-0 border-t border-border bg-background">
        <Scrollbar
          track={size.width}
          visible={size.width}
          range={2 * reach.x}
          fraction={(reach.x - (home.x - origin.x)) / (2 * reach.x)}
          label={t("editor.scrollHorizontal")}
          onChange={(fraction) => onPanChange(panFor("x", fraction))}
        />
      </div>
      <ColorStrip />
    </div>
  );
}
