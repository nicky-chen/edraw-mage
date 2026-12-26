import { selectedQuickStyle } from "@/lib/styleSelection";
import { Check, Plus, X } from "lucide-react";
import { savedStyles } from "@/lib/ipc";
import { useTileCatalog } from "@/lib/fillTiles";
import type { SavedStyleRequest } from "@/lib/types/bindings/SavedStyleRequest";
import type { QuickStyleCatalog } from "@/lib/types/bindings/QuickStyleCatalog";
import { RibbonMenu, useCloseRibbonMenu, type RibbonMenuTriggerProps } from "./RibbonMenu";
import { useCallback, useEffect, useId, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import { Icon } from "@/components/icons/Icon";
import { styleChange, useEditorActions } from "@/lib/editorActions";
import { quickStyleKind, selectionCaps, styleCaps } from "@/lib/selectionCaps";
import { dashArray, strokePatchOf } from "@/lib/styleOptions";
import type { QuickStyle } from "@/lib/types/bindings/QuickStyle";
import { cn } from "@/lib/utils";

import { RibbonGroup } from "./RibbonControls";
import { FillMenu, LineMenu, ShadowMenu } from "./styleMenus";

/**
 * 「开始」选项卡的样式组：左边是带圆角外框的快速样式画廊，右边一列竖排的
 * 填充 / 线条 / 阴影分离按钮；右下角的启动器打开右侧样式面板。
 */

/** 快速样式画廊一屏放得下的缩略块数（可视宽 272 = 7 块 × 32 + 6 个间隔 × 8）。 */
const QUICK_STYLE_VISIBLE = 7;

/** 滚动箭头的状态：两头都没得滚时整个不可用。 */
interface ScrollState {
  overflow: boolean;
  atStart: boolean;
  atEnd: boolean;
}

/** 开头的状态：到头了、没到底。 */
const NO_SCROLL: ScrollState = { overflow: false, atStart: true, atEnd: false };

/** 缩略图里的线宽：真实线宽按比例缩一点，太细 / 太粗都夹到看得清的范围。 */
const thumbStroke = (width: number) => Math.min(2.5, Math.max(0.6, width * 0.75));

/** 箭头在缩略图里的小样（三角形）。 */
function ThumbArrow({ forward, scale = 1 }: { forward: boolean; scale?: number }) {
  return (
    <path
      d="M0 0 -4 -4 -4 4Z"
      fill="currentColor"
      transform={`translate(${forward ? 30 : 1} 15.5) scale(${forward ? scale : -scale} ${scale})`}
    />
  );
}

function PatternThumb({ fill, id }: { fill: QuickStyle["fill"]; id: string }) {
  const tile = useTileCatalog().find((item) => item.style === fill.tile?.style);
  if (!tile || !fill.tile) return null;
  return (
    <defs>
      <pattern id={id} width={tile.width} height={tile.height} patternUnits="userSpaceOnUse">
        <rect width={tile.width} height={tile.height} fill={fill.tile.background} />
        {tile.shapes.map((shape, i) => (
          <path
            key={i}
            d={shape.d}
            fill={shape.stroke === null ? (fill.color ?? "none") : "none"}
            stroke={shape.stroke === null ? "none" : (fill.color ?? "none")}
            strokeWidth={shape.stroke ?? 0}
          />
        ))}
      </pattern>
    </defs>
  );
}

/** 一套快速样式的缩略图：按真实色值画填充、线条与文字色。 */
function QuickStyleThumb({
  preset,
  kind,
  gradientId,
}: {
  preset: QuickStyle;
  kind: ReturnType<typeof quickStyleKind>;
  gradientId: string;
}) {
  const { fill, stroke } = preset;
  const painted = fill.kind !== "none" && fill.opacity > 0;
  const solid = fill.kind === "solid";
  const paint = !painted ? "none" : solid ? (fill.color ?? "none") : `url(#${gradientId})`;
  // CSS 线性渐变的「角度」：0 自左向右、90 自上而下
  const radians = ((fill.gradient?.angle ?? 90) * Math.PI) / 180;
  const dx = Math.cos(radians) / 2;
  const dy = Math.sin(radians) / 2;
  const stroked = stroke.width > 0 && stroke.opacity > 0;
  const common = {
    fill: paint,
    fillOpacity: painted ? fill.opacity : undefined,
    stroke: stroked ? stroke.color : "none",
    strokeOpacity: stroked ? stroke.opacity : undefined,
    strokeWidth: stroked ? thumbStroke(stroke.width) : undefined,
    strokeDasharray: stroked
      ? (dashArray(stroke.dash, thumbStroke(stroke.width)) ?? undefined)
      : undefined,
  };
  if (kind === "connector") {
    return (
      <svg
        viewBox="0 0 31 31"
        width={31}
        height={31}
        aria-hidden="true"
        style={{ color: stroke.color }}
      >
        <line
          x1={4}
          y1={15.5}
          x2={27}
          y2={15.5}
          strokeLinecap={stroke.line_cap ?? "round"}
          {...common}
        />
        {stroked && preset.begin_arrow && preset.begin_arrow !== "none" && (
          <ThumbArrow scale={stroke.begin_arrow_scale ?? stroke.arrow_scale} forward={false} />
        )}
        {stroked && preset.end_arrow && preset.end_arrow !== "none" && (
          <ThumbArrow scale={stroke.end_arrow_scale ?? stroke.arrow_scale} forward />
        )}
      </svg>
    );
  }
  return (
    <svg viewBox="0 0 31 31" width={31} height={31} aria-hidden="true">
      {fill.tile && <PatternThumb fill={fill} id={gradientId} />}
      {painted && !solid && fill.gradient && (
        <defs>
          <linearGradient id={gradientId} x1={0.5 - dx} y1={0.5 - dy} x2={0.5 + dx} y2={0.5 + dy}>
            <stop offset="0" stopColor={fill.color ?? fill.gradient.to} />
            <stop offset="1" stopColor={fill.gradient.to} />
          </linearGradient>
        </defs>
      )}
      {kind === "text" ? (
        <>
          <rect x={3.5} y={8.5} width={24} height={14} rx={1.5} {...common} />
          <text
            x={15.5}
            y={19.2}
            textAnchor="middle"
            fontSize={9}
            fontWeight={600}
            fill={preset.text}
          >
            A
          </text>
        </>
      ) : (
        <>
          <rect x={0.5} y={0.5} width={30} height={30} rx={3} {...common} />
          <text x={15.5} y={19.5} textAnchor="middle" fontSize={11} fill={preset.text}>
            Abc
          </text>
        </>
      )}
    </svg>
  );
}

function GalleryTrigger({ label, disabled, open, toggle }: RibbonMenuTriggerProps) {
  return (
    <button
      type="button"
      className={cn(
        "flex h-palette-chip w-4 items-center justify-center rounded-sm text-tertiary hover:bg-menu-hover disabled:text-disabled",
        open && "bg-menu-hover",
      )}
      title={label}
      aria-label={label}
      aria-haspopup="menu"
      aria-expanded={open}
      disabled={disabled}
      onClick={toggle}
    >
      <Icon name="galleryMore" size={10} className="text-tertiary" />
    </button>
  );
}

type GalleryProps = {
  kind: ReturnType<typeof quickStyleKind>;
  presets: readonly QuickStyle[];
  disabled: boolean;
  current: QuickStyle | null;
  onPick: (preset: QuickStyle) => void;
};

function ExpandedStyles({ kind, presets, current, disabled, onPick }: GalleryProps) {
  const { t } = useTranslation();
  const close = useCloseRibbonMenu();
  const prefix = useId();
  const sel = selectionCaps(useEditorActions().scene);
  const [library, setLibrary] = useState<QuickStyleCatalog | null>(null);
  const [editing, setEditing] = useState(false);
  const [draft, rename] = useState<{ id: string; name: string }>();
  const [focusId, setFocusId] = useState<string>();
  function finishRename() {
    rename(undefined);
    setFocusId(draft?.id);
  }
  const [busy, setBusy] = useState(true);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let alive = true;
    savedStyles({ kind: "list" })
      .then(
        (next) => {
          if (alive) setLibrary(next);
        },
        () => {
          if (alive) setFailed(true);
        },
      )
      .finally(() => {
        if (alive) setBusy(false);
      });
    return () => {
      alive = false;
    };
  }, []);
  const load = async (req: SavedStyleRequest) => {
    if (busy) return;
    setBusy(true);
    setFailed(false);
    try {
      setLibrary(await savedStyles(req));
      if (req.kind === "save") setEditing(false);
      if (req.kind === "rename") finishRename();
      if (req.kind === "remove" && saved.length === 1) setEditing(false);
    } catch {
      setFailed(true);
    } finally {
      setBusy(false);
    }
  };
  const saved = library?.[kind] ?? [];
  const active = selectedQuickStyle(saved, sel);
  const grid = (items: readonly QuickStyle[], mine: boolean) => {
    const title = t(mine ? "ribbon.stylesMine" : "ribbon.stylesRecommended");
    if (mine && editing)
      return (
        <div role="group" aria-label={title} className="flex w-quick-gallery flex-col gap-1">
          {items.map((item, i) => {
            const name = item.name ?? title + " " + (i + 1);
            const label = t("ribbon.stylesRename", { index: i + 1 });
            const remove = t("ribbon.stylesRemove", { index: i + 1 });
            return (
              <div key={item.id} className="flex items-center gap-2">
                <QuickStyleThumb preset={item} kind={kind} gradientId={prefix + item.id} />
                {draft?.id === item.id ? (
                  <form
                    className="flex min-w-0 flex-1 gap-1"
                    onSubmit={(e) => {
                      e.preventDefault();
                      if (draft.name.trim())
                        void load({ kind: "rename", id: item.id, name: draft.name });
                    }}
                  >
                    <input
                      autoFocus
                      aria-label={label}
                      maxLength={60}
                      value={draft.name}
                      readOnly={busy}
                      className="h-8 min-w-0 flex-1 rounded-sm border bg-background px-2 outline-none focus:border-primary"
                      onFocus={(e) => e.target.select()}
                      onChange={(e) => rename({ id: item.id, name: e.currentTarget.value })}
                      onKeyDown={(e) => {
                        if (e.key === "Escape") {
                          e.stopPropagation();
                          if (!e.nativeEvent.isComposing && !busy) {
                            e.preventDefault();
                            finishRename();
                          }
                        }
                        if (e.key === "Enter" && e.nativeEvent.isComposing) e.preventDefault();
                      }}
                    />
                    <button
                      type="submit"
                      aria-label={t("common.confirm")}
                      disabled={busy || !draft.name.trim()}
                      className="grid h-8 w-8 place-items-center rounded-sm text-primary hover:bg-menu-hover disabled:text-disabled"
                    >
                      <Check size={16} />
                    </button>
                    <button
                      aria-label={t("common.cancel")}
                      type="button"
                      disabled={busy}
                      onClick={finishRename}
                      className="grid h-8 w-8 place-items-center rounded-sm hover:bg-menu-hover"
                    >
                      <X size={16} />
                    </button>
                  </form>
                ) : (
                  <>
                    <button
                      type="button"
                      aria-label={label}
                      title={name}
                      disabled={busy || !!draft}
                      autoFocus={focusId === item.id}
                      className="h-8 min-w-0 flex-1 truncate rounded-sm px-2 text-left hover:bg-menu-hover"
                      onClick={() => {
                        setFocusId(undefined);
                        rename({ id: item.id, name });
                      }}
                    >
                      {name}
                    </button>
                    <button
                      type="button"
                      aria-label={remove}
                      title={remove}
                      disabled={busy || !!draft}
                      className="grid h-8 w-8 place-items-center rounded-sm text-tertiary hover:bg-menu-hover hover:text-destructive"
                      onClick={() => void load({ kind: "remove", id: item.id })}
                    >
                      <X size={16} />
                    </button>
                  </>
                )}
              </div>
            );
          })}
        </div>
      );
    return (
      <div
        role="group"
        aria-label={title}
        className="grid grid-cols-7 gap-2"
        onKeyDown={(e) => {
          const delta = { ArrowUp: -7, ArrowDown: 7, ArrowLeft: -1, ArrowRight: 1 }[e.key];
          if (!delta) return;
          const nodes = Array.from(e.currentTarget.querySelectorAll("button"));
          const index = nodes.indexOf(e.target as HTMLButtonElement) + delta;
          if (!nodes[index]) return;
          e.preventDefault();
          e.stopPropagation();
          nodes[index].focus();
        }}
      >
        {items.map((item, i) => {
          const selected = item.id === (mine ? active : current)?.id;
          const name = item.name ?? title + " " + (i + 1);
          return (
            <button
              key={item.id}
              aria-pressed={selected}
              type="button"
              title={name}
              aria-label={name}
              data-autofocus={!mine && (current ? selected : i === 0) && !disabled ? "" : undefined}
              disabled={disabled || (busy && mine) || !!draft}
              onClick={() => {
                onPick(item);
                close();
              }}
              className={cn(
                "relative flex h-8 w-8 items-center justify-center rounded-sm hover:ring-1 hover:ring-primary disabled:opacity-50",
                selected && "ring-2 ring-primary ring-offset-2",
              )}
            >
              <QuickStyleThumb preset={item} kind={kind} gradientId={prefix + item.id} />
            </button>
          );
        })}
      </div>
    );
  };
  return (
    <div className="flex flex-col gap-3 px-3 pb-2 text-menu">
      <div className="pt-1 font-medium">{t("ribbon.stylesRecommended")}</div>
      {grid(presets, false)}
      <div className="flex items-center justify-between border-t border-border pt-2">
        <span className="font-medium">{t("ribbon.stylesMine")}</span>
        {!!saved.length && (
          <button
            type="button"
            className="text-xs text-primary"
            disabled={!!draft || busy}
            onClick={() => setEditing(!editing)}
          >
            {t(editing ? "ribbon.stylesDone" : "ribbon.stylesEdit")}
          </button>
        )}
      </div>
      {!!saved.length && grid(saved, true)}
      {failed ? (
        <div role="alert" className="w-quick-gallery text-xs text-destructive">
          {t("ribbon.stylesError")}
        </div>
      ) : (
        library &&
        !saved.length && (
          <p className="w-quick-gallery text-xs text-tertiary">{t("ribbon.stylesEmpty")}</p>
        )
      )}
      <button
        type="button"
        className="flex h-7 items-center gap-1 rounded-sm px-1 text-primary hover:bg-menu-hover disabled:text-disabled"
        disabled={!!draft || busy || sel.count !== 1 || !sel.focus || sel.focus.kind === "image"}
        onClick={() => sel.focus && void load({ kind: "save", element: sel.focus.id })}
      >
        <Plus size={14} />
        {t("ribbon.stylesSave")}
      </button>
    </div>
  );
}

