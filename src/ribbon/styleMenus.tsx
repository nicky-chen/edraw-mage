import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";

import { ShadowChoices } from "@/components/ShadowChoices";
import {
  ChoiceGroup,
  FillEditor,
  LineEditor,
  PickFeedback,
  type ArrowValues,
} from "@/components/StyleControls";
import {
  strokePatch,
  styleChange,
  useEditorActions,
  type EditorActions,
} from "@/lib/editorActions";
import { sameShadowKind, shadowKindOf, withShadowKind } from "@/lib/shadowKinds";
import { selectionCaps, styleCaps, type SelectionCaps, type StyleCaps } from "@/lib/selectionCaps";
import {
  LINE_WIDTHS,
  STANDARD_COLORS,
  fillOf,
  hasVisibleStroke,
  NO_FILL,
  isVisibleFill,
  lastUsedOrTheme,
  mergeStroke,
  strokeOf,
  toOpacityPercent,
} from "@/lib/styleOptions";
import type { Fill } from "@/lib/types/bindings/Fill";
import type { RenderItem } from "@/lib/types/bindings/RenderItem";
import type { ShadowPatch } from "@/lib/types/bindings/ShadowPatch";
import type { StrokePatch } from "@/lib/types/bindings/StrokePatch";
import { cn } from "@/lib/utils";

import { SplitMenuButton } from "./RibbonControls";
import {
  RibbonMenu,
  useCloseRibbonMenu,
  type RibbonMenuEntry,
  type RibbonMenuTriggerProps,
} from "./RibbonMenu";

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
const BOX_BACK = "stroke-icon-gray";
const AXIS = "stroke-icon-gray";

/** 对齐图标：一条基准线 + 两个贴着它的方块。 */
function AlignGlyph({ name }: { name: GlyphName }) {
  const axis =
    name === "alignLeft"
      ? "M3 2v12"
      : name === "alignCenterH"
        ? "M8 2v12"
        : name === "alignRight"
          ? "M13 2v12"
          : name === "alignTop"
            ? "M2 3h12"
            : name === "alignMiddle"
              ? "M2 8h12"
              : "M2 13h12";
  const rows =
    name === "alignLeft"
      ? ["M3 3.5h9v3.5H3z", "M3 9h6v3.5H3z"]
      : name === "alignCenterH"
        ? ["M4.5 3.5h7v3.5h-7z", "M5.5 9h5v3.5h-5z"]
        : name === "alignRight"
          ? ["M4 3.5h9v3.5H4z", "M7 9h6v3.5H7z"]
          : name === "alignTop"
            ? ["M3.5 3h3.5v3.5H3.5z", "M9 3h3.5v3.5H9z"]
            : name === "alignMiddle"
              ? ["M3.5 6.25h3.5v3.5H3.5z", "M9 6.25h3.5v3.5H9z"]
              : ["M3.5 9.5h3.5v3.5H3.5z", "M9 9.5h3.5v3.5H9z"];
  return (
    <svg viewBox="0 0 16 16" width={16} height={16} fill="none" aria-hidden="true">
      <path d={axis} className={AXIS} strokeWidth={1} strokeDasharray="2 1.5" />
      {rows.map((d) => (
        <path key={d} d={d} className={BOX} strokeWidth={1} />
      ))}
    </svg>
  );
}

