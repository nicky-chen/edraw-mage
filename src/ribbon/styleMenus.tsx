import { styleSelection } from "@/lib/styleSelection";
import type { FillTone } from "@/lib/types/bindings/FillTone";
import { StylePalette } from "./StylePalette";
import { ColorPickerDialog } from "@/components/ColorPickerDialog";
import { useState } from "react";
import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";

import { ShadowGallery } from "@/components/ShadowChoices";
import { Icon, type IconName } from "@/components/icons/Icon";
import { PickFeedback } from "@/components/StyleControls";
import {
  strokePatch,
  styleChange,
  useEditorActions,
  type EditorActions,
} from "@/lib/editorActions";
import { selectedShadow } from "@/lib/shadowKinds";
import { selectionCaps, styleCaps, type SelectionCaps, type StyleCaps } from "@/lib/selectionCaps";
import {
  LINE_WIDTHS,
  solidFill,
  NO_FILL,
  lastUsedOrTheme,
  mergeStroke,
} from "@/lib/styleOptions";
import type { Fill } from "@/lib/types/bindings/Fill";
import type { ShadowPatch } from "@/lib/types/bindings/ShadowPatch";
import type { StrokePatch } from "@/lib/types/bindings/StrokePatch";
import { cn } from "@/lib/utils";

import { ColorBar, RibbonMenu, useCloseRibbonMenu, type RibbonMenuEntry, SplitTrigger } from "./RibbonMenu";

/**
 * 样式三件套（填充 / 线条 / 阴影）的下拉弹层，与排列菜单里用到的小图标。
 * 弹层里的控件来自 `components/StyleControls`（右侧面板用的是同一套）；这里只管
 * 「当前选择集是什么、改完记成上次使用的值、底部的『…选项』打开面板」。
 */

// ---- 自绘小图标 ----

/** 排列菜单里的图标名（都不在图标库里，就地画）。 */
export type GlyphName =
  | "alignLeft"
  | "alignCenterH"
  | "alignRight"
  | "alignTop"
  | "alignMiddle"
  | "alignBottom"
  | "flipHorizontal"
  | "flipVertical"
  | "rotateClockwise"
  | "rotateCounterClockwise"
  | "toFront"
  | "forward"
  | "backward"
  | "toBack"
  | "lock"
  | "unlock"
  | "linkRatio";

const BOX = "fill-icon-blue-light stroke-icon-blue";
/** 一根连续基准线加两条长短不同的实心条，宽度和高度都能读出参照边。 */
function AlignGlyph({ name }: { name: GlyphName }) {
  const vertical = name === "alignTop" || name === "alignMiddle" || name === "alignBottom";
  const first = name === "alignLeft" || name === "alignTop";
  const middle = name === "alignCenterH" || name === "alignMiddle";
  const line = first ? 2 : middle ? 10 : 18;
  const start = (length: number) => first ? 4 : middle ? (20 - length) / 2 : 16 - length;
  return (
    <svg viewBox="0 0 20 20" width={20} height={20} fill="currentColor" aria-hidden>
      <g transform={vertical ? "matrix(0 1 1 0 0 0)" : undefined}>
        <rect x={line - 0.75} y={1} width={1.5} height={18} rx={0.75} />
        <rect x={start(8)} y={5} width={8} height={4} rx={1} />
        <rect x={start(12)} y={11} width={12} height={4} rx={1} />
      </g>
    </svg>
  );
}

/** 空白表示等间隙。其余三项用横穿短条的长线标出起边、中线和末边。 */
export function DistributeIcon({
  axis,
  basis,
}: {
  axis: "horizontal" | "vertical";
  basis?: "start" | "center" | "end";
}) {
  const at = basis === "start" ? 0 : basis === "center" ? 1.5 : 3;
  return (
    <svg viewBox="0 0 20 20" width={20} height={20} fill="currentColor" aria-hidden>
      <g transform={axis === "horizontal" ? "matrix(0 1 1 0 0 0)" : undefined}>
        {[2.5, 8.5, 14.5].map((y, i) => (
          <g key={y}>
            <rect x={i === 1 ? 3 : 5} y={y} width={i === 1 ? 14 : 10} height={3} rx={0.75} />
            {basis && <rect x={1} y={y + at - 0.65} width={18} height={1.3} rx={0.65} />}
          </g>
        ))}
      </g>
    </svg>
  );
}

