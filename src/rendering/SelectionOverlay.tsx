import type { RenderItem } from "@/lib/types/bindings/RenderItem";
import type { CustomPortDot } from "@/lib/types/bindings/CustomPortDot";
import type { Handle } from "@/lib/types/bindings/Handle";
import type { Point } from "@/lib/types/bindings/Point";
import type { SelectionBox } from "@/lib/types/bindings/SelectionBox";
import { useTranslation } from "react-i18next";
import { ItemDefs, ItemNode, itemTransform } from "./SvgScene";
const QUICK_ADD_GAP = 40;
const QUICK_ADD_RADIUS = 8;
/** 低倍率下把方向按钮收进图形之间的空隙。选中时按原尺寸避开旋转与缩放手柄。 */
export function quickAddMetrics(scale: number) {
  const gap = Math.max(12.5, Math.min(QUICK_ADD_GAP, QUICK_ADD_GAP * scale));
  const radius = Math.max(6, Math.min(QUICK_ADD_RADIUS, QUICK_ADD_RADIUS * scale));
  return { gap, radius, margin: gap + radius + 4, tight: gap - radius < 10 };
}

/** 空心胶点的半径（屏幕 px）。 */
const GLUE_MARK = 3.5;
/** 连接线端点手柄 / 拐点手柄的半径（屏幕 px）。 */
const ENDPOINT_RADIUS = 5;
const WAYPOINT_RADIUS = 4;
/** 自由曲线采样点手柄的半径（屏幕 px）：采样点排得密，画小一号。 */
const SAMPLE_RADIUS = 2.5;
/** 连接点标记的半径（屏幕 px）。 */
const PORT_MARK_RADIUS = 4;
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

export function canFrame(item: RenderItem | undefined): item is RenderItem {
  return (
    item?.kind === "shape" && !item.locked && !item.protection?.text && !item.protection?.select
  );
}
export function TextFrameOverlay({ item, zoom }: { item: RenderItem; zoom: number }) {
  const b = item.text_box;
  return (
    <g
      data-text-frame={item.id}
      transform={itemTransform(item, false)}
      className="stroke-primary"
      strokeWidth={1 / zoom}
    >
      <rect
        x={b.min_x}
        y={b.min_y}
        width={b.max_x - b.min_x}
        height={b.max_y - b.min_y}
        fill="transparent"
        strokeDasharray={`${4 / zoom} ${2 / zoom}`}
        className="cursor-move"
      />
      {(
        [
          ["nw", b.min_x, b.min_y],
          ["ne", b.max_x, b.min_y],
          ["sw", b.min_x, b.max_y],
          ["se", b.max_x, b.max_y],
        ] as const
      ).map(([handle, x, y]) => (
        <circle
          key={handle}
          data-frame-handle={handle}
          cx={x}
          cy={y}
          r={4 / zoom}
          className={`fill-background ${handleCursor(handle, item.rotation)}`}
        />
      ))}
    </g>
  );
}

/** 选中框：虚线随元素旋转、8 个缩放手柄 + 旋转手柄（位置与屏幕恒定尺寸都来自 Rust）。
 *  选区不可缩放（`resizable` 为假：选中有锁定的元素、或只有连接线）时不画缩放手柄；
 *  不可旋转（`rotatable` 为假：全部锁定、或没有一个单元转得了——组里任一成员锁了旋转整组都算）
 *  时不画旋转手柄。 */
