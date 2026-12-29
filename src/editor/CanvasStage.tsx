import { useRulerGuides } from "./RulerGuides";
import { useWheelPan } from "./useWheelPan";
import { ChartPoints } from "./ChartPoints";
import { useLibraryDrop } from "./useLibraryDrop";
import {
  SelectionDuringPreview,
  StructureLayer,
  DefaultFlow,
  WorkspaceHover,
  RelationLabels,
  PreviewOverlay,
} from "./StructureTools";
import {
  ContainerPreview,
  BoardPreview,
  BranchPreview,
  CausePreview,
  LinkedItems,
  TaskHint,
} from "./SelectionFeedback";
import { isMacPlatform } from "./shortcuts";
import { HoverCard } from "./HoverCard";
import { isTauri } from "@tauri-apps/api/core";
import { isWindowsDesktop } from "@/lib/desktop";
import { sceneItem } from "@/lib/sceneItems";
import { SceneSurface, type SurfaceStatus } from "@/rendering/SceneSurface";
import { ConnectorFlow } from "./SelectionFeedback";
import { moveRoutes } from "@/rendering/viewportItems";
import { usePaintFrame } from "@/rendering/paintFrame";
import { itemTransform } from "@/rendering/SvgScene";
import { CropOverlay } from "@/rendering/CropOverlay";
import {
  canFrame,
  TextFrameOverlay,
  SelectionOverlay,
  SelectionMembers,
  MovePreview,
  GlueMarkers,
  ConnectorHandles,
  PortMarkers,
  QuickAdd,
  quickAddMetrics,
} from "@/rendering/SelectionOverlay";
import { PinnedLaneTitles } from "./PinnedLaneTitles";
import { hasLanes, nextShape } from "@/lib/templateWorkspace";
import { canReadSystemClipboard } from "@/lib/systemClipboard";
import {
  allowsStyle,
  canEditText,
  canSaveSymbol,
  pasteCaps,
  selectionCaps,
  styleCaps,
} from "@/lib/selectionCaps";
import type { SymbolSummary } from "@/lib/types/bindings/SymbolSummary";
import { materialDrop } from "@/library/materialDrag";
import { AiContext } from "@/components/LocalAi";
import {
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
  useContext,
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { useTranslation } from "react-i18next";

import {
  ContextMenu,
  type ContextMenuEntry,
  useContextMenuAnchor,
} from "@/components/ui/ContextMenu";
import { Icon } from "@/components/icons/Icon";
import { COLOR_BAND } from "@/lib/colorBand";
import { solidFill } from "@/lib/styleOptions";
import {
  isSymbolDrag,
  isStructureDrag,
  readStructureDrop,
  readSymbolDrop,
  type SymbolDragPayload,
} from "@/library/symbolDrag";
import {
  bucketFill,
  eraserHits,
  hoverGuides,
  insertShape,
  nativeCanvas,
  sceneHit,
} from "@/lib/ipc";
import type { ConnectorKind } from "@/lib/types/bindings/ConnectorKind";
import {
  formatShortcutField,
  formatToggle,
  styleChange,
  strokePatch,
  textStylePatch,
  useEditorActions,
  type DrawTool,
  type DrawingShape,
  type Tool,
  type ViewSettings,
} from "@/lib/editorActions";
import type { Endpoint } from "@/lib/types/bindings/Endpoint";
import { movementTarget } from "@/lib/arrangeCommands";
import type { Bounds } from "@/lib/types/bindings/Bounds";
import type { GestureKind } from "@/lib/types/bindings/GestureKind";
import type { Handle } from "@/lib/types/bindings/Handle";
import type { Point } from "@/lib/types/bindings/Point";
import type { RenderItem } from "@/lib/types/bindings/RenderItem";
import type { TextStyle } from "@/lib/types/bindings/TextStyle";
import type { TextStylePatch } from "@/lib/types/bindings/TextStylePatch";
import type { SceneDto } from "@/lib/types/bindings/SceneDto";
import { isFileDrag, isImageFile, type ImagePick } from "@/lib/imageAssets";
import { splitDroppedFiles, splitDroppedPaths } from "@/lib/droppedFiles";
import { ProjectContext } from "@/components/Projects";
import {
  ACTUAL_SIZE,
  gridSpacing,
  roomForHoverPorts,
  PAGE,
  marginGuide,
  RULER_UNITS,
  fromRulerUnit,
  pageOrigin,
  pagePlacement,
  paintWindow,
  viewportRect,
  scrolledPan,
  rulerLabel,
  rulerScale,
  rulerTicks,
  toRulerUnit,
  type PageSize,
  type Pan,
  type RulerUnit,
  type ViewportPoint,
} from "./layout";
import { buildCanvasMenu, buildElementMenu, type Translate } from "./contextMenus";
import { PageDecorations } from "@/rendering/Decorations";
import { PageBackground } from "@/rendering/PageBackground";
import { useModifier } from "./shortcuts";
import { useNativeImageDrop } from "./useNativeImageDrop";
import { PathTool, isPathTool } from "./PathTool";
import { portPressDecision } from "./portTool";
import { unconstrained, type EditorSession, type GestureModifiers } from "./useEditorSession";

/** 取色色带的作用范围：点色块时改什么。 */
const COLOR_SCOPES = ["fill", "line", "fillAndLine", "text"] as const;
type ColorScope = (typeof COLOR_SCOPES)[number];

/** 选区里有什么：色带按它决定点色块是设填充还是设线条。 */
interface ColorTargets {
  /** 有图形或文本框：可以设填充。 */
  fills: boolean;
  lines: boolean;
  text: boolean;
  empty: boolean;
}

/** 点色块改什么：作用范围是文本就改文字色；⇧ + 点只改线条色；选区里只有连接线时也只有线条可改。 */
function colorIntent(scope: ColorScope, shift: boolean, targets: ColorTargets): ColorScope {
  if (scope === "text") return "text";
  if (shift || scope === "line" || !targets.fills) return "line";
  return scope === "fillAndLine" ? "fillAndLine" : "fill";
}

/** 色块的提示：按作用范围与选区的构成说清楚点了会改什么。 */
function colorHint(t: Translate, scope: ColorScope, targets: ColorTargets): string {
  if (targets.empty) return t("colorBand.hintEmpty");
  if (!(scope === "text" ? targets.text : targets.lines)) return t("colorBand.hintReadOnly");
  if (scope === "text") return t("colorBand.hintText");
  if (scope === "line" || !targets.fills) return t("colorBand.hintLine");
  if (scope === "fillAndLine") return t("colorBand.hintBoth");
  return t("colorBand.hintFill");
}

/** 作用范围随菜单选择切换，默认显示倾倒的填充桶。 */
function ColorScopeIcon({ scope }: { scope: ColorScope }) {
  if (scope === "text" || scope === "line") {
    return <Icon name={scope === "text" ? "fontColor" : "line"} size={16} />;
  }
  return (
    <svg viewBox="0 0 16 16" width={16} height={16} fill="currentColor" aria-hidden="true">
      <path
        d="M4 2 13 10 8.4 14.2Q7.6 15 6.7 14.2L2 9.5Q1.3 8.7 2 8L6.3 4.1"
        fill="none"
        stroke="currentColor"
        strokeWidth={1.6}
        strokeLinejoin="round"
      />
      <path d="M2 9h10l-4.5 5.4Z M13.5 11.2Q10.4 15 13.5 15Q16.6 15 13.5 11.2Z" />
      {scope === "fillAndLine" && <path d="M9 2h6v1.5H9Z" />}
    </svg>
  );
}

function ColorStrip({
  targets,
  onPick,
  onOpenSettings,
}: {
  targets: ColorTargets;
  /** 点色块：按作用范围、⇧ 与选区的构成算出来要改什么（见 `colorIntent`）。 */
  onPick: (color: string, intent: ColorScope) => void;
  /** 从作用范围菜单打开「选项」对话框。 */
  onOpenSettings: () => void;
}) {
  const { t } = useTranslation();
  const [scope, setScope] = useState<ColorScope>("fill");
  const scopeMenu = useContextMenuAnchor();
  const scopeButton = useRef<HTMLButtonElement>(null);
  const idle = !(scope === "text" ? targets.text : targets.lines);
  const hint = colorHint(t, scope, targets);
  const scopeItems: ContextMenuEntry[] = COLOR_SCOPES.map((option) => ({
    kind: "checkbox",
    id: `color-scope-${option}`,
    label: option === "line" ? t("ribbon.line") : t(`colorBand.${option}`),
    checked: scope === option,
    onPick: () => setScope(option),
  }));
  scopeItems.push(
    { kind: "separator" },
    {
      kind: "item",
      id: "color-settings",
      label: t("library.colorStripSettings"),
      icon: "settings",
      onPick: onOpenSettings,
    },
  );
  return (
    <div
      role="group"
      aria-label={t("library.colorStrip")}
      className="color-band flex h-colorstrip shrink-0 items-center border-y border-secondary bg-background"
    >
      <button
        ref={scopeButton}
        type="button"
        aria-label={t("colorBand.scope")}
        title={t("colorBand.scope")}
        aria-haspopup="menu"
        aria-expanded={scopeMenu.open}
        onPointerDown={scopeMenu.onPress}
        onClick={(event) => scopeMenu.toggle(event.currentTarget)}
        className="flex h-full w-color-scope shrink-0 items-center justify-center gap-px pl-1 text-foreground hover:bg-menu-hover"
      >
        <ColorScopeIcon scope={scope} />
        <svg width={6} height={4} viewBox="0 0 6 4" aria-hidden="true" className="fill-tertiary">
          <path d="M0 0h6L3 3.5Z" />
        </svg>
      </button>
      {scopeMenu.anchor && (
        <ContextMenu
          label={t("colorBand.scope")}
          anchor={scopeMenu.anchor}
          items={scopeItems}
          onClose={scopeMenu.close}
          returnFocusTo={scopeButton}
        />
      )}
      <div
        className="color-swatches gallery-track grid min-w-0 flex-1 grid-flow-col items-center gap-0.5 overflow-x-auto overflow-y-hidden pl-0.5 pr-1"
        onWheel={(event) => {
          const strip = event.currentTarget;
          if (
            event.ctrlKey ||
            event.metaKey ||
            event.shiftKey ||
            event.deltaX ||
            strip.scrollWidth <= strip.clientWidth
          )
            return;
          const step = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? strip.clientWidth : 1;
          strip.scrollLeft += event.deltaY * step;
        }}
        onKeyDown={(event) => {
          const strip = event.currentTarget;
          const chip = event.target as HTMLElement;
          const next =
            event.key === "ArrowLeft"
              ? chip.previousElementSibling
              : event.key === "ArrowRight"
                ? chip.nextElementSibling
                : event.key === "Home"
                  ? strip.firstElementChild
                  : event.key === "End"
                    ? strip.lastElementChild
                    : undefined;
          if (next === undefined) return;
          event.preventDefault();
          event.stopPropagation();
          if (next instanceof HTMLButtonElement) next.focus();
        }}
      >
        {COLOR_BAND.map((color, index) => (
          <button
            key={color}
            type="button"
            disabled={idle}
            tabIndex={index === 0 ? 0 : -1}
            aria-label={color}
            title={hint}
            onClick={(event) => onPick(color, colorIntent(scope, event.shiftKey, targets))}
            className="h-color-swatch min-w-0 rounded-swatch last:border last:border-border enabled:hover:ring-1 enabled:hover:ring-inset enabled:hover:ring-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-primary disabled:cursor-default"
            style={{ backgroundColor: color }}
          />
        ))}
      </div>
    </div>
  );
}

/** 标尺刻度：单位刻度随缩放自适应；页面原点为 0，向左 / 上为负。 */
function Ruler({
  length,
  origin,
  zoom,
  unit,
  vertical = false,
  onPress,
}: {
  onPress: (e: ReactPointerEvent<SVGSVGElement>) => void;
  length: number;
  origin: number;
  zoom: number;
  unit: RulerUnit;
  vertical?: boolean;
}) {
  const { t } = useTranslation();
  const { minor, label } = rulerScale(unit, zoom);
  const step = fromRulerUnit(minor, unit);
  const divisions = Math.round(label / minor);
  return (
    <svg
      width={vertical ? 17 : length}
      height={vertical ? length : 17}
      className={`block shrink-0 touch-none select-none bg-background ${vertical ? "cursor-ew-resize" : "cursor-ns-resize"}`}
      onPointerDown={onPress}
      aria-hidden="true"
    >
      <title>{t(vertical ? "ruler.dragVertical" : "ruler.dragHorizontal")}</title>
      {rulerTicks(length, origin, zoom, step).map((value) => {
        const index = Math.round(value / step);
        const main = index % divisions === 0;
        const at = origin + value * zoom;
        const start = main ? 0 : 10;
        const text = rulerLabel(toRulerUnit(value, unit));
        // 大比例尺下数字可能很长，按整倍数跳过标注，零点始终保留。
        const stride = Math.ceil((text.length * 7 + 3) / (step * divisions * zoom));
        return (
          <g key={index}>
            <line
              x1={vertical ? start : at}
              x2={vertical ? 17 : at}
              y1={vertical ? at : start}
              y2={vertical ? at : 17}
              className="stroke-border"
            />
            {main && index % (divisions * stride) === 0 && (
              <text
                x={vertical ? 10 : at + 2}
                y={vertical ? at + 2 : 10}
                fontSize={11}
                textAnchor={vertical ? "end" : "start"}
                transform={vertical ? `rotate(-90 10 ${at + 2})` : undefined}
                className="fill-tertiary"
              >
                {text}
              </text>
            )}
          </g>
        );
      })}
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
      className={
        vertical
          ? "relative w-scrollbar shrink-0 bg-background"
          : "relative h-scrollbar min-w-0 flex-1 bg-background"
      }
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
            ? "absolute left-1/2 w-2.5 -translate-x-1/2 rounded-full bg-scrollbar-thumb"
            : "absolute top-1/2 h-2.5 -translate-y-1/2 rounded-full bg-scrollbar-thumb"
        }
        style={vertical ? { top: start, height: thumb } : { left: start, width: thumb }}
      />
    </div>
  );
}

/** 「文本」工具单击（与双击空白）时放进页面的文本框尺寸（pt）；拖出多大就是多大。 */
const TEXT_BOX = { width: 160, height: 40 };
/** 拖动阈值（屏幕像素）：指针挪出这么多才算拖，否则按下再松开只是点击（手抖、双击的第二下不算拖）。 */
const DRAG_THRESHOLD = 4;
/** 橡皮擦路径的采样间距（屏幕像素）：指针离上一个采样点这么远才记一个，缩放多少点的疏密都一样。 */
const ERASE_SPACING_PX = 2;
/** 画完一个图形 / 文本框之后这么久之内（毫秒）的双击不算数：那是画的那一下点快了，不是要编辑文字或再放文本框。 */
const AFTER_PLACE_DBLCLICK_MS = 500;
const REPEAT_CLICK_MS = 320;

/** 方向键由编辑器处理微调，视口只拦截空格和翻页键的原生滚动。 */

const PAGE_KEYS = new Set(["PageUp", "PageDown"]);

/** 页边距线与分页符（视图选项卡「显示」组的开关）。分页符：内容伸出页面时，把邻接的「页」
 *  （与页面同尺寸的格子）用虚线框画出来，让人看得出哪些内容印不到这一页上。 */