/** 镜像轴的两侧分别用实色与灰色表示。 */
function FlipGlyph({ horizontal }: { horizontal: boolean }) {
  return (
    <svg
      width={20}
      height={20}
      viewBox="0 0 20 20"
      aria-hidden
      className={cn(!horizontal && "rotate-90")}
    >
      <path d="M1 16L9 3v13z" className="fill-icon-ink" />
      <path d="M19 16L11 3v13z" className="fill-icon-gray" />
    </svg>
  );
}

function RotateGlyph({ clockwise }: { clockwise: boolean }) {
  return (
    <svg
      width={20}
      height={20}
      viewBox="0 0 20 20"
      fill="none"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden
      className={cn(!clockwise && "-scale-x-100")}
    >
      <rect x="1" y="6" width="12" height="12" className="stroke-icon-ink" />
      <path d="M8 2h4a5 5 0 0 1 5 5v3m-2-2 2 2 2-2" className="stroke-icon-gray" />
    </svg>
  );
}

/** 端线在箭头前表示到顶 / 底，在箭头后表示移动一层。 */
function OrderGlyph({ name }: { name: GlyphName }) {
  const edge = name === "toFront" || name === "toBack";
  return (
    <svg
      viewBox="0 0 16 16"
      width={16}
      height={16}
      fill="none"
      aria-hidden="true"
      className={cn("stroke-icon-ink", (name === "toBack" || name === "backward") && "rotate-180")}
    >
      <rect x="1" y="11" width="14" height="4" rx="0.5" strokeWidth="2" />
      <path d={edge ? "M1 1h14" : "M1 8h4m6 0h4"} strokeWidth="1.5" strokeLinecap="round" />
      <path
        d={edge ? "M8 10V4M5.5 6.5 8 4l2.5 2.5" : "M8 10V1M5.5 3.5 8 1l2.5 2.5"}
        strokeWidth="1.5"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

/** 锁定图标：挂锁，解锁时锁梁是打开的。 */
function LockGlyph({ locked }: { locked: boolean }) {
  return (
    <svg viewBox="0 0 16 16" width={16} height={16} fill="none" aria-hidden="true">
      <rect x={3.5} y={7} width={9} height={6.5} rx={1.5} className={BOX} strokeWidth={1} />
      <path
        d={locked ? "M5.5 7V5a2.5 2.5 0 0 1 5 0v2" : "M5.5 7V5a2.5 2.5 0 0 1 4.7-1.2"}
        className="stroke-icon-blue"
        strokeWidth={1.25}
        strokeLinecap="round"
      />
    </svg>
  );
}

/** 锁定纵横比图标：链环。 */
function LinkGlyph() {
  return (
    <svg viewBox="0 0 20 20" width={20} height={20} fill="none" stroke="currentColor"
      strokeWidth={1.8} strokeLinecap="round" aria-hidden>
      <path d="M8 6H6a4 4 0 0 0 0 8h2M12 6h2a4 4 0 0 1 0 8h-2M6.5 10h7" />
    </svg>
  );
}

/** 排列菜单里的小图标（自绘，16×16；颜色走图标色令牌）。 */
export function Glyph({ name }: { name: GlyphName }) {
  switch (name) {
    case "alignLeft":
    case "alignCenterH":
    case "alignRight":
    case "alignTop":
    case "alignMiddle":
    case "alignBottom":
      return <AlignGlyph name={name} />;
    case "flipHorizontal":
      return <FlipGlyph horizontal />;
    case "flipVertical":
      return <FlipGlyph horizontal={false} />;
    case "rotateClockwise":
      return <RotateGlyph clockwise />;
    case "rotateCounterClockwise":
      return <RotateGlyph clockwise={false} />;
    case "toFront":
    case "forward":
    case "backward":
    case "toBack":
      return <OrderGlyph name={name} />;
    case "lock":
      return <LockGlyph locked />;
    case "unlock":
      return <LockGlyph locked={false} />;
    case "linkRatio":
      return <LinkGlyph />;
  }
}

/** 等距分布的小图标。 */
// ---- 选择集与样式动作 ----

/** 当前选择集与改样式的动作：按可编辑的属性分别回显，每次改动都记成「上次使用的值」。 */
export interface StyleSelection {
  sel: SelectionCaps;
  caps: StyleCaps;
  /** 回显对象当前的填充（连接线、无填充都是「无填充」）。 */
  fill: Fill;
  /** 回显对象当前的线条（四个字段都有值）。 */
  stroke: StrokePatch;
  setFill: (fill: Fill) => void;
  /** 整套线条下发（分离按钮的主体一键套用）。 */
  setStroke: (stroke: StrokePatch) => void;
  /** 只改几个字段：下发的只有改动的字段，「上次使用的线条」记的是改完的整套。 */
  patchStroke: (patch: Partial<StrokePatch>) => void;
  setShadow: (shadow: ShadowPatch) => void;
}

function useStyleSelection(): StyleSelection {
  const actions = useEditorActions();
  const sel = selectionCaps(actions.scene);
  const { stroke, fill } = styleSelection(sel);
  return {
    sel,
    caps: styleCaps(sel),
    fill,
    stroke,
    setFill: (fill) => {
      actions.setStyle(styleChange({ fill }));
      actions.rememberLastUsed({ fill });
    },
    setStroke: (next) => {
      actions.setStyle(styleChange({ stroke: next }));
      actions.rememberLastUsed({ stroke: next });
    },
    patchStroke: (patch) => {
      actions.setStyle(styleChange({ stroke: strokePatch(patch) }));
      // 多选时各个元素改完未必一样：按回显对象改完的那一套记
      if (stroke.width !== null) actions.rememberLastUsed({ stroke: mergeStroke(stroke, patch) });
    },
    setShadow: (shadow) => {
      actions.setStyle(styleChange({ shadow }));
      actions.rememberLastUsed({ shadow });
    },
  };
}

/** 分离按钮主体一键套用的值：上次用过的；没用过的那一项取当前主题的默认值（见 `lib/styleOptions.ts`）。 */
function defaultLastUsed(actions: EditorActions) {
  return lastUsedOrTheme(actions.lastUsed, actions.themeFills, actions.themeLine);
}

/** 色条的颜色：选中对象当前在画面上看得见的填充 / 线条颜色；没有就是 null（画「无」）。 */
const fillIndicator = (sel: SelectionCaps) =>
  styleSelection(sel).fillColor;
const lineIndicator = (sel: SelectionCaps) =>
  styleSelection(sel).lineColor;

// ---- 弹层骨架 ----

/** 带分离按钮触发器的下拉：主体直接套用上次使用的值，箭头开弹层。 */
export function SplitMenu({
  searchCommand,
  pinTitle,
  popupClassName,
  label,
  icon,
  description,
  disabled,
  active,
  indicator,
  onMain,
  items,
  children,
}: {
  label: string;
  icon: IconName;
  searchCommand?: string;
  pinTitle?: string;
  popupClassName?: string;
  description: string;
  disabled?: boolean;
  active?: boolean;
  indicator?: string | null;
  onMain: () => void;
  /** 弹层里的列表项（画在自定义内容之前）。 */
  items?: RibbonMenuEntry[];
  children?: ReactNode;
}) {
  const { t } = useTranslation();
  return (
    <RibbonMenu
      searchCommand={searchCommand}
      label={label}
      pinTitle={pinTitle}
      popupClassName={popupClassName ?? (pinTitle ? "!w-gallery py-1 text-menu" : undefined)}
      icon={icon}
      disabled={disabled}
      description={description}
      items={items}
      trigger={SplitTrigger}
      triggerProps={{
        size: "compact",
        framed: true,
        iconNode: indicator && !disabled ? (
          <span className="relative size-4 shrink-0" aria-hidden="true">
            <Icon name={icon} size={14} className="mx-auto -translate-y-px" />
            <span className="absolute inset-x-0 bottom-0">
              <ColorBar color={indicator} />
            </span>
          </span>
        ) : undefined,
        arrowLabel: t("ribbon.moreOptions", { label }),
        onMain,
        active,
      }}
    >
      {children}
    </RibbonMenu>
  );
}

/**
 * 弹层里自定义内容的内边距。里面所有取值控件（色板、选项组、阴影预置）取完值就收起弹层，
 * 与列表项一致；滑杆与输入框不收（要连续调）。
 */
export function PopupBody({ children, className }: { children: ReactNode; className?: string }) {
  const close = useCloseRibbonMenu();
  return (
    <PickFeedback onPick={close}>
      <div className={cn("px-2 py-1", className)}>{children}</div>
    </PickFeedback>
  );
}

/** 弹层里的分隔线（自定义内容里用）。 */
function PopupSeparator() {
  return <div role="separator" className="my-1 h-px bg-border" />;
}

/** 弹层底部的一行「…选项」：收起弹层再做事（打开右侧面板的对应页签）。 */
function OptionsMenuItem({ label, onPick }: { label: string; onPick: () => void }) {
  const close = useCloseRibbonMenu();
  return (
    <button
      type="button"
      role="menuitem"
      onClick={() => {
        close();
        onPick();
      }}
      className="flex w-full items-center rounded-sm px-2 py-1 text-left hover:bg-accent hover:text-primary"
    >
      {label}
    </button>
  );
}

// ---- 填充 / 线条 / 阴影 ----

/** 填充分离按钮：主体套用上次使用的填充，箭头是填充弹层。 */
export function FillMenu() {
  return <PaletteTool kind="fill" />;
}
export function LineMenu() {
  return <PaletteTool kind="line" />;
}

export function PaletteTool({ kind, quickLabel }: { kind: "fill" | "line"; quickLabel?: string }) {
  const { t } = useTranslation();
  const actions = useEditorActions();
  const selection = useStyleSelection();
  const { sel, caps, fill, stroke, setFill, setStroke, patchStroke } = selection;
  const [more, setMore] = useState(false);
  const defaults = defaultLastUsed(actions);
  const line = kind === "line";
  const current = line ? lineIndicator(sel) : fillIndicator(sel);
  const onColor = (color: string | null, tone?: FillTone) => {
    if (line) {
      if (color === null) patchStroke({ width: 0 });
      else
        patchStroke({
          color,
          ...(!stroke.width && !styleSelection(sel).mixed.width ? { width: defaults.stroke.width || LINE_WIDTHS[1] } : {}),
          ...(stroke.opacity === 0 && !styleSelection(sel).mixed.opacity ? { opacity: 1 } : {}),
        });
    } else {
      setFill(
        color === null
          ? NO_FILL
          : { ...solidFill(color, fill.opacity || 1), ...(tone && { tone }) },
      );
    }
  };
  const disabled = line ? !caps.line : !caps.fill;
  const palette = (
    <StylePalette kind={kind} selection={selection} onColor={onColor} onMore={() => setMore(true)} />
  );
  return (
    <>
      {quickLabel ? (
        <div className="relative">
          <RibbonMenu
            label={quickLabel}
            icon={kind}
            iconOnly
            disabled={disabled}
            popupClassName="!w-gallery py-1 text-menu"
          >
            {palette}
          </RibbonMenu>
          <span aria-hidden className="pointer-events-none absolute bottom-0 left-0">
            <ColorBar color={current ?? undefined} />
          </span>
        </div>
      ) : (
        <SplitMenu
          searchCommand={"home." + kind}
          icon={kind}
          label={t(line ? "ribbon.line" : "ribbon.fill")}
          pinTitle={t(line ? "color.lineTitle" : "color.fillTitle")}
          description={t(line ? "ribbon.hint.line" : "ribbon.hint.fill")}
          disabled={disabled}
          indicator={current}
          onMain={() => (line ? setStroke(defaults.stroke) : setFill(defaults.fill))}
        >
          {palette}
        </SplitMenu>
      )}
      {more && (
        <ColorPickerDialog
          title={t("color.pickerTitle")}
          value={current ?? null}
          onClose={() => setMore(false)}
          onConfirm={(color) => {
            onColor(color);
            setMore(false);
          }}
        />
      )}
    </>
  );
}

export function ShadowMenu() {
  const { t } = useTranslation();
  const { sel, caps, setShadow } = useStyleSelection();
  const actions = useEditorActions();
  const { shadow, mixed, kindMixed } = selectedShadow(sel);
  return (
    <SplitMenu
      searchCommand="home.shadow"
      icon="shadow"
      pinTitle={t("ribbon.shadow")}
      label={t("ribbon.shadow")}
      description={t("ribbon.hint.shadow")}
      disabled={!caps.shadow}
      onMain={() => setShadow(defaultLastUsed(actions).shadow)}
    >
      <PopupBody className="px-1">
        <ShadowGallery
          value={shadow}
          mixed={mixed}
          kindMixed={kindMixed}
          onPosition={value => actions.setStyle(styleChange({shadow_edit: {kind: "position", value}}))}
          onPick={setShadow}
          disabled={!caps.shadow}
        />
      </PopupBody>
      <PopupSeparator />
      <OptionsMenuItem
        label={t("ribbon.menu.shadowOptions")}
        onPick={() => actions.openStyleTab("shadow")}
      />
    </SplitMenu>
  );
}