export function SelectionOverlay({
  selection,
  zoom,
  showFolds,
  connecting = false,
  movableBorder = false,
}: {
  connecting?: boolean;
  movableBorder?: boolean;
  selection: SelectionBox | null;
  zoom: number;
  showFolds: boolean;
}) {
  const { t } = useTranslation();
  if (!selection) return null;
  const { geometry } = selection;
  const handleSize = 8 / zoom;
  const points = geometry.corners.map((p) => `${p.x},${p.y}`).join(" ");
  return (
    <g data-selection={connecting ? undefined : true} data-connection-mode={connecting || undefined} aria-hidden="true">
      {!connecting && <polygon
        points={points}
        fill="none"
        className="pointer-events-none stroke-canvas-selection"
        strokeWidth={1 / zoom}
        strokeDasharray={`${5 / zoom} ${3 / zoom}`}
      />}
      {movableBorder && selection.ids.length > 1 && !selection.all_locked && (
        <path data-selection-border="" d={`M${points}Z`} fill="none" stroke="transparent"
          strokeWidth={8 / zoom} className="cursor-move" pointerEvents="stroke" />
      )}
      {showFolds &&
        selection.fold_handles?.map(({ center, upstream, folded,hidden_count }) => (
          <g
            key={String(upstream)}
            data-fold={upstream ? "up" : "down"}
            data-folded={String(folded)}
            className="group cursor-pointer"
            transform={`translate(${center.x} ${center.y}) rotate(${geometry.rotation}) scale(${1 / zoom})`}
          >
            <title>
              {upstream
                ? folded
                  ? t("branchFold.openUp")
                  : t("branchFold.up")
                : folded
                  ? t("branchFold.openDown")
                  : t("branchFold.down")}
            </title>
            <circle
              r={7}
              strokeWidth={2}
              className="fill-primary-foreground stroke-foreground/40 group-hover:stroke-primary"
            />
            <path
              d="M-4 -2 H4 L0 4 Z"
              transform={upstream === folded ? "rotate(180)" : undefined}
              className="fill-foreground/40 group-hover:fill-primary"
            />
            {folded&&!!hidden_count&&<g transform="translate(18 0)">
              <rect x={-10} y={-8} width={hidden_count>99?34:22} height={16} rx={8} className="fill-primary"/>
              <text className="fill-primary-foreground text-xs tabular-nums" x={hidden_count>99?7:1} y={4} textAnchor="middle">{hidden_count>999?"999+":hidden_count}</text>
            </g>}
          </g>
        ))}
      {!connecting && selection.resizable !== false &&
        geometry.handles.map((handle) => (
          <rect
            key={handle.handle}
            data-handle={handle.handle}
            x={handle.x - handleSize / 2}
            y={handle.y - handleSize / 2}
            width={handleSize}
            height={handleSize}
            className={`fill-primary-foreground stroke-canvas-selection ${handleCursor(handle.handle, geometry.rotation)}`}
            strokeWidth={1 / zoom}
          />
        ))}
      {!connecting && selection.rotatable !== false && (
        <g
          data-handle="rotate"
          className="cursor-grab text-canvas-selection active:cursor-grabbing"
          transform={`translate(${geometry.rotate_handle.x} ${geometry.rotate_handle.y}) rotate(${geometry.rotation}) scale(${1 / zoom})`}
        >
          <circle r={6.5} fill="transparent" />
          <path
            d="M0 -4 A4 4 0 1 0 3.7 -1.5 M1.8 .25 L3.7 -2.25 L6 .05"
            stroke="currentColor"
            strokeWidth={1}
            strokeLinecap="round"
            strokeLinejoin="round"
            fill="none"
          />
        </g>
      )}
    </g>
  );
}

/** 使用引擎给出的图元局部框与真实连线路径，独立于底层 SVG / 原生画布。 */
export function SelectionMembers({ items, primary, zoom }: {
  items: RenderItem[];
  primary?: string;
  zoom: number;
}) {
  return (
    <g fill="none" className="stroke-canvas-member" pointerEvents="none" aria-hidden="true">
      {items.map(item => item.kind === "connector" ? (
        <path key={item.id} data-selection-member={item.id} d={item.path ?? undefined}
          transform={itemTransform(item, true)} strokeLinejoin="round"
          strokeWidth={Math.min(item.stroke_width, 1 / zoom)} />
      ) : (
        <rect key={item.id} data-selection-member={item.id}
          transform={itemTransform(item, false)} width={item.width} height={item.height}
          strokeWidth={(item.id === primary ? 3 : 1) / zoom} />
      ))}
    </g>
  );
}

/** 白心圆在悬停与连接态使用同一尺寸，透明热区不改变视觉大小。 */
export function GlueMarkers({ points, zoom, owner, compact = false }: {
  compact?: boolean;
  points: Point[];
  zoom: number;
  owner?: string;
}) {
  const { t } = useTranslation();
  return (
    <g aria-hidden="true">
      {points.map((point, index) => (
        <g key={index} data-glue={index} data-for={owner} data-canvas="glue"
          className="group cursor-crosshair">
          <title>{t("interaction.linkHere")}</title>
          <circle cx={point.x} cy={point.y} r={(compact ? 6 : 10) / zoom} fill="transparent" />
          <circle cx={point.x} cy={point.y} r={GLUE_MARK / zoom}
            className="fill-canvas-paper stroke-canvas-selection group-hover:fill-canvas-selection"
            strokeWidth={1 / zoom} />
        </g>
      ))}
    </g>
  );
}

/** 连接线的端点手柄（拖 = 改接别的图形或拉成自由端）与拐点手柄（拖 = 改线形）。
 *  自由曲线的「拐点」是采样点：比普通拐点密，手柄画小一号。 */