/**
 * 快速样式画廊：带圆角外框，一屏 7 个缩略块，其余横向滚动；外框右端内侧的上下箭头
 * 各滚一格，预设比一屏多时才能点。当前套用的那一套高亮。
 */
function QuickStyleGallery({ presets, kind, current, disabled, onPick }: GalleryProps) {
  const { t } = useTranslation();
  const gradientId = useId();
  const trackRef = useRef<HTMLDivElement>(null);
  const [scroll, setScroll] = useState<ScrollState>(NO_SCROLL);
  // 首次测量前按最大宽度估计，之后以轨道真实溢出为准。
  const overflow = presets.length > QUICK_STYLE_VISIBLE;
  const [seen, setSeen] = useState(presets);
  // 预设换了（选择集从图形换成连接线…）：轨道回到开头
  if (presets !== seen) {
    setSeen(presets);
    setScroll(NO_SCROLL);
  }

  /** 滚到哪了：滚动的过程中由 scroll 事件报上来。 */
  const measure = useCallback(() => {
    const track = trackRef.current;
    if (!track) return;
    const max = track.scrollWidth - track.clientWidth;
    setScroll({
      overflow: track.clientWidth > 0 ? max > 0 : overflow,
      atStart: track.scrollLeft <= 1,
      atEnd: track.clientWidth > 0 && track.scrollLeft >= max - 1,
    });
  }, [overflow]);

  useEffect(() => {
    const track = trackRef.current;
    if (!track) return;
    const selected = current && track.children[presets.indexOf(current)];
    if (!selected) track.scrollLeft = 0;
    const reveal = () => {
      if (selected instanceof HTMLElement) {
        const left = selected.getBoundingClientRect().left - track.getBoundingClientRect().left;
        if (left < 4) track.scrollLeft += left - 4;
        else if (left + selected.offsetWidth + 4 > track.clientWidth)
          track.scrollLeft += left + selected.offsetWidth + 4 - track.clientWidth;
      }
      measure();
    };
    reveal();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(reveal);
    observer.observe(track);
    return () => observer.disconnect();
  }, [current, presets, measure]);

  const step = (direction: number) => {
    const track = trackRef.current;
    if (!track) return;
    // 两侧内边距的总和恰好等于格间距，一屏宽就是整组的步长。
    track.scrollBy?.({ left: direction * track.clientWidth, behavior: "smooth" });
  };
  const name = t("ribbon.quickStyle");
  const hint = t("ribbon.hint.quickStyle");
  const arrow =
    "flex h-palette-chip w-4 items-center justify-center rounded-sm text-tertiary hover:bg-secondary disabled:text-disabled disabled:hover:bg-transparent";

  return (
    <div className="quick-strip mt-1 flex h-14 shrink-0 items-center rounded-md border border-border pr-0.5 pl-1">
      <div
        ref={trackRef}
        onScroll={measure}
        className="gallery-track box-content flex w-quick-three shrink-0 snap-x snap-mandatory scroll-px-1 gap-quick-gap overflow-x-auto p-1 xl:w-quick-four styles5:w-quick-five styles6:w-quick-six styles7:w-quick-gallery"
      >
        {presets.map((preset, index) => {
          const active = preset.id === current?.id;
          return (
            <button
              key={preset.id}
              type="button"
              aria-description={hint}
              aria-label={`${name} ${index + 1}`}
              aria-pressed={active}
              disabled={disabled}
              onClick={() => onPick(preset)}
              className={cn(
                "flex h-quick-thumb w-quick-thumb shrink-0 snap-start items-center justify-center rounded-sm disabled:border disabled:border-scrollbar-thumb disabled:bg-background disabled:text-ribbon-arrow",
                active ? "ring-2 ring-primary ring-offset-1" : "enabled:hover:ring-1 enabled:hover:ring-primary",
              )}
            >
              {disabled ? (
                <span aria-hidden className="font-medium">Abc</span>
              ) : (
                <QuickStyleThumb preset={preset} kind={kind} gradientId={gradientId + preset.id} />
              )}
            </button>
          );
        })}
      </div>
      <div className="flex h-full w-4 shrink-0 flex-col items-stretch justify-center">
        <button
          type="button"
          title={t("ribbon.quickStyleGalleryPrev")}
          aria-label={t("ribbon.quickStyleGalleryPrev")}
          disabled={disabled || !(scroll.overflow || overflow) || scroll.atStart}
          onClick={() => step(-1)}
          className={arrow}
        >
          <Icon name="menuTriangle" size={10} className="rotate-180 text-tertiary" />
        </button>
        <button
          type="button"
          title={t("ribbon.quickStyleGalleryNext")}
          aria-label={t("ribbon.quickStyleGalleryNext")}
          disabled={disabled || !(scroll.overflow || overflow) || scroll.atEnd}
          onClick={() => step(1)}
          className={arrow}
        >
          <Icon name="menuTriangle" size={10} className="text-tertiary" />
        </button>
        <RibbonMenu
          searchCommand="home.quickStyle"
          label={t("ribbon.stylesMore")}
          pinTitle={name}
          trigger={GalleryTrigger}
          align="end"
          popupClassName="px-0 pt-0"
        >
          <ExpandedStyles
            key={kind}
            kind={kind}
            presets={presets}
            current={current}
            disabled={disabled}
            onPick={onPick}
          />
        </RibbonMenu>
      </div>
    </div>
  );
}