/** 等距分布图标：两条边界线 + 三个等距的方块；蓝色细线标出基准边（左 / 中 / 右）。 */
function DistributeGlyph({ axis, basis }: { axis: "horizontal" | "vertical"; basis: string }) {
  const blocks =
    axis === "horizontal"
      ? [
          ["2.5", "6", "3", "4"],
          ["6.5", "6", "3", "4"],
          ["10.5", "6", "3", "4"],
        ]
      : [
          ["6", "2.5", "4", "3"],
          ["6", "6.5", "4", "3"],
          ["6", "10.5", "4", "3"],
        ];
  // 基准线落在每个方块的哪一条边上
  const at = basis === "start" ? 0 : basis === "center" ? 0.5 : 1;
  return (
    <svg viewBox="0 0 16 16" width={16} height={16} fill="none" aria-hidden="true">
      {axis === "horizontal" ? (
        <>
          <path d="M1.5 2v12" className={AXIS} strokeWidth={1} />
          <path d="M14.5 2v12" className={AXIS} strokeWidth={1} />
        </>
      ) : (
        <>
          <path d="M2 1.5h12" className={AXIS} strokeWidth={1} />
          <path d="M2 14.5h12" className={AXIS} strokeWidth={1} />
        </>
      )}
      {blocks.map(([x, y, w, h]) => (
        <rect
          key={`${x},${y}`}
          x={x}
          y={y}
          width={w}
          height={h}
          rx={0.75}
          className={BOX}
          strokeWidth={1}
        />
      ))}
      {blocks.map(([x, y, w, h]) => (
        <path
          key={`basis ${x},${y}`}
          d={
            axis === "horizontal"
              ? `M${Number(x) + Number(w) * at} ${Number(y) - 1}v${Number(h) + 2}`
              : `M${Number(x) - 1} ${Number(y) + Number(h) * at}h${Number(w) + 2}`
          }
          className="stroke-icon-blue"
          strokeWidth={1.25}
        />
      ))}
    </svg>
  );
}

/** 翻转图标：中轴一侧是实心的原图，另一侧是它的镜像（淡色）。 */
function FlipGlyph({ horizontal }: { horizontal: boolean }) {
  return (
    <svg
      viewBox="0 0 16 16"
      width={16}
      height={16}
      fill="none"
      aria-hidden="true"
      className={cn(!horizontal && "rotate-90")}
    >
      <path d="M8 1.5v13" className={AXIS} strokeWidth={1} strokeDasharray="2 1.5" />
      <path d="M7 8 3.5 4.5v7Z" className="fill-icon-blue" />
      <path d="M9 8 12.5 4.5v7Z" className={BOX} strokeWidth={1} />
    </svg>
  );
}

