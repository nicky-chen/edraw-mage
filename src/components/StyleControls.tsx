import type { styleSelection } from "@/lib/styleSelection";
import type { FillTone } from "@/lib/types/bindings/FillTone";
import { PropertyColor, PropertyPercent } from "./PropertyFields";
import { useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";

import { PickFeedback, useAfterPick } from "@/components/AfterPick";
import { TileStyleGrid } from "@/components/TileStyleGrid";
import { NumberField } from "@/components/ui/NumberField";
import documentColors from "@/lib/documentColors.json";
import { defaultTileStyleOf, tiledFill, tilesOfKind, useTileCatalog } from "@/lib/fillTiles";
import {
  ARROWHEADS,
  ARROW_SCALES,
  LINE_CAPS,
  COMPOUND_LINES,
  GRADIENT_DEFAULT_ANGLE,
  LINE_DASHES,
  LINE_WIDTHS,
  LINE_WIDTH_MAX,
  LINE_WIDTH_MIN,
  ROTATION_STEP,
  STANDARD_COLOR_COLUMNS,
  dashArray,
  fillWithOpacity,
  gradientFill,
  monoEnd,
  normalizeHexColor,
  round2,
  shadeColor,
  solidFill,
  themeColorColumns,
  themeColorRows,
  toOpacity,
  toTransparency,
} from "@/lib/styleOptions";
import type { Arrowhead } from "@/lib/types/bindings/Arrowhead";
import type { DashStyle } from "@/lib/types/bindings/DashStyle";
import type { Fill } from "@/lib/types/bindings/Fill";
import type { FillKind } from "@/lib/types/bindings/FillKind";
import type { ShadowKind } from "@/lib/types/bindings/ShadowKind";
import type { StrokePatch } from "@/lib/types/bindings/StrokePatch";
import type { TileStyle } from "@/lib/types/bindings/TileStyle";
import { cn } from "@/lib/utils";

import { ColorSwatch, SwatchGrid, swatchButtonClass } from "./SwatchGrid";

/**
 * 样式的共用控件：分区色板、选项组、填充类型、还没做的项、滑杆 + 百分比步进。
 * 功能区弹层与右侧面板都从这里取，不互相依赖（架构策略里 ribbon 与 panels 互不 import）。
 * 颜色都是文档数据（引擎下发的主题颜色、documentColors 的标准色池），走内联 style。
 */

export { PickFeedback, useAfterPick };

/** 图案 / 纹理起步用的默认前景色（文档数据，与引擎补默认值的逻辑一致）。 */
const TILE_DEFAULT_FOREGROUND = documentColors.fillTiles.foreground;

const sameColor = (a: string | null | undefined, b: string | null | undefined) =>
  !!a && !!b && a.toLowerCase() === b.toLowerCase();

/** 「无颜色」格：白底 + 一道斜线。 */
function NoneSwatch({
  label,
  active,
  compact,
  disabled,
  onClick,
}: {
  label: string;
  active: boolean;
  compact: boolean;
  disabled: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      title={label}
      aria-label={label}
      aria-pressed={active}
      disabled={disabled}
      onClick={onClick}
      className={cn(
        "flex items-center justify-center",
        swatchButtonClass(active, compact ? "sm" : "md"),
      )}
    >
      <svg viewBox="0 0 16 16" className="h-full w-full" aria-hidden="true">
        <path d="M2.5 13.5 13.5 2.5" className="stroke-foreground" strokeWidth="1" />
      </svg>
    </button>
  );
}

/**
 * 分区色板：「无颜色」一格 + 主题颜色（按基准色分列、由浅到深分行）+ 标准颜色（按色相族分列）。
 * 这是取色的唯一调用点：换通用颜色菜单时只替换这一个组件。
 */
export function StyleColorSwatches({
  themeColors,
  standardColors,
  value,
  noneLabel,
  noneActive = false,
  onPick,
  onPickNone,
  disabled = false,
  compact = false,
}: {
  /** 引擎下发的主题颜色：按基准色分组、每组 5 档（亮 → 暗）。 */
  themeColors: readonly string[];
  /** 标准颜色：按行存，每行一个亮度档、每列一个色相族。 */
  standardColors: readonly string[];
  /** 当前值：这个色块高亮；没有、或多选时不一致就不传。 */
  value?: string | null;
  /** 第一格「无颜色」的名称（「无填充」「无线条」）；不给就没有这一格。 */
  noneLabel?: string;
  /** 当前是无颜色。 */
  noneActive?: boolean;
  onPick: (color: string) => void;
  /** 点「无颜色」；没给时那一格不响应。 */
  onPickNone?: () => void;
  disabled?: boolean;
  /** 紧凑：功能区弹层里色块小一档、整体窄一档。 */
  compact?: boolean;
}) {
  const { t } = useTranslation();
  const after = useAfterPick();
  const current = value ?? null;
  const themeRows = themeColorRows(themeColors);
  const swatch = (color: string) => (
    <ColorSwatch
      key={color}
      color={color}
      active={sameColor(color, current)}
      disabled={disabled}
      size={compact ? "sm" : "md"}
      onPick={(picked) => {
        onPick(picked);
        after();
      }}
    />
  );
  return (
    <div
      className={cn(
        "flex flex-col gap-2",
        compact ? "w-60" : "w-full",
        disabled && "pointer-events-none opacity-60",
      )}
    >
      {noneLabel && (
        <SwatchGrid columns={1} count={1}>
          <NoneSwatch
            label={noneLabel}
            active={noneActive}
            compact={compact}
            disabled={disabled}
            onClick={() => {
              onPickNone?.();
              after();
            }}
          />
        </SwatchGrid>
      )}
      {themeRows.length > 0 && (
        <div role="group" aria-label={t("ribbon.style.themeColors")}>
          <SwatchGrid columns={themeColorColumns(themeColors)} count={themeRows.length}>
            {themeRows.map(swatch)}
          </SwatchGrid>
        </div>
      )}
      {standardColors.length > 0 && (
        <div role="group" aria-label={t("ribbon.style.standardColors")}>
          <SwatchGrid columns={STANDARD_COLOR_COLUMNS} count={standardColors.length}>
            {standardColors.map(swatch)}
          </SwatchGrid>
        </div>
      )}
    </div>
  );
}

/** 选项：值、显示名，可选图标。 */
export interface StyleChoice<T> {
  value: T;
  label: string;
  icon?: ReactNode;
}

/**
 * 选项组：一排互斥的小按钮（线宽 / 线型 / 箭头 / 填充类型），当前值高亮。
 * `value` 为 null 表示「没有当前值」（没选中，或多选时不一致）：不高亮任何一项。
 */
export function ChoiceGroup<T extends string | number>({
  choices,
  value,
  onPick,
  disabled = false,
  label,
  className,
}: {
  choices: readonly StyleChoice<T>[];
  value: T | null | undefined;
  onPick: (value: T) => void;
  disabled?: boolean;
  /** 组的无障碍名称。 */
  label: string;
  className?: string;
}) {
  const after = useAfterPick();
  return (
    <div
      role="group"
      aria-label={label}
      className={cn("flex flex-wrap gap-1", disabled && "opacity-60", className)}
    >
      {choices.map((choice) => {
        const active = choice.value === value;
        return (
          <button
            key={String(choice.value)}
            type="button"
            title={choice.label}
            aria-label={choice.label}
            aria-pressed={active}
            disabled={disabled}
            onClick={() => {
              onPick(choice.value);
              after();
            }}
            className={cn(
              "flex min-w-7 items-center justify-center gap-1 rounded-sm border px-2 py-0.5 text-xs text-foreground",
              active
                ? "border-primary bg-accent text-primary"
                : "border-border hover:border-primary",
            )}
          >
            {choice.icon}
            {choice.label}
          </button>
        );
      })}
    </div>
  );
}

/** 还没做的项的摆法：单选里的一项、列表里的一行、一排小方块里的一个。 */
export type ComingSoonKind = "radio" | "item" | "chip";

/**
 * 还没做的项（单色渐变填充、图案填充、内阴影…）：摆出来但置灰，提示统一是「即将推出」。
 * `radio` 是填充类型这类单选里的一项，`item` 是列表里的一行，`chip` 是一排小方块里的一个。
 */
export function ComingSoon({ label, kind }: { label: string; kind: ComingSoonKind }) {
  const { t } = useTranslation();
  const hint = t("ribbon.comingSoon");
  if (kind === "chip") {
    return (
      <span
        aria-disabled="true"
        title={`${label}（${hint}）`}
        className="inline-flex items-center rounded-sm border border-border px-2 py-0.5 text-xs text-disabled"
      >
        {label}
      </span>
    );
  }
  if (kind === "item") {
    return (
      <div
        role="menuitem"
        aria-disabled="true"
        title={`${label}（${hint}）`}
        className="flex w-full items-center rounded-sm px-2 py-1 text-left text-xs text-disabled"
      >
        {label}
      </div>
    );
  }
  return (
    <div
      role="radio"
      aria-checked={false}
      aria-disabled="true"
      title={`${label}（${hint}）`}
      className="flex items-center gap-1.5 py-0.5 text-left text-xs text-disabled"
    >
      <span className="flex h-3 w-3 items-center justify-center rounded-full border border-disabled" />
      {label}
    </div>
  );
}

export function FillKindChoices({
  picture,
  value,
  onPick,
  disabled = false,
  panel = false,
}: {
  value: FillKind | "mono" | null;
  picture?: boolean;
  onPick: (kind: FillKind | "mono") => void;
  disabled?: boolean;
  panel?: boolean;
}) {
  const { t } = useTranslation();
  const options = [
    ["none", t("ribbon.style.fillNone")],
    ["solid", t("ribbon.style.fillSolid")],
    ["gradient", t("ribbon.style.fillGradient")],
    ["mono", t("ribbon.style.fillMonoGradient")],
    ["pattern", t("ribbon.style.fillPattern")],
    ["texture", picture ? t("ribbon.style.pictureTexture") : t("ribbon.style.fillTexture")],
  ] as const;
  return (
    <PaintChoices label={t("ribbon.style.fillType")} options={options} value={value}
      onPick={onPick} disabled={disabled} panel={panel} />
  );
}

function PaintChoices<T extends string>({ label, options, value, onPick, disabled, panel }: {
  label: string;
  options: readonly (readonly [T, string])[];
  value: T | null;
  onPick: (kind: T) => void;
  disabled: boolean;
  panel: boolean;
}) {
  const after = useAfterPick();
  return (
    <div
      role={panel ? "group" : "radiogroup"}
      aria-label={label}
      className="flex flex-col"
    >
      {options.map(([kind, label]) => (
        <button
          key={kind}
          type="button"
          {...(panel
            ? { "aria-pressed": value === kind }
            : { role: "radio", "aria-checked": value === kind })}
          disabled={disabled}
          onClick={() => {
            onPick(kind);
            if (kind === "none") after();
          }}
          className={cn(
            "flex h-8 items-center gap-2 rounded-sm text-left text-xs enabled:hover:bg-menu-hover disabled:text-disabled",
            panel ? "px-1 text-menu" : "px-1.5",
          )}
        >
          <span
            className={cn(
              "flex h-3.5 w-3.5 shrink-0 items-center justify-center rounded-full border",
              value === kind
                ? disabled
                  ? "border-disabled bg-disabled"
                  : "border-primary bg-primary"
                : "border-border bg-background",
            )}
          >
            {value === kind && <span className="h-1.5 w-1.5 rounded-full bg-background" />}
          </span>
          {label}
        </button>
      ))}
    </div>
  );
}

/**
 * 阴影种类（右侧面板用）：向外投影 / 内阴影 / 透视阴影。参数（颜色、不透明度、模糊、偏移）
 * 各种类共用，换种类只改 `shadow_kind`。
 */
export function ShadowKindChoices({
  value,
  onPick,
  disabled = false,
}: {
  value: ShadowKind | null;
  onPick: (kind: ShadowKind) => void;
  disabled?: boolean;
}) {
  const { t } = useTranslation();
  const after = useAfterPick();
  const options: Array<{ kind: ShadowKind; label: string }> = [
    { kind: "outer", label: t("ribbon.style.shadowOn") },
    { kind: "inner", label: t("ribbon.style.shadowInner") },
    { kind: "perspective", label: t("ribbon.style.shadowPerspective") },
  ];
  return (
    <div
      role="radiogroup"
      aria-label={t("panel.shadowKind")}
      className={cn("flex flex-col items-start gap-0.5", disabled && "opacity-60")}
    >
      {options.map((option) => {
        const active = option.kind === value;
        return (
          <button
            key={option.kind}
            type="button"
            role="radio"
            aria-checked={active}
            title={option.label}
            aria-label={option.label}
            disabled={disabled}
            onClick={() => {
              onPick(option.kind);
              after();
            }}
            className={cn(
              "flex items-center gap-1.5 rounded-sm px-1 py-0.5 text-xs hover:bg-secondary",
              active ? "text-primary" : "text-foreground",
            )}
          >
            <span
              className={cn(
                "flex h-3 w-3 items-center justify-center rounded-full border",
                active ? "border-primary" : "border-muted-foreground",
              )}
            >
              {active && <span className="h-1.5 w-1.5 rounded-full bg-primary" />}
            </span>
            {option.label}
          </button>
        );
      })}
    </div>
  );
}

/**
 * 滑杆 + 百分比步进（亮度 / 透明度 / 阴影的不透明度）。
 * 拖动时本地先走，引擎回显的值追上草稿才清掉：请求往返之间滑杆不会弹回。
 */
export function SliderField({
  label,
  value,
  min = 0,
  max = 100,
  step = 1,
  onCommit,
  disabled = false,
  className,
}: {
  label: string;
  /** 当前值（百分比，整数）。 */
  value: number;
  min?: number;
  max?: number;
  step?: number;
  onCommit: (value: number) => void;
  disabled?: boolean;
  className?: string;
}) {
  const [draft, setDraft] = useState<number | null>(null);
  const [seen, setSeen] = useState(value);
  // 外面的值变了（引擎回显追上了，或者别处改了值、换了选中元素）：草稿作废，显示外面的值
  if (value !== seen) {
    setSeen(value);
    setDraft(null);
  }
  const shown = draft ?? value;
  const clamp = (next: number) => Math.min(max, Math.max(min, Math.round(next)));
  const commit = (next: number) => {
    const rounded = clamp(next);
    setDraft(rounded);
    if (rounded !== value) onCommit(rounded);
  };
  return (
    <div
      className={cn(
        "flex items-center gap-2 text-xs text-foreground",
        disabled && "opacity-60",
        className,
      )}
    >
      <span className="w-12 shrink-0">{label}</span>
      <input
        type="range"
        aria-label={label}
        min={min}
        max={max}
        step={step}
        disabled={disabled}
        value={shown}
        onChange={(event) => commit(Number(event.target.value))}
        className="min-w-0 flex-1 accent-primary"
      />
      <NumberField
        label={label}
        value={shown}
        min={min}
        max={max}
        step={step}
        disabled={disabled}
        hideLabel
        onCommit={commit}
      />
    </div>
  );
}

/**
 * 亮度滑杆（−100–100）：拖动时以按下那一刻的颜色为底色变亮 / 变暗，松手回到 0。
 * 「亮度」不是文档里的属性，文档只记算出来的颜色，所以它是个纯视图：换了个选中元素就归零。
 */
export function BrightnessSlider({
  base,
  disabled = false,
  onCommit,
}: {
  /** 底色（当前填充色）。 */
  base: string;
  disabled?: boolean;
  /** 拖动过程中每变一步给出算出来的颜色。 */
  onCommit: (color: string) => void;
}) {
  const { t } = useTranslation();
  const label = t("ribbon.style.brightness");
  // 按下那一刻的底色：拖动期间 `base` 跟着每一步的结果变，要按住起点才不会越拖越偏
  const [saved, setSaved] = useState(base);
  const [held, setHeld] = useState(false);
  const [value, setValue] = useState(0);
  // 换了底色（换了选中元素、取了别的颜色）而且没在拖：回到 0
  if (!held && base !== saved) {
    setSaved(base);
    setValue(0);
  }
  const hold = () => {
    setSaved(base);
    setHeld(true);
  };
  const release = () => setHeld(false);
  return (
    <div
      className={cn("flex items-center gap-2 text-xs text-foreground", disabled && "opacity-60")}
    >
      <span className="w-12 shrink-0">{label}</span>
      <input
        type="range"
        aria-label={label}
        min={-100}
        max={100}
        step={1}
        disabled={disabled}
        value={value}
        onPointerDown={hold}
        onKeyDown={hold}
        onPointerUp={release}
        onPointerCancel={release}
        onMouseUp={release}
        onKeyUp={release}
        onBlur={release}
        onChange={(event) => {
          const next = Number(event.target.value);
          setValue(next);
          onCommit(shadeColor(held ? saved : base, next));
        }}
        className="min-w-0 flex-1 accent-primary"
      />
      <span className="w-16 shrink-0 text-right tabular-nums text-foreground">
        {value > 0 ? `+${value}` : value}
      </span>
    </div>
  );
}

/** 小标题（颜色、粗细、虚线…）：功能区弹层与面板共用。 */
function Caption({ children }: { children: ReactNode }) {
  return <div className="text-tertiary">{children}</div>;
}

/** 线型的小样：一段按该线型画的线。 */
export function DashGlyph({ dash }: { dash: DashStyle }) {
  const pattern = dashArray(dash, 2);
  return (
    <svg viewBox="0 0 28 8" width={28} height={8} fill="none" aria-hidden="true">
      <path
        d="M1 4h26"
        stroke="currentColor"
        strokeWidth={2}
        strokeDasharray={pattern ?? undefined}
      />
    </svg>
  );
}

/** 线宽的小样：一段该粗细的线。 */
export function WidthGlyph({ width }: { width: number }) {
  return (
    <svg viewBox="0 0 28 8" width={28} height={8} fill="none" aria-hidden="true">
      <path d="M1 4h26" stroke="currentColor" strokeWidth={Math.min(4, Math.max(0.75, width))} />
    </svg>
  );
}

/** 箭头的小样：一段线 + `end` 那一端的箭头（起点箭头画在左端）。 */
export function ArrowGlyph({ kind, end = "end" }: { kind: Arrowhead; end?: "begin" | "end" }) {
  return (
    <svg viewBox="0 0 28 8" width={28} height={8} fill="none" aria-hidden="true">
      <g transform={end === "begin" ? "scale(-1 1) translate(-28 0)" : undefined}>
        <path
          d={kind.startsWith("er_") ? "M1 4H15" : kind.startsWith("hollow_") ? "M1 4H19" : "M1 4h22"}
          stroke="currentColor"
          strokeWidth={1.5}
        />
        {kind === "hollow_triangle" && (
          <path d="M19 1 26 4 19 7Z" stroke="currentColor" strokeWidth={1.25} />
        )}
        {kind === "hollow_diamond" && (
          <path d="M19 4 23 1 27 4 23 7Z" stroke="currentColor" strokeWidth={1.25} />
        )}
        {kind.startsWith("er_") && (
          <g stroke="currentColor" strokeWidth={1.25}>
            {kind === "er_optional" || kind === "er_many" ? (
              <circle cx={17.5} cy={4} r={2.5} />
            ) : (
              <path d="M15 4H20 M18 0.5V7.5" />
            )}
            <path d="M20 4H27" />
            <path d={kind === "er_many" || kind === "er_one_many" ? "M27 1 21 4 27 7" : "M23 0.5V7.5"} />
          </g>
        )}
        {kind === "triangle" && <path d="M22.5 0.5 27 4 22.5 7.5Z" fill="currentColor" />}
        {kind === "open" && (
          <path d="M21 0.5 25.5 4 21 7.5" stroke="currentColor" strokeWidth={1.5} />
        )}
        {kind === "stealth" && <path d="M22.5 0.5 27 4 22.5 7.5 24 4Z" fill="currentColor" />}
        {kind === "diamond" && <path d="M23 1.5 25.5 4 23 6.5 20.5 4Z" fill="currentColor" />}
        {kind === "circle" && <circle cx={24} cy={4} r={2.5} fill="currentColor" />}
      </g>
    </svg>
  );
}

/** 填充编辑里色板当前改的是哪一端：渐变的起始 / 终止色，图案 / 纹理的前景 / 背景色。 */
type FillEnd = "from" | "to" | "foreground" | "background";

/**
 * 填充编辑：填充类型 → 分区色板 → 亮度 → 透明度。渐变多出起始 / 终止颜色与角度；
 * 图案 / 纹理多出样式网格与前景 / 背景色的切换。每次改动都给出改完的整套填充。
 * `value` 为 null（没选中）时整块置灰、不高亮。
 */
export function FillEditor({
  onPickImage,
  value,
  fallbackColor,
  fallbackForeground,
  themeColors,
  standardColors,
  disabled = false,
  compact = false,
  mixed, mixedOpacity, hasFill, onOpacity,
  kindControl = "radio",
  onChange,
}: {
  /** 回显对象当前的填充；没选中为 null。 */
  value: Fill | null;
  /** 从「无填充」切到单色 / 渐变、或者给没有填充的元素取色时用的颜色；也是图案 / 纹理的默认背景色。 */
  fallbackColor: string;
  /** 图案 / 纹理起步用的前景色（默认取当前主题的线条色）。 */
  fallbackForeground?: string;
  themeColors: readonly string[];
  standardColors: readonly string[];
  disabled?: boolean;
  compact?: boolean;
  /** 面板只在填充生效时显示详细属性。 */
  mixed?: boolean;
  mixedOpacity?: boolean;
  hasFill?: boolean;
  onOpacity?: (opacity: number) => void;
  onPickImage?: (value: Fill) => void;
  kindControl?: "radio" | "segments";
  onChange: (fill: Fill) => void;
}) {
  const { t } = useTranslation();
  const tiles = useTileCatalog();
  // 打开图片/纹理选择区时保留原填充。只有选定图片或纹理才提交。
  const [choosing, setChoosing] = useState<FillKind | null>(null);
  const picture = value?.kind === "image" ? value.image : undefined;
  const pictureSection = !!onPickImage && (choosing === value?.kind || (!mixed && (!!picture || value?.kind === "texture")));
  // 色板改的是哪一端（渐变的起始 / 终止，图案 / 纹理的前景 / 背景）
  const [end, setEnd] = useState<FillEnd>("from");
  const off = disabled || value === null;
  const gradient = value?.kind === "gradient" ? value.gradient : null;
  const tiled = value && (value.kind === "pattern" || value.kind === "texture") ? value : null;
  const tileStyle = tiled?.tile?.style ?? null;
  const mono = !!value?.color && gradient?.to === monoEnd(value.color);
  // 换填充类型时把「改哪一端」归位：渐变默认改起始色，图案 / 纹理默认改前景色
  const activeEnd: FillEnd = tiled
    ? end === "background"
      ? "background"
      : "foreground"
    : gradient && !mono && end === "to"
      ? "to"
      : "from";
  const foregroundFallback = fallbackForeground ?? TILE_DEFAULT_FOREGROUND;
  const current = tiled
    ? activeEnd === "background"
      ? (tiled.tile?.background ?? null)
      : (tiled.color ?? null)
    : gradient && activeEnd === "to"
      ? gradient.to
      : (value?.color ?? null);
  const baseColor =
    current ??
    (tiled ? (activeEnd === "background" ? fallbackColor : foregroundFallback) : fallbackColor);

  const secondary = activeEnd === "to" || activeEnd === "background";
  const tone = secondary ? value?.end_tone : value?.tone;
  const original = tone?.base ?? baseColor;
  const pickColor = (color: string, tint?: FillTone) => {
    const send = (next: Fill) => {
      const key = secondary ? "end_tone" : "tone";
      if (tint?.percent) next[key] = tint;
      else delete next[key];
      onChange(next);
    };
    if (!value || value.kind === "none") {
      send(solidFill(color));
    } else if (tiled) {
      if (activeEnd === "background") {
        send({
          ...tiled,
          tile: { style: tileStyle ?? defaultTileStyleOf(tiled.kind), background: color },
        });
      } else {
        send({ ...tiled, color });
      }
    } else if (mono && gradient) {
      send({ ...value, color, gradient: { ...gradient, to: monoEnd(color) } });
    } else if (gradient && activeEnd === "to") {
      send({ ...value, gradient: { to: color, angle: gradient.angle } });
    } else {
      send({ ...value, color });
    }
  };
  const pickKind = (kind: FillKind | "mono") => {
    if (!value || off) return;
    if (kind === "image") return;
    if (kind === "texture" && onPickImage) {
      setChoosing(value.kind);
      return;
    }
    setChoosing(null);
    const currentKind = mono ? "mono" : value.kind;
    if (kind === currentKind) {
      // 混选允许用回显对象统一外观，单选重按则保留正在编辑的色端。
      if (mixed) onChange(value);
      return;
    }
    setEnd("from");
    if (kind === "none") {
      onChange({ kind: "none", color: null, opacity: 1, gradient: null });
      return;
    }
    const primary = value.color ?? fallbackColor;
    const retain = (next: Fill) => {
      next.opacity = value.opacity;
      if (value.tone && next.color === value.color) next.tone = value.tone;
      onChange(next);
    };
    if (kind === "solid") {
      retain(solidFill(primary));
    } else if (kind === "gradient" || kind === "mono") {
      const to = kind === "mono" ? monoEnd(primary) : shadeColor(primary, -45);
      retain(gradientFill(primary, to, gradient?.angle ?? GRADIENT_DEFAULT_ANGLE));
    } else {
      // 纹理与图案的样式目录互不相通，换族时仅复用前后景。
      const background = tiled?.tile?.background ?? fallbackColor;
      const foreground = value.color ?? foregroundFallback;
      const sameColor =
        normalizeHexColor(foreground) !== null &&
        normalizeHexColor(foreground) === normalizeHexColor(background);
      const next = tiledFill(kind, defaultTileStyleOf(kind),
        sameColor ? foregroundFallback : foreground, background);
      if (tiled?.end_tone) next.end_tone = tiled.end_tone;
      retain(next);
    }
  };
  const pickTileStyle = (style: TileStyle) => {
    if (pictureSection) {
      setChoosing(null);
      const texture = tiled?.kind === "texture" ? tiled : tiledFill("texture", style, foregroundFallback, fallbackColor);
      onChange({...texture, opacity: value?.opacity ?? 1, tile: {style, background: texture.tile?.background ?? fallbackColor}});
      return;
    }
    if (!tiled) return;
    onChange({ ...tiled, tile: { style, background: tiled.tile?.background ?? fallbackColor } });
  };
  const endButton = (which: FillEnd, label: string, color: string | null) => (
    <button
      key={which}
      type="button"
      title={label}
      aria-label={label}
      aria-pressed={activeEnd === which}
      disabled={off}
      onClick={() => setEnd(which)}
      className={cn(
        "flex items-center gap-1 rounded-sm px-1.5 py-0.5 text-xs hover:bg-secondary",
        activeEnd === which ? "bg-accent text-primary" : "text-foreground",
      )}
    >
      <span
        className="h-3 w-3 rounded-sm border border-border"
        style={{ backgroundColor: color ?? undefined }}
      />
      {label}
    </button>
  );

  return (
    <div className={cn("flex flex-col gap-2", off && "opacity-60")}>
      <FillKindChoices
        panel={kindControl === "segments"}
        picture={!!onPickImage}
        value={pictureSection ? "texture" : mixed ? null : mono ? "mono" : (value?.kind ?? (kindControl === "segments" ? "none" : null))}
        onPick={pickKind}
        disabled={off}
      />
      {pictureSection && value && !off && (
        <>
          <button type="button" className="h-7 rounded-sm border border-border text-xs hover:border-primary"
            onClick={() => onPickImage?.(value)}>
            {picture ? t("image.replace") : t("ribbon.backgroundImage.pick")}
          </button>
          {picture && !mixed && (
            <>
              <ChoiceGroup
                label={t("ribbon.style.pictureTexture")}
                choices={ (["stretch","tile","center"] as const).map(fit => ({
                  value: fit, label: t(`ribbon.backgroundImage.${fit}`),
                }))}
                value={picture.fit}
                onPick={fit => onChange({...value, image:{...picture,fit}})}
              />
              <PropertyPercent label={t("ribbon.style.transparency")} value={toTransparency(value.opacity)}
                onCommit={percent => onOpacity ? onOpacity(toOpacity(percent)) : onChange(fillWithOpacity(value, toOpacity(percent)))} />
            </>
          )}
          {(mixed || value.kind !== "texture") && (
            <>
              <Caption>{t("ribbon.style.effects.textureStyle")}</Caption>
              <TileStyleGrid tiles={tilesOfKind(tiles, "texture")} value={null} foreground={foregroundFallback}
                background={fallbackColor} label={t("ribbon.style.effects.textureStyle")} onPick={pickTileStyle} disabled={off}/>
            </>
          )}
        </>
      )}
      {mixed && !pictureSection && (
        <div className="px-1 text-xs text-tertiary">
          {t("ribbon.style.mixedValues")}
          {hasFill && onOpacity && <PropertyPercent
            label={t("ribbon.style.transparency")}
            mixed={mixedOpacity}
            value={toTransparency(value?.opacity ?? 1)}
            onCommit={percent => onOpacity(toOpacity(percent))}
          />}
        </div>
      )}
      {!mixed && (!pictureSection || value?.kind === "texture") && (kindControl !== "segments" || (!off && value?.kind !== "none")) && (
        <>
          {tiled && (
            <>
              <Caption>
                {t(
                  tiled.kind === "texture"
                    ? "ribbon.style.effects.textureStyle"
                    : "ribbon.style.effects.patternStyle",
                )}
              </Caption>
              <TileStyleGrid
                tiles={tilesOfKind(tiles, tiled.kind)}
                value={tileStyle}
                foreground={tiled.color ?? foregroundFallback}
                background={tiled.tile?.background ?? fallbackColor}
                label={t(
                  tiled.kind === "texture"
                    ? "ribbon.style.effects.textureStyle"
                    : "ribbon.style.effects.patternStyle",
                )}
                onPick={pickTileStyle}
                disabled={off}
              />
            </>
          )}
          {kindControl === "segments" ? (
            <div className="px-1">
              <PropertyColor
                key={"color-" + activeEnd}
                color={baseColor}
                themeColors={themeColors}
                onPick={pickColor}
              />
              <PropertyPercent
                key={activeEnd}
                label={t("ribbon.style.brightness")}
                min={-100}
                value={tone?.percent ?? 0}
                onCommit={(amount) =>
                  pickColor(amount ? shadeColor(original, amount) : original, {
                    base: original,
                    percent: amount,
                  })
                }
              />
              <PropertyPercent
                label={t("ribbon.style.transparency")}
                value={toTransparency(value?.opacity ?? 1)}
                onCommit={(percent) =>
                  onOpacity ? onOpacity(toOpacity(percent)) : value && onChange(fillWithOpacity(value, toOpacity(percent)))
                }
              />
            </div>
          ) : (
            <>
              <Caption>{t("ribbon.style.color")}</Caption>
              <StyleColorSwatches
                themeColors={themeColors}
                standardColors={standardColors}
                compact={compact}
                value={value && value.kind !== "none" ? current : null}
                noneLabel={t("ribbon.style.fillNone")}
                noneActive={value?.kind === "none"}
                onPick={pickColor}
                onPickNone={() =>
                  onChange({ kind: "none", color: null, opacity: 1, gradient: null })
                }
                disabled={off}
              />
              <BrightnessSlider
                base={baseColor}
                disabled={off || value?.kind === "none" || current === null}
                onCommit={pickColor}
              />
              <SliderField
                label={t("ribbon.style.transparency")}
                value={toTransparency(value?.opacity ?? 1)}
                onCommit={(percent) =>
                  onOpacity ? onOpacity(toOpacity(percent)) : value && onChange(fillWithOpacity(value, toOpacity(percent)))
                }
                disabled={off || value?.kind === "none"}
              />
            </>
          )}
          {gradient && value && (
            <div className="flex flex-wrap items-center gap-1">
              {endButton("from", t("ribbon.style.gradientFrom"), value.color)}
              {!mono && endButton("to", t("ribbon.style.gradientTo"), gradient.to)}
              <NumberField
                label={t("ribbon.style.gradientAngle")}
                value={round2(gradient.angle)}
                min={0}
                max={359}
                step={ROTATION_STEP}
                suffix="°"
                disabled={off}
                className="ml-2"
                onCommit={(angle) => onChange({ ...value, gradient: { ...gradient, angle } })}
              />
            </div>
          )}
          {tiled && value && (
            <div className="flex items-center gap-1">
              {endButton("foreground", t("ribbon.style.effects.foreground"), value.color)}
              {endButton(
                "background",
                t("ribbon.style.effects.background"),
                value.tile?.background ?? null,
              )}
            </div>
          )}
        </>
      )}
    </div>
  );
}

/** 选择集里连接线两端的箭头（给线条编辑回显与高亮）。 */
export interface ArrowValues {
  scales?: { begin: number | null; end: number | null };
  begin: Arrowhead | null;
  end: Arrowhead | null;
}

/** 选择作用端只改变本地显示，点倍率时才发对应字段的补丁。 */
export function ArrowSizePicker({ value, scales, onPick, disabled }: {
  scales?: ArrowValues["scales"];
  value: StrokePatch | null;
  onPick: (patch: Partial<StrokePatch>) => void;
  disabled?: boolean;
}) {
  const { t } = useTranslation();
  const after = useAfterPick();
  const [scope, setScope] = useState<"arrow_scale" | "begin_arrow_scale" | "end_arrow_scale">("arrow_scale");
  const start = scales ? scales.begin : value?.begin_arrow_scale ?? value?.arrow_scale ?? 1;
  const end = scales ? scales.end : value?.end_arrow_scale ?? value?.arrow_scale ?? 1;
  const active = !value && !scales ? null : scope === "begin_arrow_scale" ? start
    : scope === "end_arrow_scale" ? end : start === end ? start : null;
  return (
    <div role="group" aria-label={t("ribbon.style.arrowSize")} className="space-y-1.5">
      <div role="group" aria-label={t("ribbon.style.arrowScope")}
        className="grid grid-cols-3 rounded-md bg-muted p-0.5">
        {([
          ["arrow_scale", t("ribbon.style.arrowBoth")],
          ["begin_arrow_scale", t("ribbon.style.arrowStart")],
          ["end_arrow_scale", t("ribbon.style.arrowEnd")],
        ] as const).map(([field, label]) => (
          <button key={field} type="button" disabled={disabled} aria-pressed={scope === field}
            onClick={() => setScope(field)}
            className={cn("h-6 rounded-sm text-menu hover:text-primary disabled:text-disabled",
              scope === field && "bg-background text-primary ring-1 ring-border")}>
            {label}
          </button>
        ))}
      </div>
      <div className="grid grid-cols-3 gap-1">
        {ARROW_SCALES.map(scale => (
          <button key={scale} type="button" disabled={disabled} aria-pressed={active === scale}
            className={cn("flex flex-col items-center rounded-sm border py-1 text-xs tabular-nums hover:border-primary disabled:text-disabled",
              active === scale ? "border-primary bg-accent text-primary" : "border-border")}
            onClick={() => { onPick({ [scope]: scale }); after(); }}>
            <svg aria-hidden="true" width="40" height="16" viewBox="0 0 40 16">
              <path d="M2 8H38" stroke="currentColor" />
              {scope !== "end_arrow_scale" && (
                <path d="M0 0 5 -2.4 5 2.4Z" fill="currentColor" transform={`translate(2 8) scale(${scale})`} />
              )}
              {scope !== "begin_arrow_scale" && (
                <path d="M0 0 -5 -2.4 -5 2.4Z" fill="currentColor" transform={`translate(38 8) scale(${scale})`} />
              )}
            </svg>
            {scale * 100}%
          </button>
        ))}
      </div>
    </div>
  );
}

/**
 * 线条编辑：面板按四种线色类型切换，弹层按有无线条切换。颜色 → 粗细 → 线型 → 透明度（选择集里有连接线时再多出两端的箭头）。
 * 每次改动只给出改动的字段（多选时各个元素自己的颜色不会被别的元素覆盖）。
 * `value` 为 null（没选中）时整块置灰。
 * 只有连接线能设置箭头与倍率。
 */
export function LineEditor({
  corners,
  value,
  fallbackColor,
  fallbackWidth,
  themeColors,
  standardColors,
  disabled = false,
  compact = false,
  panel = false,
  arrows,
  arrowsDisabled = false,
  mixed,
  onChange,
  onArrowChange,
}: {
  /** 回显对象当前的线条；没选中为 null。 */
  value: StrokePatch | null;
  /** 原本没有线、又取了颜色时：用这个颜色与粗细把线找回来。 */
  fallbackColor: string;
  fallbackWidth: number;
  themeColors: readonly string[];
  standardColors: readonly string[];
  disabled?: boolean;
  compact?: boolean;
  panel?: boolean;
  corners?: boolean;
  /** 只有选择集中有连接线才显示起点和终点箭头。 */
  arrows?: ArrowValues | null;
  arrowsDisabled?: boolean;
  mixed?: ReturnType<typeof styleSelection>["mixed"];
  /** 只带改动的字段（其余为 null = 不改）。 */
  onChange: (patch: Partial<StrokePatch>) => void;
  onArrowChange?: (end: "begin" | "end", arrow: Arrowhead) => void;
}) {
  const { t } = useTranslation();
  const off = disabled || value === null;
  const width = value?.width ?? 0;
  const on = value !== null && (width > 0 || !!mixed?.on);
  const stroke = (patch: Partial<StrokePatch>) => onChange(patch);
  /** 把线找回来：用上次用过的粗细，没颜色时连颜色一起给。 */
  const turnOn = (extra: Partial<StrokePatch> = {}) => ({
    width: fallbackWidth,
    ...(value?.color ? {} : { color: fallbackColor }),
    ...extra,
  });
  const base = value?.color || fallbackColor;
  const gradient = value?.line_gradient;
  const mono = !!gradient && !mixed?.gradient && gradient.to.toLowerCase() === monoEnd(base);
  const pickColor = (color: string) => {
    if (!value) return;
    // 原本没有线（线宽 0）时取色要顺手把线找回来
    const next = {
      color,
      ...(value.opacity === 0 && !mixed?.opacity ? { opacity: 1 } : {}),
      ...(panel && mono ? { line_gradient_to: monoEnd(color) } : {}),
    };
    stroke(on ? next : turnOn(next));
  };
  const dashChoices = LINE_DASHES.map((dash) => ({
    value: dash.value,
    label: t(`panel.option.dash${dash.id}`),
    icon: <DashGlyph dash={dash.value} />,
  }));
  const arrowChoices = (end: "begin" | "end") =>
    ARROWHEADS.map((arrow) => ({
      value: arrow.value,
      label: t(`panel.option.arrow.${arrow.id}`),
      icon: <ArrowGlyph kind={arrow.value} end={end} />,
    }));
  const setLine = (kind: "none" | "line") => {
    if (kind === "none") stroke({ width: 0 });
    else stroke(turnOn());
  };
  const lineOptions = [
    ["none", t("ribbon.menu.noLine")],
    ["solid", t("ribbon.style.lineSolid")],
    ["gradient", t("ribbon.style.gradientLine")],
    ["mono", t("ribbon.style.lineMono")],
  ] as const;
  const current = value && (mixed?.on || (on && mixed?.gradient)) ? null
    : !on ? "none" : mono ? "mono" : gradient ? "gradient" : "solid";
  const selectPaint = (kind: typeof lineOptions[number][0]) => {
    if (current === kind) return;
    if (kind === "none") return setLine("none");
    const patch: Partial<StrokePatch> = on && !mixed?.on ? {} : turnOn();
    if (kind === "solid") {
      if (gradient || mixed?.gradient) patch.clear_line_gradient = true;
    } else {
      const monoColor = monoEnd(base);
      const darker = shadeColor(base, -45);
      const contrast = themeColors.find(c => c !== base && c !== monoColor)
        ?? (darker === base.toLowerCase() ? shadeColor(base, 45) : darker);
      // 线色混合时，显式统一起点，避免共用的终止色只匹配最后一条线。
      if (kind === "mono" && mixed?.color) patch.color = base;
      patch.line_gradient = { to: kind === "mono" ? monoColor : contrast, angle: gradient?.angle ?? 0 };
    }
    stroke(patch);
  };
  // 线条只存实际颜色。在同一次调色中，拖动亮度始终从原色计算。
  const [tone, setTone] = useState<FillTone | null>(null);
  const brightness = tone && shadeColor(tone.base, tone.percent) === base ? tone : null;
  const controls = panel ? (
    <PaintChoices panel label={t("panel.line")} options={lineOptions} value={current}
      onPick={selectPaint} disabled={off} />
  ) : (
      <ChoiceGroup
        label={t("panel.line")}
        choices={[
          { value: "none", label: t("ribbon.menu.noLine") },
          { value: "line", label: t("ribbon.style.lineOn") },
        ]}
        value={value === null || mixed?.on ? null : on ? "line" : "none"}
        onPick={setLine}
        disabled={off}
      />
  );
  const gradientFields = value?.line_gradient && on && !mixed?.gradient && !mixed?.on && (
        <fieldset className="flex min-w-0 flex-col gap-2 px-1" disabled={off}>
          {(!panel || !mono) && <PropertyColor
            label={t("ribbon.style.gradientTo")}
            mixed={mixed?.gradientTo}
            color={value.line_gradient.to}
            themeColors={themeColors}
            onPick={(to) => stroke({ line_gradient_to: to })}
          />}
          <NumberField
            label={t("ribbon.style.gradientAngle")}
            mixed={mixed?.gradientAngle}
            value={round2(value.line_gradient.angle)}
            min={0}
            max={359}
            step={ROTATION_STEP}
            suffix="°"
            disabled={off}
            onCommit={(angle) => stroke({ line_gradient_angle: angle })}
          />
        </fieldset>
  );
  const wrapper = cn("flex flex-col gap-2", off && "opacity-60");
  if (panel && !on) return <div className={wrapper}>{controls}</div>;
  return (
    <div className={wrapper}>
      {controls}
      {panel ? (
        <fieldset disabled={off} className="min-w-0 px-1">
          <PropertyColor
            label={gradientFields ? t("ribbon.style.gradientFrom") : undefined}
            mixed={mixed?.color}
            color={value?.color ?? fallbackColor}
            themeColors={themeColors}
            onPick={pickColor}
          />
          <fieldset disabled={!on}>
            <PropertyPercent
              label={t("ribbon.style.brightness")}
              min={-100}
              value={brightness?.percent ?? 0}
              mixed={mixed?.color}
              onCommit={percent => {
                const original = brightness?.base ?? base;
                setTone({ base: original, percent });
                pickColor(shadeColor(original, percent));
              }}
            />
            <PropertyPercent
              label={t("ribbon.style.transparency")}
              value={toTransparency(value?.opacity ?? 1)}
              mixed={mixed?.opacity}
              onCommit={(percent) => stroke({ opacity: toOpacity(percent) })}
            />
          </fieldset>
        </fieldset>
      ) : (
        <>
          <Caption>{t("ribbon.style.color")}</Caption>
          <StyleColorSwatches
            themeColors={themeColors}
            standardColors={standardColors}
            compact={compact}
            value={on ? value.color : null}
            noneLabel={t("ribbon.menu.noLine")}
            noneActive={value !== null && !on}
            onPick={pickColor}
            onPickNone={() => stroke({ width: 0 })}
            disabled={off}
          />
        </>
      )}
      {panel && gradientFields}
      <Caption>{t("ribbon.style.width")}</Caption>
      <ChoiceGroup
        label={t("ribbon.style.width")}
        choices={LINE_WIDTHS.map((preset) => ({
          value: preset,
          label: `${preset} pt`,
          icon: <WidthGlyph width={preset} />,
        }))}
        value={on && !mixed?.width && LINE_WIDTHS.includes(width) ? width : null}
        onPick={(next) => stroke({ width: next })}
        disabled={off}
      />
      <NumberField
        label={t("ribbon.style.widthCustom")}
        mixed={mixed?.width}
        value={round2(width)}
        min={LINE_WIDTH_MIN}
        max={LINE_WIDTH_MAX}
        step={0.5}
        suffix="pt"
        disabled={off}
        onCommit={(next) => stroke({ width: next })}
      />
      <Caption>{t("ribbon.style.compound")}</Caption>
      <ChoiceGroup
        label={t("ribbon.style.compound")}
        disabled={off || !on}
        value={on && !mixed?.compound ? (value.compound ?? "single") : null}
        choices={COMPOUND_LINES.map((kind, index) => ({
          value: kind,
          label: [
            t("ribbon.style.singleLine"),
            t("ribbon.style.doubleLine"),
            t("ribbon.style.tripleLine"),
          ][index],
          icon: (
            <svg aria-hidden="true" width="36" height="16" viewBox="0 0 36 16">
              <path
                d={["M1 8H35", "M1 5H35 M1 11H35", "M1 4H35 M1 8H35 M1 12H35"][index]}
                stroke="currentColor"
                strokeWidth={[8, 3, 2][index]}
              />
            </svg>
          ),
        }))}
        onPick={(compound) => stroke({ compound })}
      />
      <Caption>{t("ribbon.style.dash")}</Caption>
      <ChoiceGroup
        label={t("ribbon.style.dash")}
        choices={dashChoices}
        value={on && !mixed?.dash ? (value?.dash ?? "solid") : null}
        onPick={(dash) => stroke({ dash })}
        disabled={off}
      />
      {!panel && (
        <SliderField
          label={t("ribbon.style.transparency")}
          value={toTransparency(value?.opacity ?? 1)}
          onCommit={(percent) => stroke({ opacity: toOpacity(percent) })}
          disabled={off || !on}
        />
      )}
      <Caption>{t("ribbon.style.lineCap")}</Caption>
      <ChoiceGroup
        label={t("ribbon.style.lineCap")}
        choices={LINE_CAPS.map((cap) => ({
          value: cap,
          label: t(`panel.option.cap.${cap}`),
          icon: (
            <svg aria-hidden="true" width="40" height="16" viewBox="0 0 40 16">
              <path d="M10 1v14M30 1v14" stroke="currentColor" opacity=".4" />
              <path d="M10 8h20" stroke="currentColor" strokeWidth="8" strokeLinecap={cap} />
            </svg>
          ),
        }))}
        value={off || mixed?.cap ? null : (value.line_cap ?? "round")}
        onPick={(line_cap) => stroke({ line_cap })}
        disabled={off}
      />
      {corners && (
        <>
          <Caption>{t("ribbon.style.cornerPresets")}</Caption>
          <ChoiceGroup
            label={t("ribbon.style.cornerPresets")}
            className="grid grid-cols-2"
            choices={[0,4,8,12,16,32].map((radius,i) => ({
              value: radius, label: radius + " pt",
              icon: <svg aria-hidden="true" width="24" height="20" viewBox="0 0 24 20">
                <path d={["M3 18V3H21","M3 18V6Q3 3 6 3H21","M3 18V9Q3 3 9 3H21","M3 18V12Q3 3 12 3H21","M3 18V15Q3 3 15 3H21","M3 18Q3 3 18 3H21"][i]}
                  fill="none" stroke="currentColor" strokeWidth="2" />
              </svg>
            }))}
            value={mixed?.radius ? null : value?.corner_radius ?? 0}
            onPick={corner_radius => stroke({corner_radius})}
            disabled={off}
          />
          <PropertyPercent label={t("ribbon.style.cornerRadius")} value={value?.corner_radius ?? 0}
            mixed={mixed?.radius} max={100} suffix="pt" onCommit={corner_radius => stroke({corner_radius})} />
        </>
      )}
      {arrows && panel && (["begin", "end"] as const).map((end) => {
        const kind = arrows[end];
        const scale = arrows.scales ? arrows.scales[end]
          : value?.[end === "begin" ? "begin_arrow_scale" : "end_arrow_scale"] ?? value?.arrow_scale ?? 1;
        const typeLabel = t(end === "begin" ? "panel.startType" : "panel.endType");
        const sizeLabel = t(end === "begin" ? "panel.startSize" : "panel.endSize");
        const field = end === "begin" ? "begin_arrow_scale" : "end_arrow_scale";
        return (
          <fieldset key={end} disabled={off || arrowsDisabled} className="min-w-0 space-y-2 text-menu disabled:opacity-60">
            <label className="flex items-center justify-between gap-2">
              <span className="shrink-0">{typeLabel}</span>
              <span className="flex h-7 w-32 min-w-0 items-center gap-1 rounded-md border border-border pl-1 focus-within:border-primary">
                {kind && <ArrowGlyph kind={kind} end={end} />}
                <select aria-label={typeLabel} value={kind ?? ""}
                  className="h-full min-w-0 flex-1 bg-transparent"
                  onChange={event => onArrowChange?.(end, event.target.value as Arrowhead)}>
                  {kind === null && <option value="" disabled>—</option>}
                  {ARROWHEADS.map(arrow => <option key={arrow.value} value={arrow.value}>{t(`panel.option.arrow.${arrow.id}`)}</option>)}
                </select>
              </span>
            </label>
            <label className="flex items-center justify-between gap-2">
              <span className="shrink-0">{sizeLabel}</span>
              <select aria-label={sizeLabel} value={scale ?? ""}
                className="h-7 w-32 min-w-0 rounded-md border border-border bg-background px-1 tabular-nums focus:border-primary"
                onChange={event => stroke({ [field]: Number(event.target.value) })}>
                {scale === null ? <option value="" disabled>—</option>
                  : !ARROW_SCALES.some(v => v === scale) && <option value={scale}>{round2(scale * 100)}%</option>}
                {ARROW_SCALES.map(v => <option key={v} value={v}>{v * 100}%</option>)}
              </select>
            </label>
          </fieldset>
        );
      })}
      {!panel && arrows !== undefined && (
        <>
          <Caption>{t("ribbon.style.beginArrow")}</Caption>
          <ChoiceGroup
            label={t("ribbon.style.beginArrow")}
            choices={arrowChoices("begin")}
            value={arrows?.begin ?? null}
            onPick={(begin) => onArrowChange?.("begin", begin)}
            disabled={off || arrowsDisabled}
          />
          <Caption>{t("ribbon.style.endArrow")}</Caption>
          <ChoiceGroup
            label={t("ribbon.style.endArrow")}
            choices={arrowChoices("end")}
            value={arrows?.end ?? null}
            onPick={(end) => onArrowChange?.("end", end)}
            disabled={off || arrowsDisabled}
          />
          <Caption>{t("ribbon.style.arrowSize")}</Caption>
          <ArrowSizePicker scales={arrows?.scales} value={arrows ? value : null} onPick={stroke} disabled={off || arrowsDisabled} />
        </>
      )}
      {!panel && <ChoiceGroup
        label={t("ribbon.style.gradientLine")}
        disabled={off || !on}
        value={!on || mixed?.gradient ? null : value.line_gradient ? "gradient" : "solid"}
        choices={[
          { value: "solid", label: t("ribbon.style.solidLine") },
          { value: "gradient", label: t("ribbon.style.gradientLine") },
        ]}
        onPick={(kind) =>
          stroke(
            kind === "solid"
              ? { clear_line_gradient: true }
              : {
                  line_gradient: value?.line_gradient ?? {
                    to: themeColors.find((c) => c !== value?.color) ?? fallbackColor,
                    angle: 0,
                  },
                },
          )
        }
      />}
      {!panel && gradientFields}
    </div>
  );
}