/** 「开始」选项卡的样式组。 */
function useQuickStyleGallery(): GalleryProps {
  const actions = useEditorActions();
  const sel = selectionCaps(actions.scene);
  const caps = styleCaps(sel);
  const kind = quickStyleKind(sel);
  const presets = actions.quickStyles?.[kind] ?? [];
  const current = caps.quickStyle ? selectedQuickStyle(presets, sel) : null;
  const apply = (preset: QuickStyle) => {
    const stroke = strokePatchOf(preset.stroke);
    // 预设的缺省值也要覆盖选区里已自定义的线端。
    if (sel.items.some((item) => item.compound)) stroke.compound ??= "single";
    if (!stroke.line_gradient && sel.items.some((item) => item.stroke_gradient))
      stroke.clear_line_gradient = true;
    if (sel.items.some((item) => item.line_cap)) stroke.line_cap ??= "round";
    if (
      sel.items.some((item) => item.arrow_scale || item.begin_arrow_scale || item.end_arrow_scale)
    ) {
      stroke.arrow_scale ??= 1;
    }
    // 一次下发填充、线条、文字色（连接线类还带两端的箭头）：一步撤销
    actions.setStyle(
      styleChange({
        fill: preset.fill,
        stroke,
        begin_arrow: preset.begin_arrow,
        end_arrow: preset.end_arrow,
        text_color: preset.text,
      }),
    );
    actions.rememberLastUsed({ fill: preset.fill, stroke });
  };
  return { presets, kind, current, disabled: !caps.quickStyle, onPick: apply };
}

export function QuickStylePicker() {
  const gallery = useQuickStyleGallery();
  return <ExpandedStyles key={gallery.kind} {...gallery} />;
}

export function StyleGroup() {
  const { t } = useTranslation();
  const actions = useEditorActions();
  const gallery = useQuickStyleGallery();
  return (
    <RibbonGroup
      label={t("ribbon.groups.styles")}
      launcher={{
        label: t("ribbon.openStylePanel"),
        onClick: () => actions.openPanel("style"),
      }}
    >
      <QuickStyleGallery {...gallery} />
      <div className="style-tools flex flex-col pt-0.5">
        <FillMenu />
        <LineMenu />
        <ShadowMenu />
      </div>
    </RibbonGroup>
  );
}