function PageGuides({
  scene,
  page,
  zoom,
  margins,
  gridNumbers,
  pageBreak,
}: {
  scene: SceneDto;
  page: PageSize;
  zoom: number;
  margins: boolean;
  gridNumbers: ViewSettings["gridNumbers"];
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
        /* 页边距线是细实线：参考软件的截图（design/ref/screens/15-fit-page.jpg 与 11-tab-view.jpg）
         * 里页面内侧一圈都是连续的浅色细线，不是虚线——虚线留给分页符。 */
        <rect
          data-canvas="margins"
          {...marginGuide(page, gridNumbers)}
          fill="none"
          className="stroke-canvas-grid"
          strokeWidth={1 / zoom}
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

/** 悬停提示只看当前图形。切页、重新布局或快速掠过时丢弃旧响应。 */
function HoverGlue({
  id,
  glueOf,
  zoom,
  tight,
}: {
  tight: boolean;
  id: string;
  glueOf: EditorSession["glueOf"];
  zoom: number;
}) {
  const [points, setPoints] = useState<Point[]>([]);
  useEffect(() => {
    let active = true;
    void glueOf(id).then((next) => {
      if (active) setPoints(next);
    });
    return () => {
      active = false;
    };
  }, [id, glueOf]);
  return points.length ? (
    <GlueMarkers points={points} zoom={zoom} owner={id} compact={tight} />
  ) : null;
}

function HoverAlignment({ id, zoom }: { id: string; zoom: number }) {
  const [lines, setLines] = useState<[Point, Point][]>([]);
  useEffect(() => {
    let live = true;
    const timer = window.setTimeout(() => {
      void hoverGuides({ id })
        .then((next) => {
          if (live) setLines(next);
        })
        .catch(() => undefined);
    }, 180);
    return () => {
      live = false;
      window.clearTimeout(timer);
    };
  }, [id]);
  if (!lines.length) return null;
  return (
    <g
      data-canvas="hover-guides"
      aria-hidden="true"
      pointerEvents="none"
      className="stroke-canvas-alignment"
      strokeWidth={1 / zoom}
      strokeDasharray={`${4 / zoom} ${3 / zoom}`}
    >
      {lines.map(([a, b], i) => (
        <line key={i} x1={a.x} y1={a.y} x2={b.x} y2={b.y} />
      ))}
    </g>
  );
}

/** 吸附参考线与框选橡皮筋。参考线可以关掉（视图选项卡的「显示」组）。 */
function Overlays({ scene, zoom, guides }: { scene: SceneDto; zoom: number; guides: boolean }) {
  return (
    <g aria-hidden="true">
      {guides && scene.guides.length > 0 && (
        <g
          data-canvas="guides"
          pointerEvents="none"
          className="stroke-canvas-alignment"
          strokeDasharray={`${7 / zoom} ${1 / zoom}`}
        >
          {scene.guides.map((guide, index) =>
            guide.slant ? (
              // 斜参考线（角度吸附的 45° 对角线）：两端点由引擎给，已含端部留白
              <line
                key={index}
                data-axis="slant"
                x1={guide.slant[0].x}
                y1={guide.slant[0].y}
                x2={guide.slant[1].x}
                y2={guide.slant[1].y}
                strokeWidth={1 / zoom}
              />
            ) : guide.axis === "x" ? (
              <line
                key={index}
                data-axis="x"
                x1={guide.at}
                y1={guide.span ? guide.span[0] - 12 / zoom : 0}
                x2={guide.at}
                y2={guide.span ? guide.span[1] + 12 / zoom : scene.page.height}
                strokeWidth={1 / zoom}
              />
            ) : (
              <line
                key={index}
                x1={guide.span ? guide.span[0] - 12 / zoom : 0}
                data-axis="y"
                y1={guide.at}
                x2={guide.span ? guide.span[1] + 12 / zoom : scene.page.width}
                y2={guide.at}
                strokeWidth={1 / zoom}
              />
            ),
          )}
        </g>
      )}
      {scene.lasso && (
        <polygon
          data-lasso=""
          points={scene.lasso.map(({ x, y }) => x + "," + y).join(" ")}
          className="fill-primary/10 stroke-primary"
          strokeWidth={1 / zoom}
          strokeDasharray={[4 / zoom, 3 / zoom].join(" ")}
          pointerEvents="none"
        />
      )}
      {scene.marquee && (
        <rect
          data-marquee=""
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

/** 文字块在屏幕上的位置（px）：编辑框照它摆。`width` 是编辑框的宽度上限。 */
export interface TextBoxPlacement {
  left: number;
  top: number;
  width?: number;
  height: number;
}

/** 文字编辑覆盖层：原位原字号显示，失焦 / Esc / Cmd+Enter 提交。几何仍由 Rust 排版，
 *  提交后以渲染项为准。
 *  `box` 是渲染项的 `text_box`（形状的文字区 / 文本框自身 / 连接线的标注块）换到屏幕上的位置。
 *  图形与文本框的编辑框就是这块（定宽）；连接线的标注块是「贴着文字区的左缘、最多长到换行宽度」——
 *  标注排在路线中点上，输完的字与提交后排出来的位置一致，不会跳。 */
function TextEditor({
  item,
  zoom,
  box,
  onFormat,
  onCommit,
  prefill,
}: {
  item: RenderItem;
  zoom: number;
  box: TextBoxPlacement;
  onFormat: (patch: TextStylePatch) => void;
  onCommit: (content: string) => void;
  /** 「打字即编辑」敲的那一个字：有它就替换原文、光标落在末尾；没有就全选原文。 */
  prefill?: string | null;
}) {
  const { t } = useTranslation();
  const ref = useRef<HTMLDivElement>(null);
  const style = item.text[0]?.style ?? item.text_style;
  const shift = item.text[0]?.baseline_shift;
  const vertical = style?.writing_mode === "vertical_rl";
  const hug = item.kind === "connector" && !vertical;
  // 进入编辑那一刻的文字：只在挂载时写进输入框一次，之后的场景刷新不该重写正在输入的内容。
  // 用原始文字，不用排版后的行——折行是排版推出来的，拿行拼回去会把折行写成真实换行
  const initialText = useRef(
    prefill ?? item.raw_text ?? item.text.map((line) => line.content).join("\n"),
  );
  const typed = useRef(prefill);
  /** 输入法正在组字（候选窗开着）。 */
  const [composing, setComposing] = useState(false);

  useLayoutEffect(() => {
    const element = ref.current;
    if (!element) return;
    element.textContent = initialText.current;
    element.focus();
    const range = document.createRange();
    if (typed.current) {
      // 敲进来的那个字就是全部内容：光标落在末尾，接着往下打
      if (element.lastChild) range.setStartAfter(element.lastChild);
      else range.selectNodeContents(element);
    } else {
      // 全选：直接打字就覆盖原内容
      range.selectNodeContents(element);
    }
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
          if (!event.repeat && allowsStyle(item, 1, "text")) {
            onFormat(formatToggle(field, !((item.text_style ?? style)?.[field] ?? false)));
          }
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
      // 编辑文字时右键归浏览器：保留原生的「粘贴 / 复制 / 拼写检查」，不弹画布的右键菜单
      onContextMenu={(event) => event.stopPropagation()}
      className="absolute flex min-w-0 select-text flex-col overflow-visible whitespace-pre-wrap break-words bg-canvas-paper outline-dashed outline-1 outline-canvas-selection"
      style={{
        pointerEvents: "auto",
        left: box.left,
        ...(hug
          ? {
              // 连接线的标注：左缘钉在文字区的左缘，宽度跟着内容长、最长长到换行宽度；
              // 垂直方向以标注块的中心为准（多行时两边一起长，与提交后的排版一致）
              top: box.top + box.height / 2,
              width: "max-content",
              maxWidth: box.width,
              minWidth: "2em",
            }
          : {
              // 底对齐的元素：编辑框底边钉在文字块底边，往上长；其余钉顶边往下长。
              // `100%` 是画布容器的高度，不必另外量
              top: growUpward ? undefined : box.top,
              bottom: growUpward ? `calc(100% - ${box.top + box.height}px)` : undefined,
              width: box.width,
              // 高度只当最小值：内容超出元素框时编辑框跟着长，打字时看得见后面几行
              minHeight: box.height,
              justifyContent: justify,
            }),
        fontFamily: item.text_style?.western_font
          ? [item.text_style.western_font, item.text_style.font_family]
              .map((name) => JSON.stringify(name))
              .join(", ")
          : style?.font_family,
        textIndent: (style?.indent_first ?? 0) * zoom,
        paddingLeft: style?.indent_left ? (TEXT_PADDING + style.indent_left) * zoom : undefined,
        paddingRight: style?.indent_right ? (TEXT_PADDING + style.indent_right) * zoom : undefined,
        paddingTop: style?.space_before ? (TEXT_PADDING + style.space_before) * zoom : undefined,
        paddingBottom: style?.space_after ? (TEXT_PADDING + style.space_after) * zoom : undefined,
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
          [
            style?.underline && "underline",
            style?.strike && "line-through",
            style?.overline && "overline",
          ]
            .filter(Boolean)
            .join(" ") || undefined,
        letterSpacing: style?.letter_spacing ? style.letter_spacing * zoom : undefined,
        textAlign: style?.align ?? "center",
        ...(vertical && {
          writingMode: "vertical-rl" as const,
          textOrientation: "upright" as const,
          width: "max-content",
          minWidth: box.width,
          height: box.height,
          justifyContent:
            style.align === "left" ? "flex-end" : style.align === "right" ? "flex-start" : "center",
          textAlign:
            style.v_align === "top"
              ? ("start" as const)
              : style.v_align === "bottom"
                ? ("end" as const)
                : ("center" as const),
        }),
        // 上下标：渲染项里的字号已是缩小后的，这里只补上基线位移；高光在编辑期间先铺满整个文字框
        transform:
          [hug && "translateY(-50%)", (shift ?? 0) !== 0 && `translateY(${-(shift ?? 0) * zoom}px)`]
            .filter(Boolean)
            .join(" ") || undefined,
        backgroundColor: style?.highlight ?? undefined,
        boxDecorationBreak: "clone",
        WebkitBoxDecorationBreak: "clone",
      }}
    />
  );
}

/** 文字块内边距（pt）：与引擎排版用的 `TEXT_PADDING` 一致。 */
const TEXT_PADDING = 4;

/** 渲染项的文字块换到屏幕上（px）。形状 / 文本框给整块；连接线的标注块给文字区的左缘与换行宽度
 *  （引擎连没有标注的连接线也给一块，位置就是将来标注的位置）。 */
function textBoxPlacement(item: RenderItem, zoom: number, origin: ViewportPoint): TextBoxPlacement {
  const box = item.text_box ?? { min_x: 0, min_y: 0, max_x: item.width, max_y: item.height };
  // 连接线的标注块含内边距：编辑框从文字区起步、长到块的最右缘为止
  const inset = item.kind === "connector" && item.text_box ? TEXT_PADDING : 0;
  return {
    left: origin.x + (item.x + box.min_x + inset) * zoom,
    top: origin.y + (item.y + box.min_y) * zoom,
    width: Math.max(0, (box.max_x - box.min_x - 2 * inset) * zoom),
    height: (box.max_y - box.min_y) * zoom,
  };
}

// ---------------------------------------------------------------------------
// 指针交互：DOM 识别目标（data-element-id / data-handle / data-glue …），坐标换算后转发给命令层
// ---------------------------------------------------------------------------

type Drag =
  | { kind: "idle" }
  | { kind: "gesture"; moving: boolean; originPan: Point; editAfter?: string }
  /** 平移视口（空格 / 中键拖拽）：不发手势，只改前端的平移偏移。 */
  | { kind: "pan" }
  /** 绘图 / 文本工具按下了：拖出橡皮筋预览（纯视图，不等引擎往返），松手才落图形 / 文本框。
   *  `tool` 记下按下时用的是哪个工具；画到一半按 Esc 退出了工具，这一下作废（见 `cancelDrawing`）。 */
  | {
      kind: "drawing";
      tool: "draw" | "text";
      shape?: DrawingShape;
      symbol?: SymbolSummary;
      press: Point;
      clientX: number;
      clientY: number;
    }
  /** 橡皮擦按下了：拖动收一条路径（文档坐标），松手时删掉划过的元素；预览由 `eraser_hits` 给。 */
  | { kind: "erase"; path: Point[] }
  /** 等引擎往返（拾取、开手势）期间：这时的松开先记下，往返一完成立刻按它收尾。 */
  | { kind: "starting" }
  /** 按下了还没拖起来：指针挪过拖动阈值才真正开手势，原地按下再松开只是一次点击。 */
  | {
      kind: "pending";
      mapped?: { item: RenderItem; epoch: number };
      gesture: GestureKind;
      /** 拖出副本：按下时按着 Ctrl / Cmd（在元素上按下才算），开拖时带给引擎。 */
      copy: boolean;
      /** 按下点（文档坐标）：手势从这里开始，阈值内的那几像素不算位移。 */
      press: Point;
      clientX: number;
      clientY: number;
      /** 拖起来之后要打位移预览的元素。 */
      selection: string[];
      /** 铅笔工具开着「手绘识别」：收尾先试识别成图形（发给引擎的 `recognize`）。 */
      recognize?: boolean;
    };

type PendingDrag = Extract<Drag, { kind: "pending" }>;
type DrawingDrag = Extract<Drag, { kind: "drawing" }>;

/** 橡皮筋预览（文档坐标）：按下点到当前指针的矩形；`kind` 记下按下时用的是哪个工具。 */
interface RubberBand {
  x: number;
  y: number;
  width: number;
  height: number;
  kind: DrawingShape | "text";
  symbol?: SymbolSummary;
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
      {band.symbol ? (
        <svg
          x={band.x}
          y={band.y}
          width={band.width}
          height={band.height}
          viewBox={"0 0 " + band.symbol.width + " " + band.symbol.height}
          preserveAspectRatio={kind === "star5" ? "xMidYMid meet" : "none"}
          overflow="visible"
        >
          <path
            d={band.symbol.path}
            className={band.symbol.filled ? stroke.className : "fill-none stroke-primary"}
            strokeDasharray="4 3"
            vectorEffect="non-scaling-stroke"
          />
        </svg>
      ) : kind === "ellipse" ? (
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
type PointerSample = {
  clientX: number;
  clientY: number;
  shift: boolean;
  alt: boolean;
  canceled?: boolean;
};

const sampleOf = (event: ReactPointerEvent<HTMLDivElement>): PointerSample => ({
  clientX: event.clientX,
  clientY: event.clientY,
  shift: event.shiftKey,
  alt: event.altKey,
  canceled: event.type === "pointercancel",
});

/** 捕获后事件目标是视口，仍以指针下的实际按钮判断是否松在原处。 */
function onQuickButton(button: Element, event: ReactPointerEvent<HTMLDivElement>) {
  const under = document.elementFromPoint?.(event.clientX, event.clientY) ?? event.target;
  return under instanceof Node && button.contains(under);
}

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
    ? (target.closest("[data-element-id]")?.getAttribute("data-element-id") ??
      dataAttr(target, "data-route-owner"))
    : null;

/** 指针目标是不是某个自定义连接点的标记：是的话返回它在图形里的序号。 */
const dataPortIndex = (target: EventTarget | null) => {
  if (!(target instanceof Element)) return null;
  const raw = dataAttr(target, "data-port");
  return raw === null ? null : Number(raw);
};

/** 目标（或其祖先）上某个 data-* 标记的值；没有返回 null。 */
const dataAttr = (target: Element, name: string) =>
  target.closest(`[${name}]`)?.getAttribute(name) ?? null;

/** 右键落在哪个元素上：胶点画在元素组之外、按它所属的元素算；其余看 `data-element-id`。null = 空白画布。 */
const contextElementId = (target: EventTarget | null): string | null => {
  if (!(target instanceof Element)) return null;
  const glue = target.closest("[data-glue]");
  // 胶点组上记着所属元素的 id（非空字符串）；没有就按元素组自己身上的标记找
  return glue?.getAttribute("data-for") || elementIdAt(target);
};

/** 右键落在选区的装饰件上（缩放 / 旋转手柄、连接线的端点与拐点）：它们只在有选择集时才画，
 *  菜单作用于当前的选择集，不重新拾取。 */
const onSelectionDecoration = (target: EventTarget | null) =>
  target instanceof Element &&
  target.closest(
    "[data-selection-border], [data-fold], [data-handle], [data-endpoint], [data-protected-end], [data-waypoint]",
  ) !== null;

/** 最近一次右键按下（见 `rightPress`）。 */
interface RightPress {
  clientX: number;
  clientY: number;
  /** 按下的目标：元素按它识别，不信任之后 contextmenu 的事件目标。 */
  target: EventTarget;
  /** 按住右键挪出过拖动阈值：松开不弹菜单（那是拖动，不是点一下）。 */
  dragged: boolean;
  /** 按下时发起的拾取（让选择集跟上指针下的元素）；不需要拾取时为 null。 */
  picked: Promise<SceneDto | null> | null;
}

/** 打开着的右键菜单：图形上（作用于选择集）或空白画布上；`x / y` 是屏幕坐标，`at` 是落点的文档坐标。 */
type OpenMenu =
  | { kind: "element"; x: number; y: number; at: Point; scene: SceneDto }
  | { kind: "canvas"; x: number; y: number; at: Point };

const paintNative: typeof nativeCanvas = (request) => nativeCanvas(request);
export interface CanvasStageProps {
  onSurfaceStatus?: (status: SurfaceStatus) => void;
  /** 缩放是编辑器的状态（视口归前端管），画布只读。 */
  zoom: number;
  /** 平移偏移（px，相对页面居中）：滚轮、空格 / 中键拖拽、滚动条经 `onPanChange` 改它。 */
  pan: Pan;
  onPanChange: (pan: Pan) => void;
  /** 围绕视口里的某个点缩放（滚轮 / 触控板捏合）：保持那个点底下的文档内容不动。 */
  onZoomAt: (zoom: number, anchor: ViewportPoint) => void;
  /** 显示开关：标尺、吸附参考线、网格线、吸附。 */
  view: ViewSettings;
  /** 删除后暂停全页播放时提供。再次明确点空白才恢复。 */
  onResumeFlow?: () => void;
  /** 视口（工作区）尺寸变了：整页适配要靠它算缩放。 */
  onViewportChange: (size: { width: number; height: number }) => void;
  /** 正在编辑文字的元素；null 表示没在编辑。双击与回车 / F2 都从这里进。 */
  editingId: string | null;
  onEditingChange: (id: string | null) => void;
  /** 「打字即编辑」：刚敲的那一下字符。编辑框打开时用它替换原文、光标落在末尾（不是全选）。 */
  editPrefill?: string | null;
  session: EditorSession;
  tool: Tool;
  onToolChange: (tool: Tool) => void;
  /** 连接线工具接下来画的是不是自由曲线（「开始」选项卡的「自由曲线」开关）。 */
  freehandConnector: boolean;
  /** 从符号库拖了一个符号、在视口里松开：给出拖动载荷与松开处的页面坐标。不走手势协议，是一次性的插入。
   *  第三个参数：松开处压着连接线、要把它接进线里（按住 Alt / Shift 松开为 false）。 */
  onSymbolDrop?: (payload: SymbolDragPayload, point: Point, onto?: boolean) => void;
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
  /** 推挤移动：拖动选区时把被新外框压到的其他元素沿重叠较小的轴推开。 */
  springMove?: boolean;
  /** 格式刷：已吸取样式的源元素；非空时画布换光标提示「点一下套用」。 */
  formatBrush: string | null;
  /** 色带右端的齿轮：打开「选项」对话框。 */
  onOpenSettings: () => void;
  /** 标尺单位（mm / cm / in / pt）：只是看图的习惯，状态在编辑器里（设计 → 页面设置的「单位」也能改）。 */
  rulerUnit: RulerUnit;
  onRulerUnitChange: (unit: RulerUnit) => void;
  onManageGuides: () => void;
  /** 正在裁剪的图片（裁剪模式）：画裁剪手柄，画布上只认拖手柄；Enter / Esc 由编辑器收尾。 */
  cropId?: string | null;
  /** 油漆桶的填充色：上次用过的填充，没用过取当前主题的第一个填充色。 */
  bucketFillColor?: string;
}

/** 画布：标尺 + 工作区 + 页面（场景 SVG）+ 滚动条 + 取色色带 + 右键菜单。 */
export function CanvasStage({
  onSurfaceStatus,
  zoom,
  pan,
  onPanChange,
  onZoomAt,
  view,
  onResumeFlow,
  onViewportChange,
  editingId,
  onEditingChange,
  editPrefill,
  session,
  tool,
  onToolChange,
  freehandConnector,
  onSymbolDrop,
  drawTool,
  connectorKind,
  avoidObstacles,
  repeatTool,
  nestedPick,
  springMove = false,
  formatBrush,
  onOpenSettings,
  rulerUnit,
  onRulerUnitChange,
  onManageGuides,
  cropId = null,
  bucketFillColor = "",
}: CanvasStageProps) {
  const { t } = useTranslation();
  // 隐藏参考线不影响图形之间的粘附。
  const snap = view.snap;
  /** 功能区 / 状态栏共用的那套动作：右键菜单里的剪贴板、排列、显示开关都走它。 */
  const { open: openAi } = useContext(AiContext);
  const actions = useEditorActions();
  /** 快捷键提示里的主修饰键（⌘ / Ctrl）。 */
  const mod = useModifier();
  // 拖文件进画布与功能区插入走同一个动作
  const { insertImage } = actions;
  // 工程文件拖进窗口时经它打开（打开 / 保存那一套在 components/Projects）
  const projects = useContext(ProjectContext);

  const [size, setSize] = useState({ width: 0, height: 0 });
  /** 悬浮中的图形：给它显示四向快速添加箭头。 */
  const [hovered, setHovered] = useState<string | null>(null);
  // 快速添加在离开图形后的活动带内保留。对齐提示只在实际命中图形时显示。
  const [guideTarget, setGuideTarget] = useState<string | null>(null);
  const viewportRef = useRef<HTMLDivElement>(null);
  const svgRef = useRef<SVGSVGElement>(null);
  /** 网格线图案的 id：同一文档里可能同时挂着不止一个画布（比如测试），要各自唯一。 */
  const gridId = useId();
  const drag = useRef<Drag>({ kind: "idle" });
  /** 按住空格：拖画布 = 平移视口。 */
  const [spaceHeld, setSpaceHeld] = useState(false);
  /** 绘图 / 文本工具的橡皮筋（文档坐标）；没在拖时为 null。 */
  const [rubber, setRubber] = useState<RubberBand | null>(null);
  /** 橡皮擦划的路径与命中的元素（预览：被划中的描红）；不在划时路径为空。 */
  const [erase, setErase] = useState<{ path: Point[]; hits: string[] }>({ path: [], hits: [] });
  const eraseSeq = useRef(0);
  /** 橡皮擦预览已经查过路径的前几个点、有没有请求在途、是否还欠一次查询、按帧合并的句柄。 */
  const eraseSent = useRef(0);
  const eraseInFlight = useRef(false);
  const eraseQueued = useRef(false);
  const eraseFrame = useRef(0);
  /** 上一次用绘图 / 文本工具落下东西的时刻（`Date.now()`），给双击识别当冷却。 */
  const placedAt = useRef(0);
  const [gestureAlt, setGestureAlt] = useState(false);
  const [measuring, setMeasuring] = useState<GestureKind["kind"] | null>(null);
  const [panning, setPanning] = useState(false);
  const [pressedOnCanvas, setPressedOnCanvas] = useState(false);
  /** 上一采样的指针位置和实际偏移。碰到边界后反向拖动不必走回超出的距离。 */
  const panDrag = useRef<{ x: number; y: number; pan: Pan } | null>(null);
  /** 最近一次按下落在元素 / 空白画布上的目标：双击靠它识别元素（见 `onDoubleClick`）。 */
  const pressTarget = useRef<EventTarget | null>(null);
  /** 按在选中元素或总框边缘时记录下方图元，松开时没拖动才拾取它（见 `releaseClick`）。 */
  const pressInSelection = useRef<{ id: string; x: number; y: number } | null>(null);
  /** 最近一次按下的序号：等引擎往返的路上被新的按下 / 窗口失焦打断，旧流程就作废。 */
  const pressSeq = useRef(0);
  // 首次选择不等待。仅延后已选对象的再次单击，给原生 dblclick 让路。
  const [connectionId, setConnectionId] = useState<string | null>(null);
  const repeatTimer = useRef<number | undefined>(undefined);
  // 首次拾取会换场景，映射单击须等拾取完成再核对目标，不能由这次换场景取消。
  const clickTimer = useRef<number | undefined>(undefined);
  const clickEpoch = useRef(0);
  const latestScene = useRef(session.scene);
  const doubled = useRef(false);
  const cycled = useRef<{ scene: SceneDto; at: Point } | null>(null);
  const quickPress = useRef<{
    pointerId: number;
    button: Element;
    source: string;
    side: number;
    forceNew: boolean;
  } | null>(null);
  const cancelRepeat = useCallback((event?: Event) => {
    if (quickPress.current && event instanceof KeyboardEvent && event.key === "Escape") {
      event.preventDefault();
    }
    quickPress.current = null;
    clickEpoch.current++;
    window.clearTimeout(clickTimer.current);
    window.clearTimeout(repeatTimer.current);
    repeatTimer.current = undefined;
  }, []);
  useLayoutEffect(() => {
    window.addEventListener("pointerdown", cancelRepeat, true);
    window.addEventListener("keydown", cancelRepeat, true);
    window.addEventListener("blur", cancelRepeat);
    return () => {
      cancelRepeat();
      window.removeEventListener("pointerdown", cancelRepeat, true);
      window.removeEventListener("keydown", cancelRepeat, true);
      window.removeEventListener("blur", cancelRepeat);
    };
  }, [cancelRepeat]);
  useLayoutEffect(() => {
    if (
      repeatTimer.current !== undefined ||
      tool !== "select" ||
      editingId ||
      latestScene.current?.page.id !== session.scene?.page.id
    )
      cancelRepeat();
    latestScene.current = session.scene;
    if (cycled.current?.scene !== session.scene || tool !== "select" || editingId)
      cycled.current = null;
  }, [cancelRepeat, session.scene, tool, editingId]);
  const engineHit = useRef(false);
  const reportSurface = useCallback(
    (status: SurfaceStatus, useEngineHit: boolean) => {
      engineHit.current = useEngineHit;
      onSurfaceStatus?.(status);
    },
    [onSurfaceStatus],
  );
  // 图形命中等引擎返回。只缓存最新移动和松开，保留原始按下序号。
  type PressQueue = {
    keys?: Pick<PointerSample, "shift" | "alt">;
    move?: ReactPointerEvent<HTMLDivElement>;
    up?: ReactPointerEvent<HTMLDivElement>;
  };
  const pressQueue = useRef<PressQueue | null>(null);
  const pressHit = useRef<Promise<string | null> | null>(null);
  const hoverSeq = useRef(0);
  const hoverFrame = useRef<number | null>(null);
  /** 最近一次右键按下：记下按下点（挪出拖动阈值再松开不弹）、按下的目标（之后的 contextmenu 目标
   *  可能是捕获了指针的视口本身）和按下时发起的拾取。 */
  const rightPress = useRef<RightPress | null>(null);
  /** contextmenu 来的时候右键还按着：先挂起，等松开（见 `onContextMenu`）。 */
  const pendingMenu = useRef<{
    target: EventTarget;
    picked: Promise<SceneDto | null> | null;
  } | null>(null);
  /** 打开着的右键菜单：`scene` 是开菜单那一刻的场景（右键按下可能刚改过选择集）。 */
  const [menu, setMenu] = useState<OpenMenu | null>(null);
  const closeMenu = useCallback(() => setMenu(null), []);

  // 标尺单位的状态在编辑器里（标尺左上角的小方格与设计 → 页面设置的「单位」共用同一份）
  const unitMenu = useContextMenuAnchor();
  const unitButton = useRef<HTMLButtonElement>(null);
  /** 最后已知的指针位置（文档坐标 + 修饰键）：拖动被窗口失焦打断时按它收尾。 */
  const lastPointer = useRef<{ x: number; y: number; mods: GestureModifiers }>({
    x: 0,
    y: 0,
    mods: { shift: false, alt: false, snap: true },
  });
  /** 拾取 + 开拖还没完成就到了的松开：开拖一完成立刻按它收尾（见 `onPointerDown`）。 */
  const releasedEarly = useRef<PointerSample | null>(null);
  const startingMove = useRef<PointerSample | null>(null);
  const clearPendingInput = useCallback(() => {
    pressSeq.current++;
    hoverSeq.current++;
    pressQueue.current = null;
    pressHit.current = null;
    pressTarget.current = null;
    quickPress.current = null;
    cycled.current = null;
    rightPress.current = null;
    pendingMenu.current = null;
    releasedEarly.current = null;
    pressInSelection.current = null;
    if (hoverFrame.current !== null) cancelAnimationFrame(hoverFrame.current);
    hoverFrame.current = null;
  }, []);
  const activePageId = session.scene?.page.id;
  // 双击参数工具时，第一下不能留下默认图形。连续在不同位置落图仍按次处理。
  const placement = useRef<{ timer: number; x: number; y: number; commit: () => void } | null>(
    null,
  );
  const cancelPlacement = useCallback(() => {
    if (placement.current) window.clearTimeout(placement.current.timer);
    placement.current = null;
  }, []);
  useLayoutEffect(() => {
    if (
      !activePageId ||
      tool !== "draw" ||
      (drawTool !== "pentagon" && drawTool !== "star5" && drawTool !== "spiral")
    )
      return;
    const interrupt = (e: PointerEvent) => {
      const first = placement.current;
      if (!first) return;
      cancelPlacement();
      if (
        e.button === 0 &&
        e.target instanceof Node &&
        viewportRef.current?.contains(e.target) &&
        Math.hypot(first.x - e.clientX, first.y - e.clientY) > DRAG_THRESHOLD
      )
        first.commit();
    };
    window.addEventListener("pointerdown", interrupt, true);
    window.addEventListener("keydown", cancelPlacement, true);
    window.addEventListener("blur", cancelPlacement);
    return () => {
      cancelPlacement();
      window.removeEventListener("pointerdown", interrupt, true);
      window.removeEventListener("keydown", cancelPlacement, true);
      window.removeEventListener("blur", cancelPlacement);
    };
  }, [activePageId, tool, drawTool, cancelPlacement]);
  useLayoutEffect(() => {
    if (activePageId) return clearPendingInput;
  }, [activePageId, clearPendingInput]);
  /** 取走早到的松开（取过即清）。经函数读，免得被同一流程里的赋值收窄成 null。 */
  const takeEarlyRelease = () => {
    const release = releasedEarly.current;
    releasedEarly.current = null;
    return release;
  };
  /** 拖动即时预览：引擎的场景要等一次往返，先给被拖的元素组打 translate，场景回来后再校正。
   *  只做位移，几何仍全在 Rust。只有不受约束的帧敢抢先（见 `paintPreview`）。 */
  const [moveBase, setMoveBase] = useState<SceneDto | null>(null);
  const previewIds = useRef<string[]>([]);
  const previewLimits = useRef<Bounds>();
  // 视口捕获指针后 event.target 一直是视口，实际落点要重新命中 DOM。
  const libraryTarget = useRef<HTMLElement | null>(null);
  const markLibrary = useCallback((target: HTMLElement | null) => {
    if (libraryTarget.current === target) return;
    libraryTarget.current?.removeAttribute("data-receiving");
    if (target) target.dataset.receiving = "true";
    libraryTarget.current = target;
  }, []);
  const libraryAt = ({ clientX, clientY }: PointerSample) =>
    document.elementFromPoint?.(clientX, clientY)?.closest<HTMLElement>("[data-symbol-target]") ??
    null;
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
    hideRulerGuides: !view.guides && !!session.scene?.page.ruler_guides?.length,
  });

  // 会话里身份稳定的两个函数（预览与收尾的回调靠它们保持引用稳定）
  const { done: gestureDone, appliedGesturePoint, cancel: cancelMovement } = session;

  const clearPreview = useCallback(() => {
    markLibrary(null);
    previewIds.current = [];
    previewLimits.current = undefined;
    pointerDoc.current = null;
    previewable.current = false;
    for (const node of svgRef.current?.querySelectorAll<SVGGElement>("g[data-element-id]") ?? [])
      node.style.removeProperty("transform");
  }, [markLibrary]);

  /** 重画拖动预览：采样与最近应用的帧都不受约束，才按「指针领先已应用位置多少」给元素组位移，
   *  否则归零、只跟引擎帧——锁轴 / 吸附之后的落点本地推不出来，抢先画只会把元素带到引擎不会给的位置。 */
  const paintPreview = useCallback(() => {
    const applied = appliedGesturePoint();
    const pointer = pointerDoc.current;
    // 引擎给的是指针的可达范围。当前帧与在途帧都应用它，越界后回拉时不会跳动。
    const limits = previewLimits.current;
    const offset = (next: number, base: number, min?: number, max?: number) => {
      if (min === undefined || max === undefined) return next - base;
      const bounded = (value: number) => Math.min(max, Math.max(min, value));
      return bounded(next) - bounded(base);
    };
    const lead =
      applied?.free && previewable.current && pointer
        ? {
            x: offset(pointer.x, applied.x, limits?.min_x, limits?.max_x),
            y: offset(pointer.y, applied.y, limits?.min_y, limits?.max_y),
          }
        : { x: 0, y: 0 };
    const transform = lead.x === 0 && lead.y === 0 ? "none" : `translate(${lead.x}px, ${lead.y}px)`;
    const preview = svgRef.current?.querySelector<SVGGElement>("[data-move-preview]");
    if (preview) {
      preview.style.setProperty("transform", transform);
      return;
    }
    if (engineHit.current) return;
    const ids = previewIds.current;
    if (ids.length === 1) {
      const node = svgRef.current?.querySelector<SVGGElement>(`g[data-element-id="${ids[0]}"]`);
      node?.style.setProperty("transform", transform);
    } else if (ids.length) {
      const moving = new Set(ids);
      for (const node of svgRef.current?.querySelectorAll<SVGGElement>("g[data-element-id]") ??
        []) {
        if (moving.has(node.dataset.elementId ?? ""))
          node.style.setProperty("transform", transform);
      }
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
  const scale = Math.max(1, scene?.page.setup?.scale ?? 1);
  const step = gridSpacing(view, rulerUnit, zoom, scale);

  // 场景更新：手势已不在进行中（收尾，或 Esc 在指针流程之外取消）就复位拖动状态、停掉边缘自动平移、
  // 清掉预览，之后的移动 / 抬起不再往引擎送手势帧；仍在进行就按「指针 − 已应用位置」重画预览
  useLayoutEffect(() => {
    if (appliedGesturePoint() === null) {
      if (drag.current.kind === "gesture") drag.current = { kind: "idle" };
      stopAutoPan();
      clearPreview();
      return;
    }
    if (!moveBase && previewIds.current.length === 0) return;
    // 被拖的元素没了（删除 / 撤销）：不再给它打预览
    previewIds.current = previewIds.current.filter((id) => scene && sceneItem(scene.items, id));
    paintPreview();
  }, [scene, moveBase, appliedGesturePoint, clearPreview, paintPreview, stopAutoPan]);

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

  // 停在吸附点时没有 pointermove。按键变化也要把同一位置交回引擎，覆盖仍在等待拾取的采样。
  const moveGesture = session.move;
  useEffect(() => {
    const refresh = (event: KeyboardEvent) => {
      if (event.repeat || (event.key !== "Shift" && event.key !== "Alt")) return;
      const keys = { shift: event.shiftKey, alt: event.altKey };
      const queued = pressQueue.current;
      if (queued) {
        if (queued.move && !queued.up) queued.keys = keys;
        return;
      }
      if (drag.current.kind === "starting" && startingMove.current && !releasedEarly.current) {
        startingMove.current = { ...startingMove.current, ...keys };
        return;
      }
      if (drag.current.kind !== "gesture" || libraryTarget.current) return;
      event.preventDefault();
      const last = lastPointer.current;
      if (last.mods.shift === keys.shift && last.mods.alt === keys.alt) return;
      const mods = { ...last.mods, ...keys };
      last.mods = mods;
      setGestureAlt(mods.alt);
      if (autoPan.current) autoPan.current.mods = mods;
      previewable.current = unconstrained(mods);
      paintPreview();
      moveGesture(last.x, last.y, zoom, mods);
    };
    window.addEventListener("keydown", refresh, true);
    window.addEventListener("keyup", refresh, true);
    return () => {
      window.removeEventListener("keydown", refresh, true);
      window.removeEventListener("keyup", refresh, true);
    };
  }, [moveGesture, paintPreview, zoom]);

  useWheelPan(
    viewportRef,
    panRef,
    size,
    zoom,
    scene?.page,
    onPanChange,
    onZoomAt,
    () => drag.current.kind !== "idle" || !!pressQueue.current,
  );

  // 拖动途中窗口失焦 / 页面被切到后台（Cmd+Tab、切桌面）：抬起事件再也等不到。按最后已知的
  // 指针位置把手势收掉，免得它悬在引擎里、拖动预览的位移留在元素上；还没拖起来的按下作废。
  useEffect(() => {
    const interrupt = () => {
      const current = drag.current;
      drag.current = { kind: "idle" };
      pressSeq.current += 1;
      pressQueue.current = null;
      releasedEarly.current = null;
      pressInSelection.current = null;
      panDrag.current = null;
      setPanning(false);
      setPressedOnCanvas(false);
      setRubber(null);
      stopAutoPan();
      if (current.kind === "starting" && appliedGesturePoint()) {
        void cancelMovement(zoom);
        return;
      }
      if (current.kind !== "gesture") return;
      if (libraryTarget.current) {
        onPanChange(current.originPan);
        markLibrary(null);
        void cancelMovement(zoom);
        return;
      }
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
  }, [
    finish,
    stopAutoPan,
    cancelMovement,
    markLibrary,
    zoom,
    onPanChange,
    appliedGesturePoint,
    releasedEarly,
  ]);

  /** 画到一半作废：橡皮筋收掉，松手时不再落图形 / 文本框。 */
  const cancelDrawing = useCallback(() => {
    drag.current = { kind: "idle" };
    setRubber(null);
  }, []);
  // 画到一半工具被切走（拖动中按 Esc 退出工具、功能区换了别的工具）：这一下作废。
  // 还在绘图 / 文本工具上就不算切走（刚挂载、重复模式下重选同一个工具）
  useEffect(() => {
    if (drag.current.kind === "erase" && tool !== "eraser") {
      drag.current = { kind: "idle" };
      eraseSeq.current++;
      eraseSent.current = 0;
      eraseQueued.current = false;
      setErase({ path: [], hits: [] });
    }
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
    loadScene(zoom, true);
  }, [zoom, scene, loadScene]);

  // 页面尺寸以场景为准（页面可以改大小）；场景还没到时用默认的 A4 横向垫底
  const page: PageSize = scene?.page ?? PAGE;
  // 页面左上角：居中位置减去平移偏移（限制在能滚到的范围内）；标尺、文字编辑层、滚动条都按它算
  const home = pageOrigin(size.width, size.height, zoom, page);
  const { origin, reach } = pagePlacement(size.width, size.height, zoom, page, pan);
  /** 滚动条的位置（0–1）→ 平移偏移：偏移 = 位置 × 可滚范围 − 可滚范围的一半。 */
  const panFor = (axis: "x" | "y", fraction: number) => ({
    ...pan,
    [axis]: fraction * 2 * reach[axis] - reach[axis],
  });

  /** 指针事件 → 文档坐标（页面左上角为原点；页面外的灰色工作区给出负坐标或超页坐标）。 */
  const toDoc = (event: { clientX: number; clientY: number }) => {
    const rect = svgRef.current?.getBoundingClientRect();
    if (!rect) return { x: 0, y: 0 };
    return { x: (event.clientX - rect.left) / zoom, y: (event.clientY - rect.top) / zoom };
  };

  // 原先的命中取自旧视口。滚动、缩放或换页后，不能让迟到的 GPU 拾取恢复悬停。
  const focusId = scene?.selection?.ids.length === 1 ? scene.selection.ids[0] : null;
  const hoverView = useRef({
    x: origin.x,
    y: origin.y,
    zoom,
    items: scene?.items,
    page: activePageId,
  });
  useLayoutEffect(() => {
    const previous = hoverView.current;
    const sameView =
      previous.x === origin.x &&
      previous.y === origin.y &&
      previous.zoom === zoom &&
      previous.page === activePageId;
    if (sameView && previous.items === scene?.items) return;
    hoverView.current = { x: origin.x, y: origin.y, zoom, items: scene?.items, page: activePageId };
    hoverSeq.current++;
    setGuideTarget(null);
    // 拾取也可能换掉整个渲染列表。图形没动时保留指针命中，避免静止单击后方向按钮闪退。
    setHovered((id) => {
      if (!sameView || !id || id !== focusId || scene?.gesture_token || !previous.items || !scene)
        return null;
      const before = sceneItem(previous.items, id);
      const after = sceneItem(scene.items, id);
      return before &&
        after &&
        before.x === after.x &&
        before.y === after.y &&
        before.width === after.width &&
        before.height === after.height &&
        before.rotation === after.rotation
        ? id
        : null;
    });
  }, [origin.x, origin.y, zoom, activePageId, scene, focusId]);
  const hoveredItem = scene && hovered ? sceneItem(scene.items, hovered) : undefined;
  const editedItem = scene && editingId ? sceneItem(scene.items, editingId) : undefined;
  // 被编辑的元素没了（删除 / 撤销）：编辑态自然结束
  const editing = editedItem ? editingId : null;
  const rulerGuides = useRulerGuides(
    scene?.page,
    viewportRef,
    toDoc,
    (action) => void session.page(action, zoom),
    () => actions.setView({ guides: true }),
    view.guides,
    tool === "select" && !spaceHeld && !editing && !view.background,
    zoom,
    rulerUnit,
  );
  const focus = scene && focusId ? sceneItem(scene.items, focusId) : undefined;
  const connecting =
    !!connectionId &&
    focusId === connectionId &&
    tool === "select" &&
    !editing &&
    !scene?.gesture_token;
  if (connectionId && !connecting) setConnectionId(null);
  const pathTool = isPathTool(tool);
  const frameTool = tool === "textFrame" || tool === "shapeText" || tool === "textAdjust";
  // 小图形不能让悬停热区盖住自身。主动拉线和选中后的外置手柄不受影响。
  const multi = (scene?.selection?.ids.length ?? 0) > 1;
  const directPick =
    tool === "select" &&
    hoveredItem &&
    (multi || hoveredItem.timeline_field || !roomForHoverPorts(hoveredItem, zoom));
  const quickTarget = connecting ? focus : directPick ? undefined : hoveredItem;
  const quickMetrics = quickAddMetrics(quickTarget?.id === focusId ? 1 : zoom / ACTUAL_SIZE);
  // 选中对象的胶点已在场景内。悬停只取当前目标，旧请求晚到不能覆盖新目标。
  const glueOwner =
    view.quickLink &&
    !hoveredItem?.locked &&
    !hoveredItem?.protection?.connect &&
    !directPick &&
    !editing &&
    !connecting &&
    !scene?.gesture_token &&
    !frameTool &&
    !pathTool &&
    tool !== "ports" &&
    hovered !== focusId
      ? hovered
      : null;
  const original =
    moveBase &&
    session.inGesture() &&
    scene?.page.id === moveBase.page.id &&
    (!moveBase.gesture_token || scene.gesture_token === moveBase.gesture_token)
      ? moveBase
      : null;
  if (moveBase && !original) setMoveBase(null);
  const paper = scene?.paper_preview;
  const windowBounds = paintWindow(size.width, size.height, zoom, origin);
  const frame = usePaintFrame(
    original?.items ?? scene?.items,
    windowBounds,
    original?.selection?.ids ?? scene?.selection?.ids,
    zoom,
    editing,
    hovered,
    scene?.gesture_token ? focusId : null,
    view.noteDisplay,
    view.background,
  );
  const frameTarget = frameTool ? focus : undefined;
  const enterFrame = (id: string) => {
    if (!repeatTool && tool !== "textAdjust")
      onToolChange(tool === "textFrame" ? "textAdjust" : "select");
    onEditingChange(id);
  };
  const selectedConnector = focus?.kind === "connector" ? focus : undefined;
  /** 裁剪模式里的那张图片：项还在、还是图片才画裁剪手柄（换页 / 删掉就自动不画）。 */
  const cropItem = cropId
    ? scene?.items.find((item) => item.id === cropId && item.kind === "image")
    : undefined;

  /** 色带的作用对象：选区里有图形 / 文本框才能设填充，只有连接线时只能改线条色。 */
  const selection = selectionCaps(scene);
  const chosen = selection.items;
  const colors = styleCaps(selection);
  const colorTargets: ColorTargets = {
    fills: colors.fill,
    lines: colors.line,
    text: chosen.some((item) => allowsStyle(item, selection.count, "text")),
    empty: !selection.count,
  };
  /** 色带选色：文字色走文字样式；填充 / 线条在同一次请求里改掉（同一步撤销）。 */
  const applyBandColor = (color: string, intent: ColorScope) => {
    if (intent === "text") {
      actions.setTextStyle(textStylePatch({ color }));
      return;
    }
    actions.setStyle(
      styleChange({
        ...(intent === "line" ? {} : { fill: solidFill(color) }),
        ...(intent === "fill" ? {} : { stroke: strokePatch({ color }) }),
      }),
    );
  };

  /** 右键菜单的项：按开菜单那一刻的场景建——图形上的作用于选择集，空白处的列出工具 / 粘贴 / 显示开关。 */
  const canPaste = !!menu && pasteCaps(scene, canReadSystemClipboard()).paste;
  const menuItems = useMemo<ContextMenuEntry[]>(() => {
    if (!menu) return [];
    if (menu.kind === "element")
      return buildElementMenu({
        scene: menu.scene,
        canPaste,
        at: menu.at,
        mod,
        t,
        actions: { ...actions, openAi },
      });
    return buildCanvasMenu({
      scene,
      view,
      autoExpand: scene?.page.auto_expand ?? false,
      canPaste,
      hasContent: scene?.content_bounds != null,
      at: menu.at,
      mod,
      t,
      // 只读查看：自动扩展 / 适应到绘图 / 分散重叠置灰
      readOnly: scene?.read_only === true,
      actions: {
        setTool: onToolChange,
        clipboard: actions.clipboard,
        pasteAt: actions.pasteAt,
        openPasteSpecial: actions.openPasteSpecial,
        selectAll: actions.selectAll,
        openSelectByKind: actions.openSelectByKind,
        selectByKind: actions.selectByKind,
        setView: actions.setView,
        page: actions.page,
        recenterView: actions.recenterView,
        arrange: actions.arrange,
      },
    });
  }, [menu, canPaste, mod, t, actions, view, scene, onToolChange, openAi]);

  /** 工具态「连接线」的起点：压在图形 / 文本上就钉到它的自动端口，否则是自由点。 */
  /** 工具态「连接线」的起点：压在图形 / 文本 / 图片上就钉到它的自动端口，否则是自由点。 */
  const freeStart = (target: EventTarget | null, point: Point, id: string | null): Endpoint => {
    if (target instanceof Element) {
      const index = dataAttr(target, "data-glue");
      const source = dataAttr(target, "data-for") ?? focusId;
      if (index !== null && source)
        return { kind: "port", element_id: source, port: { kind: "index", index: Number(index) } };
    }
    const kind = id ? scene?.items.find((item) => item.id === id)?.kind : undefined;
    return id && (kind === "shape" || kind === "text" || kind === "image")
      ? { kind: "port", element_id: id, port: { kind: "auto" } }
      : { kind: "free", point };
  };
  /** 省略线型会取应用设置。默认值不是直角时，手动选择直角也必须显式传递。 */
  const connectGesture = (start: Endpoint): GestureKind => ({
    kind: "connect",
    start,
    ...(!freehandConnector &&
    (connectorKind !== "orthogonal" ||
      (scene?.connector_defaults?.kind ?? "orthogonal") !== "orthogonal")
      ? { connector: connectorKind }
      : {}),
    ...(!avoidObstacles ? { avoid: false } : {}),
    // 「自由曲线」开关开着：这一笔画的是自由曲线（引擎采样指针轨迹）
    ...(freehandConnector ? { freehand: true } : {}),
  });
  /** 线条工具的手势：两头没有箭头的直线，不钉到图形上。 */
  const lineGesture = (point: Point): GestureKind => ({
    kind: "connect",
    start: { kind: "free", point },
    connector: drawTool === "bezier" ? "bezier" : "straight",
    ...(drawTool === "pencil" ? { freehand: true } : {}),
    plain: true,
    ...(!avoidObstacles ? { avoid: false } : {}),
  });
  const pick = (x: number, y: number, additive: boolean) =>
    session.pick(x, y, zoom, additive, nestedPick);
  /** 用绘图工具落一个图形：`exact` 让引擎就按给定矩形落、不找空位。会话的插入没有这两个开关，
   *  同样是直接发命令再重取场景。 */
  /** 橡皮擦的预览：这条路径划过哪些元素。按帧合并、在途只留一个请求，并且只发还没查过的尾段
   *  （带一个重叠点，连接段不漏）——引擎的 hits 对路径是无状态的，各段命中的并集就是整条路径的
   *  命中，松开时再按整条路径兜一次。迟到的回包按序号丢掉；查询失败不影响接着擦。
   *  回包之后要补查的那一下经 `eraseStep` 转一道，回调不引用自己。 */
  const eraseStep = useRef<() => void>(() => undefined);
  const requestEraseHits = useCallback(() => {
    const path = drag.current.kind === "erase" ? drag.current.path : [];
    if (path.length <= eraseSent.current) return;
    if (eraseInFlight.current) {
      eraseQueued.current = true;
      return;
    }
    eraseInFlight.current = true;
    const seq = eraseSeq.current;
    const tail = path.slice(Math.max(0, eraseSent.current - 1));
    const sent = path.length;
    eraserHits({ path: tail })
      .then((hits) => {
        if (eraseSeq.current !== seq) return;
        eraseSent.current = sent;
        setErase((current) => ({ ...current, hits: [...new Set([...current.hits, ...hits])] }));
      })
      .catch(() => undefined)
      .finally(() => {
        eraseInFlight.current = false;
        // 在途期间路径又长了：补查一次（回包之后才发，本身就是合过帧的）
        if (eraseQueued.current) {
          eraseQueued.current = false;
          requestAnimationFrame(() => eraseStep.current());
        }
      });
  }, []);
  useEffect(() => {
    eraseStep.current = requestEraseHits;
  }, [requestEraseHits]);
  /** 指针移动时只排队，一帧最多查一次。 */
  const scheduleEraseHits = useCallback(() => {
    if (eraseFrame.current) return;
    eraseFrame.current = requestAnimationFrame(() => {
      eraseFrame.current = 0;
      eraseStep.current();
    });
  }, []);
  /** 橡皮擦松开：先按整条路径查命中的元素，选中它们再删除（选区不是撤销步，删除是一步）。 */
  const finishErase = async (path: Point[]) => {
    // 只读查看：连选区都不动（与「删除」在只读下连选择集也不动一致），别擦出一堆选中的元素
    if (scene?.read_only) return;
    let hits: string[] = [];
    try {
      hits = await eraserHits({ path });
    } catch {
      return;
    }
    if (!hits.length) return;
    const picked = await session.select(hits, zoom);
    if (!picked) return;
    await session.remove(zoom);
  };
  /** 油漆桶：点在封闭面里就落一块同形多边形（引擎找面、算轮廓），没面静默。 */
  const placeBucket = async (point: Point) => {
    try {
      await bucketFill({ x: point.x, y: point.y, fill: bucketFillColor, zoom });
    } catch {
      // 颜色不对、没有封闭面：静默
    }
    await session.loadScene(zoom);
  };
  const drawShape = async (
    shape: DrawingShape,
    x: number,
    y: number,
    width: number,
    height: number,
    square: boolean,
    within: Bounds | null = null,
  ) => {
    try {
      await insertShape({
        shape,
        x,
        y,
        width,
        height,
        zoom,
        within,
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
    const placed = () => {
      if (!repeatTool) onToolChange("select");
      placedAt.current = Date.now();
    };
    if (drawing.tool === "text") {
      placed();
      const vertical = actions.verticalTextActive;
      const size = vertical ? { width: TEXT_BOX.height, height: TEXT_BOX.width } : TEXT_BOX;
      const box = dragged
        ? {
            x: Math.min(drawing.press.x, point.x),
            y: Math.min(drawing.press.y, point.y),
            width: Math.max(1, Math.abs(dx)),
            height: Math.max(1, Math.abs(dy)),
          }
        : {
            x: drawing.press.x - size.width / 2,
            y: drawing.press.y - size.height / 2,
            ...size,
          };
      const next = await session.insertTextBox(box.x, box.y, box.width, box.height, zoom, {
        ...actions.textDefaults,
        ...(vertical && {
          style: textStylePatch({ ...actions.textDefaults?.style, writing_mode: "vertical_rl" }),
        }),
      });
      onEditingChange(next?.selection?.ids[0] ?? null);
      return;
    }
    const shape = drawing.shape ?? "rectangle";
    if (!dragged) {
      // 单击只传按下点，零位移让引擎读取默认尺寸，不依赖异步图库目录。
      const commit = () => {
        placement.current = null;
        placed();
        // 单击给出纸面范围，拖绘仍保留用户指定的两个角。
        const within =
          scene && !scene.page.auto_expand
            ? { min_x: 0, min_y: 0, max_x: scene.page.width, max_y: scene.page.height }
            : null;
        void drawShape(shape, drawing.press.x, drawing.press.y, 0, 0, false, within);
      };
      if (shape === "pentagon" || shape === "star5" || shape === "spiral") {
        placement.current = {
          x: event.clientX,
          y: event.clientY,
          commit,
          timer: window.setTimeout(commit, REPEAT_CLICK_MS),
        };
      } else commit();
      return;
    }
    // 拖出来的矩形：按下点 + 到当前指针的有向距离交给引擎；等比（Shift）的归一也在引擎里做
    placed();
    await drawShape(shape, drawing.press.x, drawing.press.y, dx, dy, event.shiftKey);
  };

  /** 松开处的页面坐标：与指针事件同一个换算（页面在视口里的位置取页面 SVG 的框）。 */
  const dropPoint = useCallback(
    (clientX: number, clientY: number): Point => {
      const rect = svgRef.current?.getBoundingClientRect();
      return rect
        ? { x: (clientX - rect.left) / zoom, y: (clientY - rect.top) / zoom }
        : { x: 0, y: 0 };
    },
    [zoom],
  );

  const libraryDrop = useLibraryDrop(
    zoom,
    activePageId,
    viewportRef,
    dropPoint,
    (item, at, onto) => {
      if ("role" in item)
        actions.arrange({ kind: "structure", action: { kind: "symbol", role: item.role, at } });
      else if ("insert" in item) item.insert(at);
      else onSymbolDrop?.(item, at, onto);
    },
  );
  // 拖经连接线：预览报出会接进哪条线，给它描一道粗的提示线头会从图形这里断开
  const splitTarget =
    scene && libraryDrop.ghost?.split ? sceneItem(scene.items, libraryDrop.ghost.split) : undefined;

  /**
   * 桌面端把文件拖进窗口：工程文件（.emage / draw.io）打开成文档；图片的路径逐个插到松开处（系统给的是物理像素，已换算成 CSS 像素）。
   * 松开处不在画布里（落在功能区这类地方）就插到可视区正中；两类都没有就不响应。
   * 导出的 SVG / PNG 里即使嵌着源数据也仍按图片插——要还原走「打开」。
   * 图片和工程文件一起拖进来：先把图片插完（场景重取完）再去开工程文件——开文档会把编辑器换到
   * 别的文档，图片那边回来时落点已经过期，会被拒收或静默丢弃。
   */
  const onNativeImageDrop = useCallback(
    async (paths: string[], client: { x: number; y: number }) => {
      const { projects: archives, rest } = splitDroppedPaths(paths);
      const openArchives = () => archives.forEach((path) => projects?.openPath(path));
      const picks: ImagePick[] = rest
        .filter((path) => isImageFile({ name: path, type: "" }))
        .map((path) => ({ kind: "path", path }));
      if (picks.length === 0) {
        openArchives();
        return;
      }
      const rect = viewportRef.current?.getBoundingClientRect();
      const inside =
        !!rect &&
        client.x >= rect.left &&
        client.x <= rect.right &&
        client.y >= rect.top &&
        client.y <= rect.bottom;
      await insertImage(picks, inside ? dropPoint(client.x, client.y) : undefined);
      openArchives();
    },
    [insertImage, dropPoint, projects],
  );
  useNativeImageDrop(onNativeImageDrop);

  // 指针事件挂在视口容器上而不是页面 SVG 上：页面外的灰色工作区同样能清空选择、拉出框选
  /** 拖入库时先还原文档，再用原选择集保存轮廓。 */
  const dropInLibrary = async (
    originPan: Point,
    seq: number,
    target: HTMLElement,
    canceled = false,
  ) => {
    markLibrary(null);
    stopAutoPan();
    pressInSelection.current = null;
    onPanChange(originPan);
    const restored = await session.cancel(zoom);
    if (!canceled && seq === pressSeq.current && canSaveSymbol(restored))
      actions.saveSelectionAsSymbol(target.dataset.library);
  };

  /** 待拖的按下真的拖起来了：开手势。开手势也要等引擎往返，点得快时松开会先到——
   *  那就一开完立刻按松开点收掉，不让手势悬在引擎里（悬着的手势会被之后迟到的收尾拿旧快照
   *  盖掉其间的修改）。 */
  const startGesture = async (pending: PendingDrag, current: PointerSample) => {
    // 按住裁剪手柄还没拖出阈值时按 Enter / Esc 退出了裁剪：这次拖动不再开一段会话
    // （引擎里那个裁剪会话已经收尾，再开会被拒收、或把还原掉的裁剪又拖回来）
    if (pending.gesture.kind === "crop" && pending.gesture.element !== cropId) {
      drag.current = { kind: "idle" };
      return;
    }
    const seq = pressSeq.current;
    startingMove.current = current;
    const moving = pending.gesture.kind === "move";
    const originPan = panRef.current;
    drag.current = { kind: "starting" };
    // 拖出副本：按下时按着 Ctrl / Cmd 在元素上。拖的是引擎新复制的元素，原元素不动——
    // 开拖的场景回来前谁也不打位移，回来后预览跟着被选中的副本走
    const copy = pending.copy && pending.gesture.kind === "move";
    // 普通移动只在落点层做即时位移，不能提前移走起手图形。
    const showOriginal =
      moving &&
      !copy &&
      pending.selection.some((id) => scene && sceneItem(scene.items, id)?.kind !== "connector");
    if (showOriginal && scene?.selection && scene.selection.ids === pending.selection) {
      setMoveBase(scene);
    }
    setGestureAlt(current.alt);
    setMeasuring(pending.gesture.kind);
    const gesture = pending.gesture;
    const bounded =
      gesture.kind === "move" || gesture.kind === "resize" || gesture.kind === "rotate";
    const target = bounded ? movementTarget(view, scene?.page.auto_expand) : undefined;
    // 起手请求还在路上时，首帧也不能越过内框。收到指针范围后再追上最新采样。
    if (moving && target !== undefined) previewable.current = false;
    const begun = await session.begin(
      bounded ? { ...gesture, target } : gesture,
      pending.press.x,
      pending.press.y,
      zoom,
      copy,
      pending.recognize === true,
      springMove && gesture.kind === "move",
    );
    if (pressSeq.current !== seq) return;
    if (!begun || !session.inGesture()) {
      drag.current = { kind: "idle" };
      takeEarlyRelease();
      clearPreview();
      return;
    }
    previewLimits.current = begun.selection?.move_pointer;
    if (moving && !showOriginal) previewIds.current = begun.selection?.ids ?? [];
    if (showOriginal) setMoveBase(begun);
    const released = takeEarlyRelease();
    current = startingMove.current ?? current;
    startingMove.current = null;
    const editAfter =
      pending.gesture.kind === "text_block" && pending.gesture.create
        ? pending.gesture.element
        : undefined;
    drag.current = released ? { kind: "idle" } : { kind: "gesture", moving, originPan, editAfter };
    if (moving) {
      const target = libraryAt(released ?? current);
      if (target) {
        if (released) await dropInLibrary(originPan, seq, target, released.canceled);
        else if (canSaveSymbol(begun)) markLibrary(target);
        return;
      }
    }
    const sample = released ?? current;
    const mods = modsOf(sample);
    const point = toDoc(sample);
    if (lastPointer.current.mods.alt !== mods.alt) setGestureAlt(mods.alt);
    lastPointer.current = { x: point.x, y: point.y, mods };
    pointerDoc.current = point;
    previewable.current = unconstrained(mods);
    if (released) {
      if (released.canceled) {
        await cancelMovement(zoom);
        return;
      }
      await finish(point, mods);
      if (editAfter && !released.canceled && seq === pressSeq.current) enterFrame(editAfter);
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

  const hit = (point: Point) =>
    sceneHit({ x: point.x, y: point.y, zoom, additive: false, nested: nestedPick });
  const onPointerDown = async (event: ReactPointerEvent<HTMLDivElement>) => {
    const target = event.target as Element;
    const viewport = event.currentTarget;
    setGuideTarget(null);
    hoverSeq.current++;
    pressQueue.current = null;
    pressHit.current = null;
    doubled.current = false;
    const epoch = clickEpoch.current;
    const localId = elementIdAt(target);
    // 轮选到底层后，上层仍挡着鼠标。原位继续按下时沿用引擎刚选中的对象。
    const previous = cycled.current;
    if (
      previous &&
      previous.scene === scene &&
      focusId &&
      tool === "select" &&
      event.button === 0 &&
      !editing &&
      !spaceHeld &&
      !additivePick(event) &&
      !onSelectionDecoration(target) &&
      !target.closest("[data-glue],[data-quick-add],[data-badge]")
    ) {
      const at = toDoc(event);
      if (Math.hypot(at.x - previous.at.x, at.y - previous.at.y) * zoom < DRAG_THRESHOLD) {
        pressHit.current = Promise.resolve(focusId);
        return dispatchPress(event, viewport, focusId, epoch);
      }
    }
    cycled.current = null;
    // Shift 加框前只查询命中。点空白时 selection_pick 会原样返回已有选区，无法区分命中与否。
    const checkBlank = event.shiftKey && !localId && scene?.selection && tool === "select";
    // 方向按钮可能覆盖邻接对象。加选时让引擎拾取下方图元，保留原有加减选和拖动复制。
    const throughQuick =
      tool === "select" && additivePick(event) && !!target.closest("[data-quick-add]");
    const throughBorder = tool === "select" && !!target.closest("[data-selection-border]");
    const queryCanvas =
      (engineHit.current || checkBlank) &&
      (tool === "select" || frameTool || tool === "ports" || tool === "connector") &&
      !onSelectionDecoration(target) &&
      !target.closest(
        "[data-glue],[data-quick-add],[data-port],[data-badge],[data-text-frame],[data-bend-handle],[data-route-owner]",
      );
    const query =
      event.button === 0 &&
      !spaceHeld &&
      !editing &&
      (throughQuick || throughBorder || queryCanvas);
    // SVG 拾取也要往返引擎。与原生画布共用队列，保留最后一次移动及随后的松开。
    const queuedPick =
      event.button === 0 &&
      !spaceHeld &&
      !editing &&
      tool === "select" &&
      !onSelectionDecoration(target) &&
      !target.closest("[data-glue],[data-quick-add],[data-badge]") &&
      !(localId && scene?.selection?.ids.includes(localId));
    if (!query && !queuedPick) return dispatchPress(event, viewport, localId, epoch);
    capturePointer(viewport, event.pointerId);
    pressTarget.current = target;
    const queue: PressQueue = {};
    pressQueue.current = queue;
    const token = ++pressSeq.current;
    try {
      const result = query ? hit(toDoc(event)) : null;
      pressHit.current = result;
      const id = result ? await result : localId;
      if (pressSeq.current !== token || pressQueue.current !== queue) return;
      await dispatchPress(event, viewport, id, epoch);
      if (pressQueue.current !== queue) return;
      pressQueue.current = null;
      if (queue.move) onPointerMove(queue.move, queue.keys);
      if (queue.up) onPointerUp(queue.up);
    } catch (error) {
      if (pressQueue.current === queue) {
        pressQueue.current = null;
        drag.current = { kind: "idle" };
      }
      console.error(error);
    }
  };

  const dispatchPress = async (
    event: ReactPointerEvent<HTMLDivElement>,
    viewport: HTMLDivElement,
    hitId: string | null,
    epoch: number,
  ) => {
    // 平移视口：按住空格拖、或按鼠标中键拖（优先于一切画布手势）
    if (event.button === 1 || (event.button === 0 && spaceHeld)) {
      event.preventDefault();
      capturePointer(viewport, event.pointerId);
      panDrag.current = { x: event.clientX, y: event.clientY, pan: panRef.current };
      drag.current = { kind: "pan" };
      stopAutoPan();
      setPanning(true);
      return;
    }
    if (!scene) return;
    const target = event.target as Element;
    if (event.button === 0 && !hitId && rulerGuides.press(event)) return;
    if (event.button === 0 && target.closest('[data-badge="attachment"]')) {
      const owner = contextElementId(target);
      if (owner) {
        event.preventDefault();
        actions.openAttachments(owner);
        return;
      }
    }
    const point = toDoc(event);
    if (tool === "laneDivider") {
      event.preventDefault();
      if (event.button === 0) {
        const result = await session.arrange(
          { kind: "lane", action: { kind: "divider", at: point } },
          zoom,
        );
        if (
          !result?.items.some(
            (item) => item.lane_divider && result.selection?.ids.includes(item.id),
          )
        )
          return;
      }
      onToolChange("select");
      return;
    }
    if (tool === "bucket" && event.button === 0) {
      event.preventDefault();
      void placeBucket(point);
      return;
    }
    if (tool === "eraser" && event.button === 0) {
      event.preventDefault();
      capturePointer(viewport, event.pointerId);
      drag.current = { kind: "erase", path: [point] };
      // 新的一笔：上一笔没回来的查询作废（按序号丢掉），尾段进度归零，按下那一点先查一次
      eraseSeq.current++;
      eraseInFlight.current = false;
      eraseSent.current = 0;
      eraseQueued.current = false;
      setErase({ path: [point], hits: [] });
      void requestEraseHits();
      return;
    }
    if (event.button === 2) {
      // 裁剪模式不弹右键菜单：按下的记录一并清掉，随后的 contextmenu 与松开都不会开菜单
      if (cropId) {
        rightPress.current = null;
        pendingMenu.current = null;
        return;
      }
      // 右键：先让选择集跟上指针下的元素（已在选择集里就不动——多选的右键菜单作用于整个选择集；
      // 空白处会清空选择）。菜单在随后的 contextmenu 里开，用的是这次拾取回来的场景
      const id = contextElementId(target);
      const settled =
        onSelectionDecoration(target) || (id !== null && (scene.selection?.ids ?? []).includes(id));
      const clearing = session.pendingClear();
      const seq = ++pressSeq.current;
      pendingMenu.current = null;
      rightPress.current = {
        clientX: event.clientX,
        clientY: event.clientY,
        target,
        dragged: false,
        picked: clearing
          ? clearing.then((next) =>
              next && seq === pressSeq.current && next.page.id === scene.page.id
                ? session.pick(point.x, point.y, zoom, false)
                : null,
            )
          : settled
            ? null
            : engineHit.current
              ? hit(point)
                  .then((owner) =>
                    owner && scene.selection?.ids.includes(owner)
                      ? scene
                      : session.pick(point.x, point.y, zoom, false),
                  )
                  .catch(() => null)
              : session.pick(point.x, point.y, zoom, false),
      };
      return;
    }
    if (event.button !== 0) return;
    // 新的按下接管指针流程：上一次手势若还留着边缘自动平移，一并停掉；
    // 上一轮右键留下的记录（按下、挂起的菜单）一并作废
    stopAutoPan();
    rightPress.current = null;
    pendingMenu.current = null;
    const additive = additivePick(event);
    const sample = sampleOf(event);
    const quickAdd = target.closest("[data-quick-add]");
    const quickSource = quickAdd?.getAttribute("data-for");
    setHovered(
      tool === "select" && !additive && !editing && !cropId ? (quickSource ?? hitId) : null,
    );
    // 最近一次按下的目标：双击靠它识别元素与手柄（见 `onDoubleClick`）
    pressTarget.current = target;
    pressInSelection.current = null;
    lastPointer.current = { x: point.x, y: point.y, mods: modsOf(sample) };
    const seq = ++pressSeq.current;
    // 双击也要认得这次按下，但不能穿透到线身平移或底下的节点。
    if (tool === "select" && target.closest("[data-protected-end]")) return;
    const pending = (
      gesture: GestureKind,
      selection: string[] = [],
      copy = false,
      item?: RenderItem,
      recognize = false,
    ) => {
      const mapped =
        item?.link_click &&
        (item.link || item.link_actions?.length) &&
        !item.locked &&
        !item.protection?.select &&
        gesture.kind === "move" &&
        tool === "select" &&
        epoch === clickEpoch.current &&
        !event.altKey &&
        !event.ctrlKey &&
        !event.metaKey &&
        !event.shiftKey
          ? { item, epoch }
          : undefined;
      drag.current = {
        kind: "pending",
        gesture,
        copy,
        mapped,
        press: point,
        selection,
        ...sample,
        ...(recognize ? { recognize: true } : {}),
      };
    };
    // 裁剪模式：只认裁剪手柄（拖的是裁剪区），别的按下都不管——免得边裁边改到别的元素
    if (cropId) {
      const cropHandle = dataAttr(target, "data-crop-handle");
      if (cropHandle) pending({ kind: "crop", element: cropId, handle: cropHandle as Handle });
      return;
    }
    /** 等引擎往返回来：被新的按下 / 窗口失焦打断，或者这期间已经松开——这次按下只是点了一下。 */
    const waitOver = () => {
      if (pressSeq.current !== seq) return true;
      if (takeEarlyRelease()) {
        drag.current = { kind: "idle" };
        return true;
      }
      return false;
    };

    if (pathTool) {
      if (tool !== "penTool") void pick(point.x, point.y, false);
      return;
    }
    if (frameTool) {
      if (editing) return;
      const frame = dataAttr(target, "data-text-frame");
      const id = frame ?? hitId;
      const item = scene.items.find((el) => el.id === id);
      if (!canFrame(item)) {
        if (!id) void pick(point.x, point.y, false);
        return;
      }
      if (tool === "textFrame" || (tool === "textAdjust" && frame)) {
        pending({
          kind: "text_block",
          element: item.id,
          create: tool === "textFrame",
          handle: dataAttr(target, "data-frame-handle") as Handle | null,
        });
        return;
      }
      const next = await pick(point.x, point.y, false);
      if (
        seq === pressSeq.current &&
        tool === "shapeText" &&
        next?.selection?.ids.includes(item.id)
      )
        enterFrame(item.id);
      return;
    }
    if (tool === "lasso") {
      pending({ kind: "lasso", nested: nestedPick });
      return;
    }
    const fold = target.closest("[data-fold]");
    if (fold && focusId && tool === "select") {
      event.preventDefault();
      await session.arrange(
        {
          kind: "set_branch_fold",
          source: focusId,
          upstream: fold.getAttribute("data-fold") === "up",
          folded: fold.getAttribute("data-folded") !== "true",
        },
        zoom,
      );
      return;
    }
    // 按下只记录按钮，松手仍在同一按钮上才真正插入。
    if (quickAdd && !additive) {
      if (quickSource) {
        capturePointer(viewport, event.pointerId);
        quickPress.current = {
          pointerId: event.pointerId,
          button: quickAdd,
          source: quickSource,
          side: Number(quickAdd.getAttribute("data-quick-add")),
          // 按住 Alt：外侧已有图形也一定新建
          forceNew: event.altKey,
        };
      }
      return;
    }

    // Cmd / Ctrl + 点击带链接的元素：打开链接（不改选择集）。识别元素按按下时的目标——
    // 视口捕获指针后，随后的 click / dblclick 目标是视口本身。
    if ((event.metaKey || event.ctrlKey) && tool === "select") {
      const linkedId = hitId;
      const linked = linkedId
        ? scene.items.find((candidate) => candidate.id === linkedId)
        : undefined;
      if (linked?.link || linked?.link_actions?.length) {
        event.preventDefault();
        actions.openLink(linked.link ?? "", linked.link_actions);
        return;
      }
    }

    capturePointer(viewport, event.pointerId);

    const tableGroup = dataAttr(target, "data-table-move");
    if (tableGroup && tool === "select") {
      const ids = scene.items
        .filter((i) => i.group_id === tableGroup && i.table_cell)
        .map((i) => i.id);
      drag.current = { kind: "starting" };
      const table = await session.select(ids, zoom, true);
      if (waitOver()) return;
      if (!table?.selection || table.selection.ids.length !== ids.length) {
        drag.current = { kind: "idle" };
        return;
      }
      pending({ kind: "move" }, table.selection.ids);
      return;
    }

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
    if (tool === "draw" && drawTool !== "line" && drawTool !== "bezier" && drawTool !== "pencil") {
      const symbol =
        drawTool === "rectangle" || drawTool === "ellipse"
          ? undefined
          : actions.symbols
              .find((group) => group.category === "basic")
              ?.symbols.find((item) => item.id === drawTool);
      drag.current = {
        kind: "drawing",
        tool: "draw",
        shape: drawTool,
        symbol,
        press: point,
        ...sample,
      };
      return;
    }
    if (tool === "draw" || tool === "connector") {
      pending(
        tool === "draw" ? lineGesture(point) : connectGesture(freeStart(target, point, hitId)),
        [],
        false,
        undefined,
        tool === "draw" && drawTool === "pencil" && actions.sketchRecognize,
      );
      return;
    }
    if (tool === "text") {
      // 正在输入时点画布只是结束这次输入（失焦提交）：重复模式下也不在同一下里接着放新框
      if (editing) return;
      drag.current = { kind: "drawing", tool: "text", press: point, ...sample };
      return;
    }
    // 连接点工具：压在标记上拖动（Alt 是删除）；压在图形上就在按下处加一个连接点；
    // 文本框 / 连接线 / 空白处不动——工具是「开着用」的，点空白不退出（Esc 退出）
    if (tool === "ports") {
      const id = hitId;
      const owner = id ? sceneItem(scene.items, id) : undefined;
      const decision = portPressDecision(
        {
          portElement: dataAttr(target, "data-port-element"),
          portIndex: dataPortIndex(target),
          elementId: id,
          itemKind: owner?.locked || owner?.layer_locked ? undefined : owner?.kind,
        },
        event.altKey,
      );
      if (decision?.kind === "remove") {
        void session.editPorts(
          { kind: "remove", id: decision.element, index: decision.index },
          zoom,
        );
      } else if (decision?.kind === "add") {
        void session.editPorts({ kind: "add", id: decision.element, point }, zoom);
      } else if (decision?.kind === "drag") {
        pending({ kind: "port", element: decision.element, index: decision.index });
      }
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

    if (target.closest("[data-selection-border]") && scene.selection) {
      // 只记录命中，按下不改变选区。若起拖，仍由整组选区接管。
      if (hitId && tool === "select") {
        pressInSelection.current = { id: hitId, x: sample.clientX, y: sample.clientY };
      }
      pending({ kind: "move" }, scene.selection.ids, duplicatePick(event));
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
    const elementId = hitId;
    const routeIndex = dataAttr(target, "data-route-index");
    // 只有明确抓住手柄时才改线。线身与图形共用整选区平移手势。
    const routeGesture = (item?: RenderItem): GestureKind => {
      if (item?.kind === "connector" && !item.locked && !duplicatePick(event)) {
        if (routeIndex !== null && item.segments?.length) {
          return {
            kind: "route_edit",
            connector: item.id,
            index: Number(routeIndex),
            corner: dataAttr(target, "data-route-corner") !== null,
          };
        }
        if (target.closest("[data-bend-handle]"))
          return { kind: "bend", connector: item.id, index: null };
      }
      return { kind: "move" };
    };
    if (elementId) {
      const selected = scene.selection?.ids.includes(elementId) ?? false;
      if (selected) {
        pressInSelection.current = { id: elementId, x: sample.clientX, y: sample.clientY };
        const kind = routeGesture(selectedConnector);
        // 按住 Ctrl / Cmd 在元素上拖 = 拖出副本（只对移动手势有意义）
        pending(
          kind,
          kind.kind === "move" ? (scene.selection?.ids ?? []) : [],
          duplicatePick(event),
          focus,
        );
      } else {
        // 先拾取（选中它）；拖起来再开拖
        drag.current = { kind: "starting" };
        const picked =
          routeIndex !== null && !additive
            ? await session.select([elementId], zoom, nestedPick)
            : await pick(point.x, point.y, additive);
        if (waitOver()) return;
        const ids = picked?.selection?.ids ?? [];
        const single =
          picked && ids.length === 1 && ids[0] === elementId
            ? sceneItem(picked.items, elementId)
            : undefined;
        pending(routeGesture(single), ids, duplicatePick(event), single);
      }
      return;
    }
    if (event.shiftKey && scene.selection) {
      pending({ kind: "marquee", nested: nestedPick, contains: view.containsOnly });
      return;
    }
    // 空白处：清空选择（按着加选键不清），拖起来再框选；引擎按容差命中了东西（细线等）就按移动处理
    drag.current = { kind: "starting" };
    const picked = await pick(point.x, point.y, additive);
    if (seq === pressSeq.current && picked && !picked.selection && !additive) onResumeFlow?.();
    if (waitOver()) return;
    const marqueeing = !picked?.selection;
    drag.current = {
      kind: "pending",
      // 嵌套选择：框到组成员只选成员（引擎扩组前先看这个开关）
      gesture: marqueeing
        ? {
            kind: "marquee",
            ...(nestedPick ? { nested: true } : {}),
            ...(view.containsOnly ? { contains: true } : {}),
          }
        : { kind: "move" },
      copy: false,
      press: point,
      selection: picked?.selection?.ids ?? [],
      ...sample,
    };
  };

  const dragPaper = ({ clientX, clientY }: ReactPointerEvent<HTMLDivElement>) => {
    const last = panDrag.current;
    if (!last || (last.x === clientX && last.y === clientY)) return;
    const next = scrolledPan(size, zoom, page, last.pan, {
      x: last.x - clientX,
      y: last.y - clientY,
    });
    panDrag.current = { x: clientX, y: clientY, pan: next };
    panRef.current = next;
    if (last.pan.x !== next.x || last.pan.y !== next.y) onPanChange(next);
  };

  const onPointerUp = (event: ReactPointerEvent<HTMLDivElement>) => {
    const quick = quickPress.current;
    if (quick && quick.pointerId === event.pointerId) {
      quickPress.current = null;
      if (
        event.type === "pointerup" &&
        event.button === 0 &&
        scene &&
        tool === "select" &&
        onQuickButton(quick.button, event) &&
        quick.button.getAttribute("data-for") === quick.source
      ) {
        const item = sceneItem(scene.items, quick.source);
        if (item)
          void session.quickAdd(
            quick.source,
            quick.side,
            nextShape(scene.doc.workspace, item.shape),
            zoom,
            undefined,
            quick.forceNew,
          );
      }
      return;
    }
    if (pressQueue.current && event.button === 0) {
      pressQueue.current.up = event;
      return;
    }
    if (rulerGuides.track(event, true)) return;
    // 右键松开：按下时挂起的菜单现在弹，位置在松开处；按住挪出过拖动阈值的那次不弹
    if (event.button === 2) {
      const press = rightPress.current;
      const pending = pendingMenu.current;
      if (pending) {
        rightPress.current = null;
        pendingMenu.current = null;
        if (!press?.dragged)
          void openContextMenu(
            pending.target,
            toDoc(event),
            pending.picked,
            event.clientX,
            event.clientY,
          );
      } else if (press) {
        // 按下时没触发 contextmenu 的平台在松开后才触发它：记下松开的位置，
        // 让随后的 contextmenu 认得出这次按下（也才知道它是不是拖过）
        press.clientX = event.clientX;
        press.clientY = event.clientY;
      }
      return;
    }
    // 手势要收了（下面各条路径都是）：边缘自动平移立刻停
    stopAutoPan();
    if (drag.current.kind === "pan") {
      if (event.type === "pointerup") dragPaper(event);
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
    if (current.kind === "erase") {
      setErase({ path: [], hits: [] });
      eraseSeq.current++;
      eraseQueued.current = false;
      cancelAnimationFrame(eraseFrame.current);
      eraseFrame.current = 0;
      if (event.type !== "pointercancel") void finishErase(current.path);
      return;
    }
    if (current.kind === "drawing") {
      if (event.type === "pointercancel") cancelDrawing();
      else void releaseDrawing(current, event);
      return;
    }
    if (current.kind === "pending") {
      releaseClick(current, event);
      return;
    }
    // Esc 已在会话中取消，但回包可能晚于鼠标松开。
    if (current.kind !== "gesture" || !session.inGesture()) return;
    if (event.type === "pointercancel") {
      markLibrary(null);
      pressInSelection.current = null;
      void cancelMovement(zoom);
      return;
    }
    const dropTarget = current.moving && libraryAt(sampleOf(event));
    if (dropTarget) {
      void dropInLibrary(
        current.originPan,
        pressSeq.current,
        dropTarget,
        event.type === "pointercancel",
      );
      return;
    }
    markLibrary(null);
    pressInSelection.current = null;
    const point = toDoc(event);
    const mods = modsOf(sampleOf(event));
    lastPointer.current = { x: point.x, y: point.y, mods };
    const seq = pressSeq.current;
    void finish(point, mods).then(() => {
      if (frameTool) {
        if (current.editAfter && event.type !== "pointercancel" && seq === pressSeq.current)
          enterFrame(current.editAfter);
        return;
      }
      if (tool !== "select" && tool !== "ports" && tool !== "lasso" && !repeatTool)
        onToolChange("select");
    });
  };

  const editObject = (item: RenderItem) => {
    if (item.locked || item.protection?.select) return;
    if (item.kind === "image") {
      if (!item.protection?.style) actions.editEmbeddedImage(item.id, item.href);
    } else if (canEditText(item)) onEditingChange(item.id);
  };

  /** 待拖的按下原地松开：只是一次点击，没拖动。按住加选键点已选中的元素 = 把它（所在的组）
   *  移出选择集；多选里点其中一个 = 选择收窄为它。空白处和未选中的元素在按下时已经选好了。 */
  const releaseClick = (pending: PendingDrag, event: ReactPointerEvent<HTMLDivElement>) => {
    const press = pressInSelection.current;
    pressInSelection.current = null;
    if (pending.gesture.kind === "text_block") {
      if (event.type !== "pointercancel") enterFrame(pending.gesture.element);
      return;
    }
    if (tool !== "select" && tool !== "ports" && tool !== "lasso" && !repeatTool)
      onToolChange("select");
    if (pending.gesture.kind === "lasso") {
      const point = toDoc(event);
      void pick(point.x, point.y, additivePick(event));
      return;
    }
    if (
      pending.gesture.kind !== "move" &&
      pending.gesture.kind !== "marquee" &&
      pending.gesture.kind !== "bend" &&
      pending.gesture.kind !== "route_edit"
    )
      return;
    if (event.type === "pointercancel") return;
    if (pending.mapped && pending.mapped.epoch !== clickEpoch.current) return;
    const mapped = pending.mapped?.item;
    if (
      mapped &&
      !doubled.current &&
      !event.ctrlKey &&
      !event.metaKey &&
      !event.altKey &&
      !event.shiftKey &&
      Math.hypot(event.clientX - pending.clientX, event.clientY - pending.clientY) < DRAG_THRESHOLD
    ) {
      clickTimer.current = window.setTimeout(() => {
        const current = latestScene.current;
        if (
          !current ||
          current.page.id !== scene?.page.id ||
          current.selection?.ids.length !== 1 ||
          current.selection.ids[0] !== mapped.id ||
          doubled.current
        )
          return;
        const item = sceneItem(current.items, mapped.id);
        if (
          !item?.link ||
          item.link !== mapped.link ||
          item.link_click !== mapped.link_click ||
          item.locked ||
          item.protection?.select
        )
          return;
        if (item.link_click === "hyperlink") {
          actions.openLink(item.link ?? "", item.link_actions);
        } else editObject(item);
      }, REPEAT_CLICK_MS);
      return;
    }
    if (press === null) return;
    const point = toDoc(event);
    if (additivePick(event)) {
      void pick(point.x, point.y, true);
      return;
    }
    if (Math.hypot(event.clientX - press.x, event.clientY - press.y) >= DRAG_THRESHOLD) return;
    if (pending.gesture.kind === "route_edit") return;
    if (connecting && focusId === press.id) {
      setConnectionId(null);
      return;
    }
    if (tool === "select" && focusId === press.id && !doubled.current && !event.altKey) {
      const seq = pressSeq.current;
      repeatTimer.current = window.setTimeout(async () => {
        if (seq !== pressSeq.current || doubled.current) return;
        const next = await session.pick(point.x, point.y, zoom, false, nestedPick, press.id);
        if (seq !== pressSeq.current || next?.selection?.ids.length !== 1) return;
        if (next.selection.ids[0] === press.id) {
          if (focus?.kind === "shape") setConnectionId(press.id);
          else await session.selectNone(zoom); // 兼容忽略 cycle_after 的旧联调桥
          return;
        }
        cycled.current = { scene: next, at: point };
      }, REPEAT_CLICK_MS);
      return;
    }
    if ((scene?.selection?.ids.length ?? 0) > 1) {
      const clicked = press;
      const member = scene?.items && sceneItem(scene.items, clicked.id);
      const withinGroup =
        !!member?.group_id && chosen.every((item) => item.group_id === member.group_id);
      void session.select([clicked.id], zoom, nestedPick || withinGroup);
    }
  };

  /** 悬浮态的收起：指针离开悬浮图形外围的快速添加箭头活动带才收起。快速添加箭头画在元素组之外，
   *  只看 pointerover 的话，指针往快速添加箭头移动的路上（间隙、快速添加箭头本身）悬浮态就没了。 */
  const trackHover = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (editing || hovered === null) return;
    const item = hoveredItem;
    if (!item) return;
    const box = item.paint_bounds;
    const point = toDoc(event);
    const margin = quickMetrics.margin / zoom;
    const inside =
      point.x >= (box?.min_x ?? item.x) - margin &&
      point.x <= (box?.max_x ?? item.x + item.width) + margin &&
      point.y >= (box?.min_y ?? item.y) - margin &&
      point.y <= (box?.max_y ?? item.y + item.height) + margin;
    if (!inside) setHovered(null);
  };

  const onPointerMove = (
    event: ReactPointerEvent<HTMLDivElement>,
    keys?: Pick<PointerSample, "shift" | "alt">,
  ) => {
    const quick = quickPress.current;
    if (quick && quick.pointerId === event.pointerId) {
      if (event.buttons === 1 && onQuickButton(quick.button, event)) return;
      quickPress.current = null;
    }
    if (pressQueue.current) {
      if (!pressQueue.current.up) {
        pressQueue.current.move = event;
        pressQueue.current.keys = undefined;
      }
      return;
    }
    if (rulerGuides.track(event)) return;
    if (drag.current.kind === "starting" && event.buttons === 1) {
      startingMove.current = sampleOf(event);
      return;
    }
    // 按住右键挪出拖动阈值：松开不弹菜单
    const press = rightPress.current;
    if (
      press &&
      Math.hypot(event.clientX - press.clientX, event.clientY - press.clientY) >= DRAG_THRESHOLD
    )
      press.dragged = true;
    // 平移拖拽：指针往右下走多少，页面就跟着挪多少（只做位移，不经引擎）
    if (drag.current.kind === "pan") {
      if (event.buttons === 0) {
        onPointerUp(event);
        return;
      }
      dragPaper(event);
      return;
    }
    if (drag.current.kind === "erase") {
      const dragging = drag.current;
      // 抬起没送到这里（捕获失败后在画布外松开）：无按键的移动视同抬起
      if (event.buttons === 0) {
        onPointerUp(event);
        return;
      }
      const point = toDoc(event);
      const lastPoint = dragging.path[dragging.path.length - 1];
      // 采样间距按屏幕像素算：缩放多少，点的疏密都一样（原来按文档 pt，放大后手抖一下就成两点）
      if (Math.hypot(point.x - lastPoint.x, point.y - lastPoint.y) < ERASE_SPACING_PX / zoom) return;
      dragging.path.push(point);
      lastPointer.current = { x: point.x, y: point.y, mods: modsOf(sampleOf(event)) };
      setErase((current) => ({ path: [...dragging.path], hits: current.hits }));
      scheduleEraseHits();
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
        kind: drawing.tool === "text" ? "text" : (drawing.shape ?? "rectangle"),
        symbol: drawing.symbol,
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
      const sample = { ...sampleOf(event), ...keys };
      const mods = modsOf(sample);
      lastPointer.current = { x: point.x, y: point.y, mods };
      pointerDoc.current = point;
      previewable.current = unconstrained(mods);
      void startGesture(pending, sample);
      // 没有页边界和吸附约束时，起手帧可以直接画出领先位移。
      paintPreview();
      return;
    }
    if (drag.current.kind !== "gesture") {
      // 原生画布异步命中下方对象时，不要把正在指向的方向按钮切换到另一个图形。
      if (!event.buttons && (event.target as Element).closest("[data-quick-add]")) {
        hoverSeq.current++;
        setGuideTarget(null);
        return;
      }
      trackHover(event);
      if (!engineHit.current && drag.current.kind === "idle" && !event.buttons) {
        const id = elementIdAt(event.target);
        setGuideTarget(id);
        if (id && !editing) setHovered(id);
      }
      if (engineHit.current && !editing && !event.buttons && drag.current.kind === "idle") {
        const token = ++hoverSeq.current;
        const point = toDoc(event);
        if (hoverFrame.current !== null) cancelAnimationFrame(hoverFrame.current);
        hoverFrame.current = requestAnimationFrame(() => {
          hoverFrame.current = null;
          void hit(point)
            .then((id) => {
              if (token !== hoverSeq.current) return;
              setGuideTarget(id);
              if (id) setHovered(id);
            })
            .catch(() => undefined);
        });
      }
      return;
    }
    // 抬起没送到这里（捕获失败后在画布外松开）：无按键的移动视同抬起，手势不悬空
    if (event.buttons === 0) {
      onPointerUp(event);
      return;
    }
    const sample = sampleOf(event);
    if (drag.current.moving) {
      const target = libraryAt(sample);
      markLibrary(target && canSaveSymbol(scene) ? target : null);
      if (target) {
        stopAutoPan();
        return;
      }
    }
    const point = toDoc(event);
    const mods = modsOf(sample);
    if (lastPointer.current.mods.alt !== mods.alt) setGestureAlt(mods.alt);
    lastPointer.current = { x: point.x, y: point.y, mods };
    pointerDoc.current = point;
    previewable.current = unconstrained(mods);
    paintPreview();
    session.move(point.x, point.y, zoom, mods);
    // 指针扎进视口边缘带：自动平移接管，之后的手势帧由它按新的页面坐标补发
    trackAutoPan(sample);
  };

  /** 悬浮到图形上：显示四向快速添加箭头。只负责进入；收起见 `trackHover` 与离开画布。 */
  const onPointerOver = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (drag.current.kind !== "idle" || editing) return;
    const id = elementIdAt(event.target);
    if (!id || id === hovered) return;
    setHovered(id);
  };

  /** 双击：图形 / 文本 / 连接线 → 编辑文字；空白处 → 放一个文本框并直接输入。
   *  按下时视口捕获了指针，随后的 click / dblclick 目标是视口容器本身而不是图形，
   *  所以不信任 `event.target`，按最近一次按下的目标识别；编辑中或工具态下的双击不处理。 */
  const onDoubleClick = async (event: ReactPointerEvent<HTMLDivElement>) => {
    doubled.current = true;
    cancelRepeat();
    if (
      scene &&
      !editing &&
      tool === "draw" &&
      placement.current &&
      (drawTool === "pentagon" || drawTool === "star5" || drawTool === "spiral")
    ) {
      cancelPlacement();
      actions.openPrecision(drawTool, toDoc(event));
      return;
    }
    // 裁剪模式：双击落在裁剪手柄上（手柄不在元素组里，识别不成元素），不进文字编辑、也不放文本框
    if (!scene || editing || cropId || tool !== "select") return;
    // 只读查看模式：双击不进文字编辑、也不放文本框
    if (scene.read_only) return;
    // 刚用绘图 / 文本工具画过：紧跟着的双击是那一下点快了，不再放文本框 / 进文字编辑
    if (Date.now() - placedAt.current < AFTER_PLACE_DBLCLICK_MS) return;
    const target = pressTarget.current;
    // 悬空的线头：双击在线头上接一个新图形，直接开始输入（钉在图形上的线头、受保护的端点不接）
    const end = target instanceof Element ? dataAttr(target, "data-endpoint") : null;
    if (
      end !== null &&
      selectedConnector &&
      !event.shiftKey &&
      !selectedConnector.locked &&
      !(Number(end) === 0
        ? selectedConnector.protection?.start
        : selectedConnector.protection?.end) &&
      scene.selection?.bound_ends?.[Number(end)] === false
    ) {
      const next = await session.attachEnd(
        selectedConnector.id,
        Number(end) === 1,
        nextShape(scene.doc.workspace, undefined),
        zoom,
      );
      onEditingChange(next?.selection?.ids[0] ?? null);
      return;
    }
    // 按在手柄 / 胶点 / 快速添加箭头 / 端点 / 拐点上：那是在操作选区与连线（连点两下多半是手快），
    // 不是双击编辑文字，更不能当成点了空白去放文本框
    if (
      target instanceof Element &&
      target.closest(
        "[data-fold], [data-handle], [data-glue], [data-quick-add], [data-endpoint], [data-protected-end], [data-waypoint]",
      )
    )
      return;
    const currentHit = pressHit.current;
    const id = currentHit ? await currentHit.catch(() => undefined) : elementIdAt(target);
    if (id === undefined || currentHit !== pressHit.current) return;
    if (id) {
      const item = sceneItem(scene.items, id);
      // 折叠组的占位框：双击是「展开这个组」，不进文字编辑（占位框的 id 是占位代表的元素，
      // 编辑框里的标签文字会写进那个成员）
      if (item?.placeholder) {
        actions.arrange({ kind: "expand_group", group: item.placeholder.group });
        return;
      }
      if (item) editObject(item);
      return;
    }
    const point = toDoc(event);
    const next = await session.insertTextBox(
      point.x - TEXT_BOX.width / 2,
      point.y - TEXT_BOX.height / 2,
      TEXT_BOX.width,
      TEXT_BOX.height,
      zoom,
      actions.textDefaults,
    );
    onEditingChange(next?.selection?.ids[0] ?? null);
  };

  /** 弹右键菜单：元素上（作用于选择集）或空白画布上。`target` 是右键落下的目标、`at` 是落点的文档坐标，
   *  `x / y` 是菜单在屏幕上的位置；`picked` 是为了让选择集跟上指针下的元素而发起的拾取。 */
  const openContextMenu = async (
    target: EventTarget,
    at: Point,
    picked: Promise<SceneDto | null> | null,
    x: number,
    y: number,
  ) => {
    // 选区的装饰件（手柄 / 端点 / 拐点）：菜单作用于当前的选择集，不重新拾取
    const id = onSelectionDecoration(target) ? undefined : contextElementId(target);
    // 拾取还没回来就等它：菜单按它的结果建（选中的是单个还是多个、有没有锁定都以它为准）
    const seq = pressSeq.current;
    const current = picked ? await picked : scene;
    if (!current || seq !== pressSeq.current) return;
    const selected = current.selection?.ids.length ?? 0;
    const onElement = id === undefined ? selected > 0 : id !== null || selected > 0;
    if (onElement) setMenu({ kind: "element", x, y, at, scene: current });
    else setMenu({ kind: "canvas", x, y, at });
  };

  /** 右键菜单的入口。元素按按下时的目标识别（视口捕获过指针后事件目标可能是视口本身）；空白处是画布菜单。
   *  有的平台在右键按下的那一刻就触发 contextmenu、有的在松开时——按下时触发的先挂起、等松开再弹，
   *  这样「按住右键拖出阈值再松开」在哪个平台都不会弹菜单。 */
  const onContextMenu = (event: ReactMouseEvent<HTMLDivElement>) => {
    // 右键归画布：不弹网页 / 系统的默认菜单（正在编辑的文字框自己拦住了这个事件，保留输入框的原生菜单）
    event.preventDefault();
    // 裁剪模式：不弹菜单（没经过按下就来的 contextmenu——键盘调出的那种——也在这里拦下）
    if (cropId) return;
    const press = rightPress.current;
    if (press && event.buttons & 2) {
      // 右键还按着：先挂起，按下的记录留着——松开时才知道它是不是拖过
      pendingMenu.current = { target: press.target, picked: press.picked };
      return;
    }
    rightPress.current = null;
    // 松开时才触发的平台：这次 contextmenu 属于刚才那次右键（位置对得上）——用按下的目标与拾取，
    // 按住拖出过阈值的那次不弹
    const own =
      press &&
      Math.hypot(event.clientX - press.clientX, event.clientY - press.clientY) < DRAG_THRESHOLD
        ? press
        : null;
    if (own?.dragged) return;
    const target = own?.target ?? event.target;
    const at = toDoc(event);
    // 没经过右键按下（键盘调出菜单的那种）：落点在元素上就现在拾取一次，让选择集跟上
    const picked = own
      ? own.picked
      : onSelectionDecoration(target) || contextElementId(target) === null
        ? null
        : session.pick(at.x, at.y, zoom, false);
    void openContextMenu(target, at, picked, event.clientX, event.clientY);
  };
  // 工具态与格式刷：光标提示当前是「画线 / 画图形」还是「放文本」，或「点一下套用样式」
  const canvasCursor = panning
    ? "cursor-grabbing"
    : spaceHeld
      ? "cursor-grab"
      : formatBrush !== null
        ? "cursor-copy"
        : tool === "connector" ||
            tool === "draw" ||
            tool === "ports" ||
            tool === "laneDivider" ||
            tool === "lasso" ||
            tool === "eraser" ||
            tool === "bucket" ||
            pathTool ||
            tool === "textFrame" ||
            tool === "textAdjust"
          ? "cursor-crosshair"
          : tool === "text" || tool === "shapeText"
            ? "cursor-text"
            : guideTarget &&
                ((multi && frame.selected.has(guideTarget)) || hoveredItem?.kind === "connector") &&
                !hoveredItem?.locked
              ? "cursor-move"
              : "";

  return (
    <div className="flex min-w-0 flex-1 flex-col border-l border-border bg-background">
      <div className="flex min-h-0 flex-1">
        {view.ruler && (
          <div
            data-canvas="ruler-v"
            className="flex w-ruler shrink-0 flex-col overflow-hidden border-r border-border bg-background"
          >
            {/* 左上角的小方格：标尺单位（毫米 / 厘米 / 英寸 / 磅），点开切换 */}
            <button
              ref={unitButton}
              type="button"
              data-canvas="ruler-unit"
              aria-label={t("ruler.unitMenu")}
              title={t("ruler.unitMenu")}
              aria-haspopup="menu"
              aria-expanded={unitMenu.open}
              onPointerDown={unitMenu.onPress}
              onClick={(event) => unitMenu.toggle(event.currentTarget)}
              className="flex h-ruler w-ruler shrink-0 items-center justify-center border-b border-border bg-background text-xs text-tertiary hover:text-foreground"
            >
              {rulerUnit}
            </button>
            {unitMenu.anchor && (
              <ContextMenu
                label={t("ruler.unitMenu")}
                anchor={unitMenu.anchor}
                items={[
                  ...RULER_UNITS.map((unit): ContextMenuEntry => ({
                    kind: "checkbox",
                    id: `ruler-unit-${unit}`,
                    label: t(`ruler.unit.${unit}`),
                    checked: unit === rulerUnit,
                    onPick: () => onRulerUnitChange(unit),
                  })),
                  { kind: "separator" },
                  {
                    kind: "item",
                    id: "ruler-guides",
                    label: t("ruler.manage"),
                    onPick: onManageGuides,
                  },
                ]}
                onClose={unitMenu.close}
                returnFocusTo={unitButton}
              />
            )}
            <Ruler
              onPress={(e) => rulerGuides.start(e, "x", null)}
              vertical
              length={size.height}
              origin={origin.y}
              zoom={zoom / scale}
              unit={rulerUnit}
            />
          </div>
        )}
        <div className="flex min-w-0 flex-1 flex-col">
          {view.ruler && (
            <div
              data-canvas="ruler-h"
              className="shrink-0 overflow-hidden border-b border-border bg-background"
            >
              <Ruler
                onPress={(e) => rulerGuides.start(e, "y", null)}
                length={size.width}
                origin={origin.x}
                zoom={zoom / scale}
                unit={rulerUnit}
              />
            </div>
          )}
          <div className="flex min-h-0 flex-1">
            <div
              ref={viewportRef}
              data-canvas-viewport
              data-focus-fallback
              // 可聚焦（关掉右键菜单后焦点还回这里）；`overflow: clip` 让它不是滚动容器——平移归 `pan` 管，
              // 聚焦与方向键都不能把它滚走（老 WebKit 不认 clip，退回 hidden 并在按键里拦住滚动键）
              tabIndex={-1}
              className={`relative min-w-0 flex-1 touch-none select-none overflow-hidden overflow-clip bg-canvas-workspace outline-none ${canvasCursor}`}
              onPointerDownCapture={(event) => {
                // 浏览器默认失焦晚于 pointerdown 拾取，先把数字草稿提交给原选区。
                const input = document.activeElement;
                if (
                  input instanceof HTMLInputElement &&
                  input.inputMode === "decimal" &&
                  !event.currentTarget.contains(input)
                )
                  input.blur();
                if (view.nativeCanvas) setPressedOnCanvas(true);
              }}
              onPointerUpCapture={() => setPressedOnCanvas(false)}
              onPointerCancelCapture={() => setPressedOnCanvas(false)}
              onLostPointerCapture={() => setPressedOnCanvas(false)}
              onPointerDown={onPointerDown}
              onPointerMove={onPointerMove}
              onPointerUp={onPointerUp}
              onPointerCancel={onPointerUp}
              onPointerOver={onPointerOver}
              onPointerLeave={() => {
                hoverSeq.current++;
                setHovered(null);
                setGuideTarget(null);
              }}
              onDoubleClick={onDoubleClick}
              onKeyDown={(event) => {
                if (event.key === " " || PAGE_KEYS.has(event.key)) event.preventDefault();
              }}
              onContextMenu={onContextMenu}
              // 从符号库拖符号过来：拖经时拦下默认行为（否则浏览器不触发 drop），松开时按页面坐标交给编辑器
              onDragOver={(event) => {
                // 从系统里拖文件进来（浏览器里）：拖经时同样拦下，否则浏览器不触发 drop、
                // 松开时还会自己去打开这个文件
                if (isFileDrag(event.dataTransfer?.types)) {
                  event.preventDefault();
                  event.dataTransfer.dropEffect = "copy";
                  return;
                }
                if (isSymbolDrag(event) || isStructureDrag(event.dataTransfer)) {
                  libraryDrop.over(toDoc(event), undefined, !(event.altKey || event.shiftKey));
                } else if (!materialDrop(event)) return;
                event.preventDefault();
                event.dataTransfer.dropEffect = "copy";
              }}
              onDragLeave={(event) => {
                if (!(
                  event.relatedTarget instanceof Node &&
                  event.currentTarget.contains(event.relatedTarget)
                ))
                  libraryDrop.clear();
              }}
              // 这个处理器是异步的：图片和工程文件一起拖进来时，先把图片插完（场景重取完）再去开
              // 工程文件——开文档会把编辑器换到别的文档，图片那边回来时落点已经过期，会被丢掉
              onDrop={async (event) => {
                const role = readStructureDrop(event.dataTransfer);
                if (role) {
                  event.preventDefault();
                  actions.arrange({
                    kind: "structure",
                    action: { kind: "symbol", role, at: toDoc(event) },
                  });
                  return;
                }
                if (isFileDrag(event.dataTransfer?.types)) {
                  event.preventDefault();
                  const files = Array.from(event.dataTransfer.files);
                  // 工程文件（.emage / draw.io）打开成文档；图片照旧插到松开处。
                  // 一个图片都不是：把头一个文件照样交过去，由引擎报出「认不出这个图片」
                  const { projects: archives, images, rest } = splitDroppedFiles(files);
                  const dropped = images.length ? images : archives.length ? [] : rest.slice(0, 1);
                  if (dropped.length > 0) {
                    await insertImage(
                      dropped.map((file) => ({ kind: "file", file })),
                      dropPoint(event.clientX, event.clientY),
                    );
                  }
                  archives.forEach((file) => projects?.openFile(file));
                  return;
                }
                const insertMaterial = materialDrop(event);
                if (insertMaterial) {
                  event.preventDefault();
                  insertMaterial(toDoc(event));
                  return;
                }
                const payload = readSymbolDrop(event);
                if (!payload) return;
                event.preventDefault();
                const point = toDoc(event);
                onSymbolDrop?.(
                  payload,
                  { x: point.x, y: point.y },
                  !(event.altKey || event.shiftKey),
                );
              }}
            >
              <svg
                ref={svgRef}
                width={page.width * zoom}
                height={page.height * zoom}
                viewBox={`0 0 ${page.width} ${page.height}`}
                className="absolute select-none bg-canvas-paper shadow-md"
                style={{
                  // 纸面与内层像素偏移都经变换合成，避免布局分别取整。
                  left: 0,
                  top: 0,
                  transform: `translate(${origin.x}px, ${origin.y}px)`,
                  overflow: paper || original ? "visible" : undefined,
                  // 页面背景色是文档数据；没设（null）就是纸面白
                  backgroundColor: scene?.page.background ?? undefined,
                }}
                data-canvas="page"
              >
                <defs>
                  {view.grid && (
                    <pattern
                      id={gridId}
                      width={step.x}
                      height={step.y}
                      patternUnits="userSpaceOnUse"
                    >
                      <path
                        d={`M${step.x} 0L0 0 0 ${step.y}`}
                        fill="none"
                        className="stroke-canvas-grid"
                        strokeWidth={1 / zoom}
                      />
                    </pattern>
                  )}
                </defs>
                {paper && (
                  <path
                    data-paper-preview=""
                    pointerEvents="none"
                    className="fill-canvas-paper"
                    style={{ fill: scene?.page.background ?? undefined }}
                    fillRule="evenodd"
                    d={`M${paper.min_x} ${paper.min_y}H${paper.max_x}V${paper.max_y}H${paper.min_x}Z M0 0H${page.width}V${page.height}H0Z`}
                  />
                )}
                {/* 页面背景图：背景色之上、网格与装饰之下 */}
                <PageBackground
                  image={scene?.page.background_image}
                  width={page.width}
                  height={page.height}
                />
                {view.grid && (
                  <rect
                    data-canvas="grid"
                    width={page.width}
                    height={page.height}
                    fill={`url(#${gridId})`}
                  />
                )}
                {/* 页面装饰（水印 → 边框与标题）：背景与网格之上、元素之下；不是元素，不响应指针 */}
                {scene && <PageDecorations decorations={scene.page.decorations ?? []} />}
                {rulerGuides.lines}
                <SceneSurface
                  key={String(!!view.nativeCanvas)}
                  frame={frame}
                  docId={scene?.doc.id}
                  pageId={scene?.page.id}
                  size={size}
                  pageSize={page}
                  origin={origin}
                  enabled={!!view.nativeCanvas}
                  frozen={!!original}
                  direct={
                    !scene?.page.background_image &&
                    !scene?.page.decorations?.length &&
                    !frame.dimmed &&
                    (isWindowsDesktop() ? "dcomp" : isTauri() && isMacPlatform() && "metal")
                  }
                  grid={view.grid ? step : undefined}
                  overlay={!frameTool && !pathTool && !editing && !selectedConnector && !connecting}
                  selection={original?.selection ?? scene?.selection}
                  marquee={scene?.marquee}
                  gestureToken={scene?.gesture_token}
                  interacting={pressedOnCanvas || !!scene?.gesture_token}
                  paint={paintNative}
                  onStatus={reportSurface}
                />
                {scene &&
                  tool === "select" &&
                  !editing &&
                  !view.background &&
                  !scene.gesture_token &&
                  !multi &&
                  hoveredItem?.kind === "connector" &&
                  hoveredItem.id === guideTarget &&
                  !scene.selection?.ids.includes(hoveredItem.id) &&
                  !hoveredItem.protection?.select && (
                    <ConnectorHandles item={hoveredItem} hover waypoints={[]} zoom={zoom} />
                  )}
                {scene && tool === "select" && !editing && !view.background && (
                  <>
                    {(multi || scene.marquee || scene.lasso) && (
                      <SelectionMembers
                        zoom={zoom}
                        items={frame.visible.filter((item) => frame.selected.has(item.id))}
                        primary={
                          selection.arrangeReference?.id ??
                          chosen.filter((item) => item.kind !== "connector").at(-1)?.id
                        }
                      />
                    )}
                    {glueOwner &&
                      hoveredItem?.kind === "shape" &&
                      !hoveredItem.locked &&
                      !hoveredItem.protection?.connect &&
                      !hoveredItem.table_cell && (
                        <rect
                          data-hover-frame={glueOwner}
                          transform={itemTransform(hoveredItem, false)}
                          fill="none"
                          className="stroke-canvas-selection"
                          pointerEvents="none"
                          width={hoveredItem.width}
                          height={hoveredItem.height}
                          strokeWidth={1 / zoom}
                        />
                      )}
                  </>
                )}
                {scene?.doc.workspace &&
                  tool === "select" &&
                  !editing &&
                  !pressedOnCanvas &&
                  !scene.gesture_token &&
                  !view.background && (
                    <>
                      {!multi && hoveredItem && (
                        <WorkspaceHover
                          key={hoveredItem.id}
                          item={hoveredItem}
                          scene={scene}
                          zoom={zoom}
                          insert={(action) => {
                            const source = hoveredItem.id;
                            void session.select([source], zoom, true).then((next) => {
                              if (next?.selection?.ids[0] === source)
                                void session.arrange({ kind: "structure", action }, zoom);
                            });
                          }}
                        />
                      )}
                      {scene.doc.workspace.subcategory === "concept" && (
                        <RelationLabels
                          scene={scene}
                          edit={(id) =>
                            void session.select([id], zoom, true).then((next) => {
                              if (next?.selection?.ids[0] === id) onEditingChange(id);
                            })
                          }
                        />
                      )}
                    </>
                  )}
                {hoveredItem?.kind === "image" &&
                  tool === "select" &&
                  !editing &&
                  !scene?.gesture_token &&
                  !view.background && <ChartPoints key={hoveredItem.id} item={hoveredItem} />}
                {scene &&
                  !multi &&
                  tool === "select" &&
                  !editing &&
                  !pressedOnCanvas &&
                  !scene.gesture_token &&
                  !view.background && <LinkedItems scene={scene} item={hoveredItem ?? focus} />}
                {view.pinLaneTitles &&
                  hasLanes(scene?.doc.workspace) &&
                  !editing &&
                  !view.background && (
                    <PinnedLaneTitles
                      items={frame.visible}
                      viewport={viewportRect(size.width, size.height, zoom, origin)}
                    />
                  )}
                {scene &&
                  !multi &&
                  view.guides &&
                  tool === "select" &&
                  !spaceHeld &&
                  !editing &&
                  !scene.gesture_token &&
                  guideTarget &&
                  hoveredItem?.kind === "shape" &&
                  guideTarget === hoveredItem.id && (
                    <HoverAlignment key={guideTarget} id={guideTarget} zoom={zoom} />
                  )}
                {view.actionButton &&
                  tool === "select" &&
                  !spaceHeld &&
                  scene &&
                  quickTarget?.kind === "shape" &&
                  !scene.gesture_token &&
                  !quickTarget.locked &&
                  !quickTarget.table_cell &&
                  !quickTarget.protection?.connect &&
                  !editing && (
                    <QuickAdd
                      metrics={quickMetrics}
                      item={quickTarget}
                      compact={connecting}
                      zoom={zoom}
                    />
                  )}
                {scene && (
                  <PageGuides
                    scene={scene}
                    page={page}
                    zoom={zoom}
                    margins={view.margins}
                    gridNumbers={view.gridNumbers}
                    pageBreak={view.pageBreak}
                  />
                )}
                {scene && !frameTool && !pathTool && !editing && !selectedConnector && !cropId && (
                  <SelectionDuringPreview>
                    <SelectionOverlay
                      selection={original?.selection ?? scene.selection}
                      connecting={connecting}
                      movableBorder={tool === "select" && !scene.gesture_token && !view.background}
                      showFolds={tool === "select" && !original && view.actionButton}
                      zoom={zoom}
                    />
                  </SelectionDuringPreview>
                )}
                {scene && cropItem && <CropOverlay item={cropItem} zoom={zoom} />}
                {scene && tool === "eraser" && erase.path.length > 0 && (
                  <g data-eraser-preview="" pointerEvents="none" aria-hidden="true">
                    {erase.hits.map((id) => {
                      const item = sceneItem(scene.items, id);
                      if (!item) return null;
                      return item.kind === "connector" ? (
                        <path
                          key={id}
                          data-erase-hit={id}
                          d={item.path ?? undefined}
                          transform={itemTransform(item, true)}
                          fill="none"
                          className="stroke-destructive"
                          strokeOpacity={0.6}
                          strokeWidth={Math.min(item.stroke_width, 1.5 / zoom)}
                          strokeLinejoin="round"
                        />
                      ) : (
                        <rect
                          key={id}
                          data-erase-hit={id}
                          transform={itemTransform(item, false)}
                          width={item.width}
                          height={item.height}
                          fill="none"
                          className="stroke-destructive"
                          strokeOpacity={0.6}
                          strokeWidth={2 / zoom}
                        />
                      );
                    })}
                    <polyline
                      points={erase.path.map((p) => `${p.x},${p.y}`).join(" ")}
                      fill="none"
                      className="stroke-destructive"
                      strokeOpacity={0.55}
                      strokeWidth={2 / zoom}
                      strokeLinecap="round"
                      strokeLinejoin="round"
                    />
                  </g>
                )}
                {tool === "textAdjust" && !editing && canFrame(frameTarget) && (
                  <TextFrameOverlay item={frameTarget} zoom={zoom} />
                )}
                {scene && tool === "ports" && <PortMarkers dots={scene.custom_ports} zoom={zoom} />}
                {/* 连接点工具只管连接点：选中图形的胶点与悬浮快速添加箭头都收起来，免得点错 */}
                {scene &&
                  !original &&
                  !editing &&
                  !frameTool &&
                  !pathTool &&
                  tool !== "ports" &&
                  !cropId && (
                    <SelectionDuringPreview>
                      <GlueMarkers
                        points={
                          connecting
                            ? scene.glue_points
                            : (scene.selection?.link_handles ?? scene.glue_points)
                        }
                        compact={connecting || !!scene.selection?.link_handles}
                        zoom={zoom}
                        owner={focusId ?? undefined}
                      />
                    </SelectionDuringPreview>
                  )}
                {glueOwner && (
                  <HoverGlue
                    tight={view.actionButton && quickMetrics.tight}
                    key={"glue-" + glueOwner}
                    id={glueOwner}
                    glueOf={session.glueOf}
                    zoom={zoom}
                  />
                )}
                {scene && !editing && !frameTool && !pathTool && selectedConnector && (
                  <ConnectorHandles
                    item={selectedConnector}
                    bound={scene.selection?.bound_ends}
                    midpoint={selectedConnector.segments ? undefined : scene.selection?.bend_handle}
                    waypoints={scene.waypoints}
                    zoom={zoom}
                  />
                )}
                {scene && <Overlays scene={scene} zoom={zoom} guides={view.guides} />}
                {original && scene?.selection && (
                  <MovePreview
                    items={chosen}
                    selection={scene.selection}
                    points={scene.glue_points}
                    zoom={zoom}
                    routes={moveRoutes(original.items, scene.items, windowBounds, frame.selected)}
                  />
                )}
                {scene?.selection?.branch_members && !editing && tool === "select" && (
                  <BranchPreview scene={scene} />
                )}
                {scene && !view.background && <ConnectorFlow scene={scene} zoom={zoom} />}
                {scene &&
                  view.highlightFlow &&
                  !onResumeFlow &&
                  tool === "select" &&
                  !editing &&
                  !view.background &&
                  !scene.marquee &&
                  !scene.lasso && (
                    <DefaultFlow
                      zoom={zoom}
                      scene={scene}
                      all={view.fullFlow}
                      play={view.animateFlow}
                    />
                  )}
                {scene?.selection?.cause_preview &&
                  !scene.gesture_token &&
                  !editing &&
                  tool === "select" && <CausePreview box={scene.selection.cause_preview} />}
                {scene?.selection && tool === "select" && !editing && !view.background && (
                  <StructureLayer
                    key={"structure-" + scene.selection.ids.join(",")}
                    scene={scene}
                    zoom={zoom}
                    toDoc={toDoc}
                  />
                )}
                {scene?.selection?.container_hints && (
                  <ContainerPreview hints={scene.selection.container_hints} zoom={zoom} />
                )}
                {scene?.selection?.board_target && (
                  <BoardPreview target={scene.selection.board_target} zoom={zoom} />
                )}
                {scene && pathTool && !editing && (
                  <PathTool
                    key={JSON.stringify([scene.page.id, tool, tool === "penTool" ? null : focusId])}
                    pageId={scene.page.id}
                    zoom={zoom}
                    tool={tool}
                    panning={spaceHeld}
                    target={
                      tool === "penTool"
                        ? undefined
                        : scene.items.find((item) => item.id === focusId)
                    }
                    toDoc={toDoc}
                    onCommit={async () => {
                      await session.loadScene(zoom);
                      if (tool === "penTool" && !repeatTool) onToolChange("select");
                    }}
                  />
                )}
                {rulerGuides.ghost}
                {rubber && <DrawPreview band={rubber} zoom={zoom} />}
                {libraryDrop.ghost && (
                  <g data-canvas="library-drop" pointerEvents="none">
                    {splitTarget?.path && (
                      <path
                        data-split-target={splitTarget.id}
                        d={splitTarget.path}
                        transform={`translate(${splitTarget.x} ${splitTarget.y})`}
                        fill="none"
                        className="stroke-canvas-selection"
                        strokeOpacity={0.3}
                        strokeWidth={10}
                        vectorEffect="non-scaling-stroke"
                        strokeLinejoin="round"
                        strokeLinecap="round"
                      />
                    )}
                    <PreviewOverlay library ghost={libraryDrop.ghost} />
                  </g>
                )}
              </svg>
              {rulerGuides.hint}
              {scene?.gesture_token && !editing && !focus?.task && measuring && (
                <GestureReadout
                  scene={scene}
                  kind={measuring}
                  item={focus}
                  unit={rulerUnit}
                  scale={scale}
                  snap={snap}
                  alt={gestureAlt}
                  showHints={size.width >= 450}
                />
              )}
              {!editing &&
                tool === "select" &&
                !view.background &&
                (scene?.gesture_token ? focus : hoveredItem)?.task && (
                  <TaskHint task={(scene?.gesture_token ? focus : hoveredItem)!.task!} />
                )}
              {frameTool && !editing && (
                <p className="pointer-events-none absolute bottom-6 left-1/2 -translate-x-1/2 rounded-md bg-background px-3 py-1 text-xs text-muted-foreground shadow">
                  {t(
                    tool === "textFrame"
                      ? "symbolText.frameHint"
                      : tool === "shapeText"
                        ? "symbolText.shapeHint"
                        : "symbolText.adjustHint",
                  )}
                </p>
              )}
              {tool === "ports" && (
                <p
                  data-canvas="ports-hint"
                  className="pointer-events-none absolute bottom-2 left-1/2 -translate-x-1/2 rounded-md border border-border bg-background px-2 py-1 text-xs text-tertiary shadow-md"
                >
                  {t("ports.hint")}
                </p>
              )}
              {/* 悬停提示卡片：指针在图形上停住一会儿才出，手势中与编辑中都收起 */}
              <HoverCard
                viewportRef={viewportRef}
                items={scene?.items}
                enabled={
                  !!scene &&
                  !editing &&
                  !scene.gesture_token &&
                  tool === "select" &&
                  !view.background
                }
              />
              {editedItem && (
                <div
                  className="pointer-events-none absolute inset-0"
                  style={
                    editedItem.rotation
                      ? {
                          transformOrigin: `${origin.x + (editedItem.x + editedItem.width / 2) * zoom}px ${origin.y + (editedItem.y + editedItem.height / 2) * zoom}px`,
                          transform: `rotate(${editedItem.rotation}deg)`,
                        }
                      : undefined
                  }
                >
                  <TextEditor
                    key={editedItem.id}
                    item={editedItem}
                    zoom={zoom}
                    box={textBoxPlacement(editedItem, zoom, origin)}
                    prefill={editPrefill}
                    onFormat={(patch) => void session.setTextStyle(patch, zoom, editedItem.id)}
                    onCommit={(content) => {
                      void session.commitText(editedItem.id, content, zoom);
                      onEditingChange(null);
                    }}
                  />
                </div>
              )}
            </div>
            <Scrollbar
              vertical
              track={size.height}
              visible={size.height}
              range={2 * reach.y}
              fraction={(reach.y + (home.y - origin.y)) / (2 * reach.y)}
              label={t("editor.scrollVertical")}
              onChange={(fraction) => onPanChange(panFor("y", fraction))}
            />
          </div>
        </div>
      </div>
      {/* 原生呈现会清空视口祖先的背景。轨道与标尺独立铺底，水平行的两端留给交角。 */}
      <div className="flex shrink-0 border-t border-border bg-background">
        {view.ruler && <span aria-hidden="true" className="w-ruler shrink-0" />}
        <Scrollbar
          track={size.width}
          visible={size.width}
          range={2 * reach.x}
          fraction={(reach.x + (home.x - origin.x)) / (2 * reach.x)}
          label={t("editor.scrollHorizontal")}
          onChange={(fraction) => onPanChange(panFor("x", fraction))}
        />
        <span aria-hidden="true" className="w-scrollbar shrink-0" />
      </div>
      {!actions.focusMode && (
        <ColorStrip
          targets={colorTargets}
          onPick={applyBandColor}
          onOpenSettings={onOpenSettings}
        />
      )}
      {menu && (
        <ContextMenu
          label={menu.kind === "element" ? t("menu.element") : t("menu.canvas")}
          anchor={{ x: menu.x, y: menu.y }}
          items={menuItems}
          onClose={closeMenu}
          returnFocusTo={viewportRef}
        />
      )}
    </div>
  );
}

/** 数值来自最新引擎帧；不从指针推算尺寸或吸附结果。 */
function GestureReadout({
  scene,
  kind,
  item,
  unit,
  scale,
  snap,
  alt,
  showHints,
}: {
  scene: SceneDto;
  kind: GestureKind["kind"];
  item?: RenderItem;
  unit: RulerUnit;
  scale: number;
  snap: boolean;
  alt: boolean;
  showHints: boolean;
}) {
  const { t } = useTranslation();
  const box = scene.marquee ?? scene.selection?.geometry.bounds;
  const value = (n: number) => Number(toRulerUnit(n * scale, unit).toFixed(unit === "in" ? 3 : 2));
  let text: string;
  if (kind === "connect" || kind === "endpoint") {
    text = t("studio.connector");
  } else if (!box) return null;
  else if (kind === "rotate") text = Number(scene.selection?.geometry.rotation.toFixed(1)) + "°";
  else if (kind === "resize" || kind === "marquee") {
    const width =
      kind === "resize" && scene.selection?.ids.length === 1 && item
        ? item.width
        : box.max_x - box.min_x;
    const height =
      kind === "resize" && scene.selection?.ids.length === 1 && item
        ? item.height
        : box.max_y - box.min_y;
    text = value(width) + " × " + value(height) + " " + unit;
  } else if (kind === "move") {
    text = "X " + value(box.min_x) + "   Y " + value(box.min_y) + " " + unit;
  } else return null;
  const aligned = (kind === "move" || kind === "resize") && scene.guides.length > 0;
  return (
    <div
      data-canvas="gesture-readout"
      aria-hidden="true"
      className="pointer-events-none absolute inset-x-1 bottom-3 z-10 mx-auto flex w-fit select-none max-w-full items-center gap-2 rounded-md border bg-background px-2.5 py-1.5 text-xs tabular-nums shadow-md"
    >
      <span className="whitespace-pre-wrap font-medium">{text}</span>
      {aligned ? (
        <span className="font-medium text-primary">{t("studio.snapped")}</span>
      ) : kind === "move" && (alt || !snap || showHints) ? (
        <span className="text-muted-foreground">
          {t(alt || !snap ? "studio.freeMove" : "studio.snapPause")}
        </span>
      ) : null}
    </div>
  );
}