export function ConnectorHandles({
  item,
  waypoints,
  bound,
  midpoint,
  hover = false,
  zoom,
}: {
  item: RenderItem;
  waypoints: Point[];
  bound?: boolean[];
  midpoint?: Point;
  hover?: boolean;
  zoom: number;
}) {
  const sample = item.connector_kind === "freehand";
  const locked = item.locked || item.layer_locked;
  return (
    <g aria-hidden="true">
      {item.path && (
        <path
          data-connector-highlight={hover ? "hover" : "selected"}
          transform={`translate(${item.x} ${item.y})`}
          d={item.path}
          fill="none"
          className="pointer-events-none stroke-canvas-selection"
          strokeLinejoin="round"
          strokeWidth={Math.min(item.stroke_width * zoom, 1)}
          strokeOpacity={hover ? 0.75 : 0.55}
          vectorEffect="non-scaling-stroke"
        />
      )}
      {!locked && item.segments?.map(({midpoint, horizontal, length, offset}, index) => {
        const compact = length * zoom < 18;
        if (compact && hover) return null;
        return (
          <g key={`segment${index}`} transform={`translate(${midpoint.x} ${midpoint.y}) scale(${1 / zoom})`}>
            {compact && (
              <line x2={offset.x} y2={offset.y} strokeDasharray="2 2"
                className="pointer-events-none stroke-canvas-selection" />
            )}
            <g data-route-owner={item.id} data-route-index={index}
              transform={compact ? `translate(${offset.x} ${offset.y})` : undefined}
              className={horizontal ? "group cursor-ns-resize" : "group cursor-ew-resize"}>
              <circle r={7} fill="transparent" />
              <path d="M0 -4 L4 0 L0 4 L-4 0 Z" strokeWidth={1.2}
                className="fill-canvas-paper stroke-canvas-selection group-hover:fill-canvas-selection" />
            </g>
          </g>
        );
      })}
      {!locked && item.segments?.map(({start}, index) => index > 0 && (
        <g key={`corner${index}`} data-route-owner={item.id} data-route-index={index} data-route-corner=""
          transform={`translate(${start.x} ${start.y}) scale(${1 / zoom})`}
          className="group cursor-move">
          <rect x={-5} y={-5} width={10} height={10} fill="transparent" />
          <rect x={-3.5} y={-3.5} width={7} height={7} strokeWidth={1.2}
            className="fill-canvas-paper stroke-canvas-selection group-hover:fill-canvas-selection" />
        </g>
      ))}
      {!locked && !hover && item.connector_kind === "bezier" &&
        item.ends.map((end, index) => {
          const handle = waypoints[index];
          return (
            handle && (
              <line
                key={index}
                x1={end.x}
                y1={end.y}
                x2={handle.x}
                y2={handle.y}
                className="pointer-events-none stroke-primary"
                strokeDasharray="4 3"
                vectorEffect="non-scaling-stroke"
              />
            )
          );
        })}
      {!locked && midpoint && (
        <g
          data-element-id={item.id}
          data-bend-handle=""
          className="group cursor-move"
          transform={`translate(${midpoint.x} ${midpoint.y}) scale(${1 / zoom})`}
        >
          <circle r={7} fill="transparent" />
          <path
            d="M0 -4 L4 0 L0 4 L-4 0 Z"
            className="fill-canvas-paper stroke-canvas-selection group-hover:fill-canvas-selection"
          />
        </g>
      )}
      {!hover && item.ends.map((end, index) => (
        locked || (index === 0 ? item.protection?.start : item.protection?.end) ? (
          <g key={`end${index}`} data-protected-end={index} data-element-id={item.id}
            transform={`translate(${end.x} ${end.y}) scale(${1 / zoom})`}
            className="cursor-not-allowed text-muted-foreground">
            <circle r={ENDPOINT_RADIUS} className="fill-canvas-paper stroke-current" />
            <path d="M-1.5 0 V-1.5 a1.5 1.5 0 0 1 3 0 V0" stroke="currentColor" fill="none" />
            <rect x={-2.5} y={-0.5} width={5} height={3.5} rx={0.75} fill="currentColor" />
          </g>
        ) :
        <g
          key={`end${index}`}
          data-endpoint={index}
          data-bound={String(!!bound?.[index])}
          transform={`translate(${end.x} ${end.y}) scale(${1 / zoom})`}
          className={bound?.[index] ? "cursor-crosshair text-canvas-bound" : "cursor-crosshair text-canvas-selection"}
        >
          <circle r={7} fill="transparent" />
          <circle r={ENDPOINT_RADIUS} className="fill-canvas-paper stroke-current" />
          {index === 0 ? (
            <rect x={-2.5} y={-2.5} width={5} height={5} className="fill-current" />
          ) : (
            <circle r={2.5} className="fill-current" />
          )}
        </g>
      ))}
      {!locked && !item.segments && waypoints.map((point, index) => (
        <circle
          key={`way${index}`}
          data-waypoint={index}
          cx={point.x}
          cy={point.y}
          r={(sample ? SAMPLE_RADIUS : WAYPOINT_RADIUS) / zoom}
          className="fill-primary stroke-background"
          strokeWidth={1 / zoom}
        />
      ))}
    </g>
  );
}