/** 旋转图标：带箭头的圆弧，顺时针 / 逆时针。 */
function RotateGlyph({ clockwise }: { clockwise: boolean }) {
  return (
    <svg
      viewBox="0 0 16 16"
      width={16}
      height={16}
      fill="none"
      aria-hidden="true"
      className={cn(!clockwise && "-scale-x-100")}
    >
      <path
        d="M12.6 9.2A4.7 4.7 0 1 1 12 5"
        className="stroke-icon-ink"
        strokeWidth={1.5}
        strokeLinecap="round"
      />
      <path d="M12.6 1.6v3.6H9" className="stroke-icon-ink" strokeWidth={1.5} strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

/** 层级图标：两个叠着的方块，在前面的实心；上移一层 / 下移一层之间靠深浅区分。 */
function OrderGlyph({ name }: { name: GlyphName }) {
  const frontBlue = name !== "backward";
  return (
    <svg viewBox="0 0 16 16" width={16} height={16} fill="none" aria-hidden="true">
      <rect
        x={2.5}
        y={2.5}
        width={7}
        height={7}
        rx={1}
        strokeWidth={1}
        className={
          name === "backward"
            ? "fill-icon-blue stroke-icon-blue"
            : name === "toBack"
              ? "fill-icon-blue-light stroke-icon-blue"
              : BOX_BACK
        }
        strokeDasharray={name === "toFront" ? undefined : "1.5 1.25"}
      />
      <rect
        x={6.5}
        y={6.5}
        width={7}
        height={7}
        rx={1}
        strokeWidth={1}
        className={
          frontBlue
            ? name === "forward"
              ? BOX
              : "fill-icon-blue stroke-icon-blue"
            : "stroke-icon-gray"
        }
        strokeDasharray={name === "toBack" ? "1.5 1.25" : undefined}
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
    <svg viewBox="0 0 16 16" width={16} height={16} fill="none" aria-hidden="true">
      <rect x={2.5} y={8.5} width={5} height={5} rx={1.5} className={BOX} strokeWidth={1} />
      <rect x={8.5} y={2.5} width={5} height={5} rx={1.5} className={BOX} strokeWidth={1} />
      <path d="M6.5 9.5 9.5 6.5" className="stroke-icon-blue" strokeWidth={1.25} />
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
export function DistributeIcon({
  axis,
  basis,
}: {
  axis: "horizontal" | "vertical";
  basis: "start" | "center" | "end";
}) {
  return <DistributeGlyph axis={axis} basis={basis} />;
}

// ---- 选择集与样式动作 ----

/** 阴影是否一致（多选回显用）：种类、颜色、不透明度、模糊、偏移任一不同就不高亮。 */
const shadowKey = (item: RenderItem | null) =>
  item?.shadow
    ? `${item.shadow.shadow_kind ?? "outer"}|${item.shadow.color}|${toOpacityPercent(item.shadow.opacity)}|${item.shadow.blur}|${item.shadow.offset_x}|${item.shadow.offset_y}`
    : "";

/** 当前选择集与改样式的动作：回显取选择集末尾的元素，每次改动都记成「上次使用的值」。 */
export interface StyleSelection {
  sel: SelectionCaps;
  caps: StyleCaps;
  /** 回显对象当前的填充（连接线、无填充都是「无填充」）。 */
  fill: Fill;
  /** 回显对象当前的线条（四个字段都有值）。 */
  stroke: StrokePatch;
  /** 多选时图形的阴影不一致：预置不高亮。 */
  shadowMixed: boolean;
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
  const stroke = strokeOf(sel.focus);
  return {
    sel,
    caps: styleCaps(sel),
    fill: fillOf(sel.focus) ?? NO_FILL,
    stroke,
    shadowMixed: sel.items.some(
      (item) => item.kind === "shape" && shadowKey(item) !== shadowKey(sel.focus),
    ),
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
  sel.focus && isVisibleFill(sel.focus) ? sel.focus.fill : null;
const lineIndicator = (sel: SelectionCaps) =>
  sel.focus && hasVisibleStroke(sel.focus) ? sel.focus.stroke : null;

// ---- 弹层骨架 ----

interface SplitExtra {
  onMain: () => void;
  active?: boolean;
  indicator?: string | null;
}

function SplitTrigger({
  label,
  disabled,
  open,
  toggle,
  icon,
  description,
  onMain,
  active,
  indicator,
}: RibbonMenuTriggerProps & SplitExtra) {
  return (
    <SplitMenuButton
      icon={icon ?? "caretDown"}
      label={label}
      description={description}
      disabled={disabled}
      active={active}
      expanded={open}
      onMain={onMain}
      onToggle={toggle}
      indicator={indicator}
    />
  );
}

/** 带分离按钮触发器的下拉：主体直接套用上次使用的值，箭头开弹层。 */
export function SplitMenu({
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
  icon: Parameters<typeof SplitMenuButton>[0]["icon"];
  description: string;
  disabled?: boolean;
  active?: boolean;
  indicator?: string | null;
  onMain: () => void;
  /** 弹层里的列表项（画在自定义内容之前）。 */
  items?: RibbonMenuEntry[];
  children?: ReactNode;
}) {
  return (
    <RibbonMenu
      label={label}
      icon={icon}
      disabled={disabled}
      description={description}
      items={items}
      trigger={SplitTrigger}
      triggerProps={{ onMain, active, indicator }}
    >
      {children}
    </RibbonMenu>
  );
}

/**
 * 弹层里自定义内容的内边距。里面所有取值控件（色板、选项组、阴影预置）取完值就收起弹层，
 * 与列表项一致；滑杆与输入框不收（要连续调）。
 */
export function PopupBody({
  children,
  className,
}: {
  children: ReactNode;
  className?: string;
}) {
  const close = useCloseRibbonMenu();
  return (
    <PickFeedback onPick={close}>
      <div className={cn("px-2 py-1", className)}>{children}</div>
    </PickFeedback>
  );
}

/** 弹层里的分隔线（自定义内容里用）。 */
export function PopupSeparator() {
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
  const { t } = useTranslation();
  const { sel, caps, fill, setFill } = useStyleSelection();
  const actions = useEditorActions();
  const { lastUsed, themeColors, themeFills, themeLine } = actions;
  const fallbackColor = lastUsed.fill?.color ?? themeFills[0] ?? "";
  return (
    <SplitMenu
      icon="fill"
      label={t("ribbon.fill")}
      description={t("ribbon.hint.fill")}
      disabled={!caps.fill}
      indicator={fillIndicator(sel)}
      onMain={() => setFill(defaultLastUsed(actions).fill)}
    >
      <PopupBody>
        <FillEditor
          value={caps.fill ? fill : null}
          fallbackColor={fallbackColor}
          fallbackForeground={themeLine}
          themeColors={themeColors}
          standardColors={STANDARD_COLORS}
          compact
          onChange={setFill}
        />
      </PopupBody>
      <PopupSeparator />
      <OptionsMenuItem
        label={t("ribbon.menu.fillOptions")}
        onPick={() => actions.openStyleTab("fill")}
      />
    </SplitMenu>
  );
}

/** 线条分离按钮：主体套用上次使用的线条，箭头是线条弹层（选择集里有连接线时多出箭头）。 */
export function LineMenu() {
  const { t } = useTranslation();
  const { sel, caps, stroke, setStroke, patchStroke } = useStyleSelection();
  const actions = useEditorActions();
  const defaults = defaultLastUsed(actions);
  const fallbackWidth = defaults.stroke.width && defaults.stroke.width > 0 ? defaults.stroke.width : LINE_WIDTHS[1];
  const focus = sel.focus;
  // 箭头的回显对象得是连接线；回显对象不是连接线时照样列出箭头，只是不高亮
  const arrows: ArrowValues | null | undefined =
    sel.connectorCount === 0
      ? undefined
      : focus?.kind === "connector"
        ? { begin: focus.begin_arrow, end: focus.end_arrow }
        : null;
  return (
    <SplitMenu
      icon="line"
      label={t("ribbon.line")}
      description={t("ribbon.hint.line")}
      disabled={!caps.line}
      indicator={lineIndicator(sel)}
      onMain={() => setStroke(defaults.stroke)}
    >
      <PopupBody>
        <LineEditor
          value={caps.line ? stroke : null}
          fallbackColor={defaults.stroke.color ?? ""}
          fallbackWidth={fallbackWidth}
          themeColors={actions.themeColors}
          standardColors={STANDARD_COLORS}
          compact
          arrows={arrows}
          onChange={patchStroke}
          onArrowChange={(end, arrow) =>
            actions.setStyle(
              styleChange(end === "begin" ? { begin_arrow: arrow } : { end_arrow: arrow }),
            )
          }
        />
      </PopupBody>
      <PopupSeparator />
      <OptionsMenuItem
        label={t("ribbon.menu.lineOptions")}
        onPick={() => actions.openStyleTab("line")}
      />
    </SplitMenu>
  );
}

/** 阴影分离按钮：主体套用上次使用的阴影，箭头是阴影弹层（无阴影 + 五个外阴影预置 + 种类）。 */
export function ShadowMenu() {
  const { t } = useTranslation();
  const { sel, caps, shadowMixed, setShadow } = useStyleSelection();
  const actions = useEditorActions();
  // 换种类时保留颜色 / 不透明度 / 模糊 / 偏移；多选种类不一致时不高亮
  const kindMixed = sel.items.some(
    (item) => item.kind === "shape" && !sameShadowKind(item.shadow, sel.focus?.shadow ?? null),
  );
  return (
    <SplitMenu
      icon="shadow"
      label={t("ribbon.shadow")}
      description={t("ribbon.hint.shadow")}
      disabled={!caps.shadow}
      onMain={() => setShadow(defaultLastUsed(actions).shadow)}
    >
      <PopupBody>
        <ShadowChoices
          value={sel.focus?.shadow}
          mixed={shadowMixed}
          onPick={setShadow}
          className="px-0"
        />
      </PopupBody>
      <PopupBody>
        <ChoiceGroup
          label={t("panel.shadowKind")}
          choices={[
            { value: "outer", label: t("ribbon.style.shadowOn") },
            { value: "inner", label: t("ribbon.style.shadowInner") },
            { value: "perspective", label: t("ribbon.style.shadowPerspective") },
          ]}
          value={kindMixed ? null : shadowKindOf(sel.focus?.shadow)}
          onPick={(kind) => setShadow(withShadowKind(sel.focus?.shadow ?? null, kind))}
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