/** 连接点工具画的自定义连接点标记：文档坐标直接来自场景（`scene.custom_ports`）。
 *  `data-port` 是它在所属图形里的序号（拖动 / Alt 删除都靠它识别）。 */
export function PortMarkers({ dots, zoom }: { dots: CustomPortDot[]; zoom: number }) {
  const radius = PORT_MARK_RADIUS / zoom;
  return (
    <g data-canvas="ports" aria-hidden="true">
      {dots.map((dot) => (
        <g
          key={`${dot.element}:${dot.index}`}
          data-port={dot.index}
          data-port-element={dot.element}
          className="cursor-crosshair"
        >
          {dot.port?.name && <title>{dot.port.name}</title>}
          <circle
            cx={dot.x}
            cy={dot.y}
            r={radius}
            className="fill-background stroke-primary"
            strokeWidth={1.5 / zoom}
          />
          <circle cx={dot.x} cy={dot.y} r={9 / zoom} fill="transparent" />
        </g>
      ))}
    </g>
  );
}

/** 使用内容相同的局部变换，方向号交给引擎解析成实际端口。 */
export function QuickAdd({ item, zoom, metrics, compact = false }: {
  item: RenderItem;
  zoom: number;
  metrics: ReturnType<typeof quickAddMetrics>;
  compact?: boolean;
}) {
  const {t}=useTranslation();
  const gap = metrics.gap / zoom;
  const sideGap = compact ? 22 / zoom : gap;
  const anchors = [
    [item.width / 2, -gap],
    [item.width + sideGap, item.height / 2],
    [item.width / 2, item.height + gap],
    [-sideGap, item.height / 2],
  ];
  return (
    <g aria-hidden="true" transform={itemTransform(item, false)} data-quick-ring="">
      {anchors.map(([x, y], side) => (
        <g key={side} data-quick-add={side} data-for={item.id} className="group cursor-pointer">
          <title>{t("interaction.addHere")}</title>
          <circle
            cx={x}
            cy={y}
            r={metrics.radius / zoom}
            className="fill-canvas-action group-hover:fill-primary"
          />
          <path
            className="fill-primary-foreground"
            d="M0 -4.5 L4 3 L-4 3 Z"
            transform={`translate(${x} ${y}) rotate(${side * 90}) scale(${metrics.radius / QUICK_ADD_RADIUS / zoom})`}
          />
        </g>
      ))}
    </g>
  );
}

/** 起手页继续呈现原件和原连线，只有落点使用当前手势帧。预览资源与原件的 SVG id 隔离。 */
export function MovePreview({ items, routes, selection, points, zoom }: {
  items: RenderItem[];
  routes: RenderItem[];
  selection: SelectionBox;
  points: Point[];
  zoom: number;
}) {
  return (
    <g pointerEvents="none" aria-hidden="true">
      {/* 路线只用引擎帧。指针领先时只移动落点，整条线跟着平移会扯开静止端。 */}
      {routes.map(item => {
        const preview = { ...item, id: "route-" + item.id };
        return (
          <g key={item.id} data-route-preview={item.id} opacity={0.54}>
            <defs><ItemDefs item={preview} /></defs>
            <ItemNode item={preview} zoom={zoom} hideText={false} />
          </g>
        );
      })}
      <g data-move-preview="">
        <g opacity={0.68} className="mix-blend-darken">
          {items.map((item) => {
            const preview = { ...item, id: "move-" + item.id };
            return (
              <g key={item.id} data-moving-id={item.id}>
                <defs><ItemDefs item={preview} /></defs>
                <ItemNode item={preview} zoom={zoom} hideText={false} />
              </g>
            );
          })}
        </g>
        <polygon points={selection.geometry.corners.map(({x,y}) => x + "," + y).join(" ")}
          fill="none" className="stroke-canvas-destination"
          strokeWidth={1 / zoom} strokeDasharray={`${5 / zoom} ${3 / zoom}`} />
        {points.map(({x,y}, i) => (
          <circle key={i} cx={x} cy={y} r={3.5 / zoom} fill="none"
            className="stroke-canvas-alignment" strokeWidth={1 / zoom} />
        ))}
      </g>
    </g>
  );
}
