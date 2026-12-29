import { isMacPlatform as isMac, commandKeys } from "@/lib/shortcuts";
import { alignmentAxis, alignmentTarget, ALIGNMENTS } from "@/lib/arrangeCommands";
import { preferences } from "@/preferences";
import { useState, type PointerEvent, type ReactNode } from "react";
import { useTranslation } from "react-i18next";

import {
  ArrowUpDown,
  ArrowLeftRight,
  MoveHorizontal,
  MoveVertical,
  RotateCw,
  Scaling,
} from "lucide-react";
import { RULER_UNITS, fromRulerUnit, toRulerUnit, type RulerUnit } from "@/lib/rulerUnits";
import { NumberField } from "@/components/ui/NumberField";
import { useEditorActions } from "@/lib/editorActions";
import {
  canReorder,
  canMatch,
  canMeasure,
  movableUnits,
  ratioProtected,
  sizeFocus,
  protectionTargets,
  arrangeCaps,
  selectionCaps,
  type ArrangeCaps,
  type SelectionCaps,
} from "@/lib/selectionCaps";
import { splitSymbolId } from "@/lib/symbolNames";
import {
  ELEMENT_SIZE_MAX,
  ELEMENT_SIZE_MIN,
  ROTATION_STEP,
  round2,
  shortcutLabel,
  type ShortcutId,
} from "@/lib/styleOptions";
import type { ArrangeAction } from "@/lib/types/bindings/ArrangeAction";
import type { DistributeAxis } from "@/lib/types/bindings/DistributeAxis";
import type { DistributeBasis } from "@/lib/types/bindings/DistributeBasis";
import type { SameWhat } from "@/lib/types/bindings/SameWhat";
import { cn } from "@/lib/utils";

import { RibbonGroup } from "./RibbonControls";
import { RibbonMenu, menuSeparator, useCloseRibbonMenu } from "./RibbonMenu";
import { ProtectionList } from "./protectionList";
import { SymbolPicker } from "./SymbolPicker";
import { DistributeIcon, Glyph, PopupBody, SplitMenu } from "./styleMenus";

/**
 * 「开始」选项卡的排列组：两行四列——位置 / 组合 / 翻转 / 旋转，对齐 / 大小 / 锁定 / 替换形状，
 * 每个都是下拉（组合与锁定是分离按钮：主体直接执行，箭头开弹层）。
 * 可用条件见 `lib/selectionCaps.ts` 的 `arrangeCaps`；置灰的按钮弹层打不开。
 */

/** 功能区按钮一次转 90°。 */
const QUARTER_TURN = 90;

/** 宫格里的一个图标按钮。 */
function GridButton({
  label,
  disabled,
  onPick,
  children,
}: {
  label: string;
  disabled: boolean;
  onPick: () => void;
  children: ReactNode;
}) {
  const close = useCloseRibbonMenu();
  return (
    <button
      type="button"
      role="menuitem"
      title={label}
      aria-label={label}
      disabled={disabled}
      onClick={() => {
        close();
        onPick();
      }}
      className={cn(
        "flex h-8 w-full items-center justify-center rounded-sm text-foreground hover:bg-menu-hover",
        disabled && "opacity-40 hover:bg-transparent",
      )}
    >
      {children}
    </button>
  );
}

/** 弹层里的一段：小标题 + 内容。 */
function FieldSet({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div role="group" aria-label={title} className="flex flex-col gap-1">
      <div className="text-tertiary">{title}</div>
      {children}
    </div>
  );
}

/** 与下方间距输入同序。每行先放等间隙，再放三种基准线。 */
const DISTRIBUTE: readonly [DistributeAxis, DistributeBasis | undefined, string, string][] = [
  ["vertical", undefined, "distributeV", ""],
  ["vertical", "start", "distributeV", "distributeByTop"],
  ["vertical", "center", "distributeV", "distributeByCenter"],
  ["vertical", "end", "distributeV", "distributeByBottom"],
  ["horizontal", undefined, "distributeH", ""],
  ["horizontal", "start", "distributeH", "distributeByLeft"],
  ["horizontal", "center", "distributeH", "distributeByCenter"],
  ["horizontal", "end", "distributeH", "distributeByRight"],
];

const SAME = [
  ["width", "sameWidth", MoveHorizontal],
  ["height", "sameHeight", MoveVertical],
  ["angle", "sameAngle", RotateCw],
  ["size", "sameSize", Scaling],
] as const;

export function AlignPopup({
  caps,
  floating,
  page,
  setPage,
}: { caps: ArrangeCaps } & (
  | { floating: true; page?: never; setPage?: never }
  | { floating?: false; page: boolean; setPage: (value: boolean) => void }
)) {
  const { t } = useTranslation();
  const m = (id: string) => t("ribbon.menu." + id);
  const a = (id: string) => t("ribbon.arrange." + id);
  const h = (id: string) => t("ribbon.hint." + id);
  const { scene, arrange, springMove, setSpringMove } = useEditorActions();
  const target = page ? "page" : alignmentTarget(caps);
  const selection = selectionCaps(scene);
  const counts = {
    horizontal: movableUnits(selection, "x"),
    vertical: movableUnits(selection, "y"),
  };
  return (
    <PopupBody className="flex flex-col gap-3 px-2 py-1.5 text-menu">
      <FieldSet title={m("alignSection")}>
        <div className="arrange-grid grid grid-cols-3 gap-y-1">
          {ALIGNMENTS.map(([alignment, id]) => (
            <GridButton
              key={id}
              label={m(id)}
              disabled={
                !caps.align ||
                (alignmentAxis(alignment) === "x" ? counts.horizontal : counts.vertical) === 0
              }
              onPick={() => arrange({ kind: "align", alignment, target })}
            >
              <Glyph name={id} />
            </GridButton>
          ))}
        </div>
        {!floating && (
          <label className="flex h-6 items-center gap-2 -mb-0.5">
            <input
              type="checkbox"
              className="accent-primary"
              checked={target === "page"}
              disabled={!caps.alignToSelection}
              onChange={(e) => setPage(e.target.checked)}
            />
            {a("targetPage")}
          </label>
        )}
        <label className="flex h-6 items-center gap-2" title={h("springMove")}>
          <input
            type="checkbox"
            className="accent-primary"
            data-spring-move=""
            checked={springMove}
            onChange={(e) => setSpringMove(e.target.checked)}
          />
          {a("springMove")}
        </label>
      </FieldSet>
      <div role="separator" className="h-px bg-border" />
      <FieldSet title={m("distributeSection")}>
        <div className="arrange-grid grid grid-cols-4 gap-y-1">
          {DISTRIBUTE.map(([axis, basis, id, by]) => (
            <GridButton
              key={axis + by}
              label={by ? m(id) + "（" + m(by) + "）" : m(id)}
              disabled={!caps.distribute || counts[axis] < 3}
              onPick={() => arrange({ kind: "distribute", axis, basis, target })}
            >
              <DistributeIcon axis={axis} basis={basis} />
            </GridButton>
          ))}
        </div>
      </FieldSet>
      {!floating && (
        <>
          <div role="separator" className="h-px bg-border" />
          <FieldSet title={a("gap")}>
            {(["vertical", "horizontal"] as const).map((axis) => {
              const gap =
                axis === "vertical"
                  ? scene?.selection?.vertical_gap
                  : scene?.selection?.horizontal_gap;
              const Axis = axis === "vertical" ? ArrowUpDown : ArrowLeftRight;
              return (
                <div
                  key={axis}
                  className="flex h-8 items-center justify-between gap-2 px-1"
                  title={a(axis + "Gap")}
                >
                  <Axis size={16} />
                  <NumberField
                    label={a(axis + "Gap")}
                    hideLabel
                    suffix="mm"
                    value={toRulerUnit(gap ?? 0, "mm")}
                    inlineUnit
                    mixed={caps.alignToSelection && gap == null}
                    disabled={!caps.alignToSelection || counts[axis] < 2}
                    min={toRulerUnit(-ELEMENT_SIZE_MAX, "mm")}
                    max={toRulerUnit(ELEMENT_SIZE_MAX, "mm")}
                    onCommit={(value) =>
                      arrange({ kind: "set_gap", axis, gap: fromRulerUnit(value, "mm") })
                    }
                  />
                </div>
              );
            })}
          </FieldSet>
        </>
      )}
    </PopupBody>
  );
}

const SIZE_OPTIONS = "editor.size.display";
interface DisplayOptions {
  unit: RulerUnit;
  precision: number;
  remember: boolean;
}
const DEFAULT_DISPLAY: DisplayOptions = { unit: "mm", precision: 2, remember: false };
function readDisplay(): DisplayOptions {
  try {
    const pref = JSON.parse(preferences.getItem(SIZE_OPTIONS) ?? "null");
    if (
      pref?.remember === true &&
      RULER_UNITS.includes(pref.unit) &&
      [0, 1, 2, 3, 4].includes(pref.precision)
    )
      return pref;
  } catch {
    /* 存储不可用时仍可编辑 */
  }
  return DEFAULT_DISPLAY;
}

function SizePopup({
  options,
  setOptions,
  caps,
  sel,
  onSize,
  onPosition,
  onRotation,
  onMakeSame,
}: {
  options: DisplayOptions;
  setOptions: (options: DisplayOptions) => void;
  caps: ArrangeCaps;
  sel: SelectionCaps;
  onSize: (size: { width?: number; height?: number; keep_ratio?: boolean }) => void;
  onPosition: (position: { x?: number; y?: number }) => void;
  onRotation: (degrees: number) => void;
  onMakeSame: (what: SameWhat) => void;
}) {
  const { t } = useTranslation();
  const actions = useEditorActions();
  const a = (id: string) => t(`ribbon.arrange.${id}`);
  const angleSource = sizeFocus(sel, "rotation");
  // 只选了部分单元格时也回显引擎实际调整的整表尺寸。
  const table = actions.scene?.selection?.table_metrics;
  const selection = actions.scene?.selection;
  const center = selection?.arrange_center ?? selection?.geometry.center;
  const protectedRatio = ratioProtected(sel);
  const { keepRatio, setKeepRatio } = actions;
  const linked = keepRatio || protectedRatio;
  const { unit, precision, remember } = options;
  const update = (patch: Partial<DisplayOptions>) => {
    const next = { ...options, ...patch };
    setOptions(next);
    try {
      if (next.remember) preferences.setItem(SIZE_OPTIONS, JSON.stringify(next));
      else preferences.removeItem(SIZE_OPTIONS);
    } catch {
      /* 保留本次选择 */
    }
  };
  const measure = (field: "width" | "height" | "x" | "y", raw: number) => {
    const size = field === "width" || field === "height";
    const label = size ? t("common." + field) : a(field);
    return (
      <div className="flex min-w-0 flex-1 items-center gap-1">
        <span className="w-3 shrink-0 text-xs">{field[0].toUpperCase()}</span>
        <NumberField
          label={label}
          hideLabel
          className="min-w-0 flex-1 [&>span]:w-full [&_input]:text-xs"
          value={toRulerUnit(raw, unit)}
          compactUnit
          inlineUnit
          suffix={unit}
          precision={precision}
          min={size ? toRulerUnit(ELEMENT_SIZE_MIN, unit) : undefined}
          max={size ? toRulerUnit(ELEMENT_SIZE_MAX, unit) : undefined}
          disabled={!canMeasure(sel, field, keepRatio)}
          onCommit={(value) => {
            const pt = fromRulerUnit(value, unit);
            if (size)
              onSize({
                [field]: Math.max(ELEMENT_SIZE_MIN, Math.min(ELEMENT_SIZE_MAX, pt)),
                keep_ratio: keepRatio,
              });
            else onPosition({ [field]: pt });
          }}
        />
      </div>
    );
  };
  const choice =
    "h-7 flex-1 min-w-0 rounded-sm border border-border bg-background px-1.5 text-xs text-foreground focus:border-primary";
  return (
    <PopupBody className="flex flex-col gap-2.5 px-2.5 py-3.5 text-menu">
      <FieldSet title={a("size") + " (" + unit + ")"}>
        <div className="flex items-center gap-1">
          {measure("width", table?.[1] ?? sizeFocus(sel, "width", keepRatio)?.width ?? 0)}
          <button
            type="button"
            role="menuitem"
            title={a("lockRatio")}
            aria-label={a("lockRatio")}
            aria-pressed={linked}
            disabled={
              protectedRatio ||
              (!canMeasure(sel, "width", false) && !canMeasure(sel, "height", false))
            }
            onClick={() => setKeepRatio(!keepRatio)}
            className={cn(
              "flex h-6 w-6 items-center justify-center rounded-sm hover:bg-menu-hover",
              linked && "bg-accent text-primary",
            )}
          >
            <Glyph name="linkRatio" />
          </button>
          {measure("height", table?.[2] ?? sizeFocus(sel, "height", keepRatio)?.height ?? 0)}
        </div>
      </FieldSet>
      <FieldSet title={a("position")}>
        <div className="flex gap-8">
          {measure("x", center?.x ?? 0)}
          {measure("y", center?.y ?? 0)}
        </div>
      </FieldSet>
      <div role="group" aria-label={a("rotation")} className="flex items-center justify-between">
        <span>{a("rotation")}</span>
        <NumberField
          label={a("angle")}
          hideLabel
          value={round2(angleSource?.rotation ?? 0)}
          min={-360}
          max={360}
          step={ROTATION_STEP}
          suffix="°"
          disabled={!caps.rotation}
          onCommit={onRotation}
        />
      </div>
      <div role="separator" className="h-px bg-border" />
      <FieldSet title={a("same")}>
        <div className="grid grid-cols-4 gap-1">
          {SAME.map(([what, id, Symbol]) => (
            <GridButton
              key={what}
              label={t("ribbon.menu." + id)}
              disabled={!canMatch(sel, what)}
              onPick={() => onMakeSame(what)}
            >
              <Symbol size={18} />
            </GridButton>
          ))}
        </div>
      </FieldSet>
      <div role="separator" className="h-px bg-border" />
      <div className="flex items-center gap-2">
        <label className="flex flex-1 items-center gap-1 text-xs">
          {t("ribbon.unit")}
          <select
            aria-label={t("ribbon.unit")}
            className={choice}
            value={unit}
            onChange={(e) => update({ unit: e.target.value as RulerUnit })}
          >
            {RULER_UNITS.map((id) => (
              <option key={id} value={id}>
                {t("ruler.unit." + id)}
              </option>
            ))}
          </select>
        </label>
        <label className="flex flex-1 items-center gap-1 text-xs">
          {a("precision")}
          <select
            aria-label={a("precision")}
            className={choice}
            value={precision}
            onChange={(e) => update({ precision: Number(e.target.value) })}
          >
            {[0, 1, 2, 3, 4].map((n) => (
              <option key={n} value={n}>
                {(1).toFixed(n)}
              </option>
            ))}
          </select>
        </label>
      </div>
      <label className="flex h-6 items-center gap-2">
        <input
          type="checkbox"
          className="accent-primary"
          checked={remember}
          onChange={(e) => update({ remember: e.target.checked })}
        />
        {a("remember")}
      </label>
    </PopupBody>
  );
}

function TransformButton({
  name,
  disabled,
  run,
}: {
  name: "flipHorizontal" | "flipVertical" | "rotateClockwise" | "rotateCounterClockwise";
  disabled: boolean;
  run: () => void;
}) {
  const { t } = useTranslation();
  const close = useCloseRibbonMenu();
  const label = t("ribbon.menu." + name);
  return (
    <button
      type="button"
      role="menuitem"
      aria-label={label}
      title={label + " " + shortcutLabel(name, isMac())}
      disabled={disabled}
      className="flex h-8 w-8 shrink-0 items-center justify-center rounded-sm hover:bg-menu-hover disabled:opacity-40"
      onClick={() => {
        close();
        run();
      }}
    >
      <Glyph name={name} />
    </button>
  );
}

/** 这里只将表盘上的指针换算为输入值。旋转与受保护对象的处理交给引擎。 */
function AngleControl({
  angle,
  disabled,
  commit,
}: {
  angle: number;
  disabled: boolean;
  commit: (degrees: number) => void;
}) {
  const { t } = useTranslation();
  const [draft, setDraft] = useState<number | null>(null);
  const read = (e: PointerEvent<HTMLButtonElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    const x = e.clientX - r.left - r.width / 2;
    const y = e.clientY - r.top - r.height / 2;
    if (Math.hypot(x, y) < 2) return 0;
    const step = e.shiftKey ? ROTATION_STEP : 1;
    return (Math.round((Math.atan2(x, -y) * 180) / Math.PI / step) * step + 360) % 360;
  };
  const value = draft ?? angle;
  return (
    <>
      <button
        type="button"
        role="slider"
        aria-label={t("ribbon.arrange.dial")}
        aria-valuenow={((value % 360) + 360) % 360}
        aria-valuemin={0}
        aria-valuemax={360}
        disabled={disabled}
        className="flex h-8 w-8 shrink-0 touch-none items-center justify-center rounded-sm hover:bg-menu-hover disabled:opacity-40"
        onPointerDown={(e) => {
          if (e.button !== 0) return;
          e.currentTarget.setPointerCapture(e.pointerId);
          setDraft(read(e));
        }}
        onPointerMove={(e) => {
          if (e.currentTarget.hasPointerCapture(e.pointerId)) setDraft(read(e));
        }}
        onPointerUp={(e) => {
          if (!e.currentTarget.hasPointerCapture(e.pointerId)) return;
          e.currentTarget.releasePointerCapture(e.pointerId);
          setDraft(null);
          const next = read(e);
          if (next !== angle) commit(next);
        }}
        onLostPointerCapture={() => setDraft(null)}
        onKeyDown={(e) => {
          const step = e.shiftKey ? ROTATION_STEP : 1;
          const delta = (
            { ArrowUp: step, ArrowRight: step, ArrowDown: -step, ArrowLeft: -step } as Record<
              string,
              number
            >
          )[e.key];
          if (!delta && e.key !== "Home" && e.key !== "End") return;
          e.preventDefault();
          e.stopPropagation();
          commit(
            e.key === "Home" ? 0 : e.key === "End" ? 359 : (((angle + delta) % 360) + 360) % 360,
          );
        }}
      >
        <svg
          width={22}
          height={22}
          viewBox="0 0 22 22"
          aria-hidden
          fill="none"
          stroke="currentColor"
          strokeWidth={1.5}
        >
          <circle cx="11" cy="11" r="9.5" />
          <path d="M11 11V2" transform={"rotate(" + value + " 11 11)"} />
        </svg>
      </button>
      <NumberField
        label={t("ribbon.arrange.angle")}
        hideLabel
        value={value}
        min={-360}
        max={360}
        disabled={disabled}
        suffix="°"
        onCommit={commit}
      />
    </>
  );
}

/** 普通与专注模式共用同一套排列操作，只有触发器的显示方式不同。 */
function useArrangementMenus(compact: boolean) {
  const { t } = useTranslation();
  const actions = useEditorActions();
  const sel = selectionCaps(actions.scene);
  const caps = arrangeCaps(sel);
  const b = (id: string) => t(`ribbon.${id}`);
  const m = (id: string) => t(`ribbon.menu.${id}`);
  const h = (id: string) => t(`ribbon.hint.${id}`);
  const key = (id: ShortcutId) => shortcutLabel(id, isMac());
  const arrange = actions.arrange;
  // 固定时内容从下拉菜单移入独立浮层。本次选项属于菜单，重新打开时才读取偏好。
  const [page, setPage] = useState(false);
  const [options, setOptions] = useState(DEFAULT_DISPLAY);
  return {
    position: (
      <RibbonMenu
        searchCommand={compact ? undefined : "home.position"}
        iconOnly={compact}
        icon="position"
        label={b("position")}
        pinTitle={b("position")}
        popupClassName="min-w-position-popup h-position-popup-h py-1"
        description={h("position")}
        disabled={!caps.position}
        items={[
          {
            label: m("toFront"),
            iconNode: <Glyph name="toFront" />,
            shortcut: key("bringToFront"),
            disabled: !canReorder(actions.scene, "to_front"),
            onPick: () => arrange({ kind: "reorder", order: "to_front" }),
          },
          {
            label: m("toBack"),
            iconNode: <Glyph name="toBack" />,
            shortcut: key("sendToBack"),
            disabled: !canReorder(actions.scene, "to_back"),
            onPick: () => arrange({ kind: "reorder", order: "to_back" }),
          },
          {
            label: m("forward"),
            iconNode: <Glyph name="forward" />,
            shortcut: key("bringForward"),
            disabled: !canReorder(actions.scene, "forward"),
            onPick: () => arrange({ kind: "reorder", order: "forward" }),
          },
          {
            label: m("backward"),
            iconNode: <Glyph name="backward" />,
            shortcut: key("sendBackward"),
            disabled: !canReorder(actions.scene, "backward"),
            onPick: () => arrange({ kind: "reorder", order: "backward" }),
          },
        ]}
      />
    ),
    align: (
      <RibbonMenu
        searchCommand={compact ? undefined : "home.align"}
        iconOnly={compact}
        icon="align"
        label={b("align")}
        pinTitle={t("ribbon.arrange.alignTitle")}
        onOpen={() => setPage(false)}
        popupClassName="!w-align-popup py-1 text-menu"
        description={h("align")}
        disabled={!caps.align}
      >
        <AlignPopup caps={caps} page={page} setPage={setPage} />
      </RibbonMenu>
    ),
    size: (
      <RibbonMenu
        searchCommand={compact ? undefined : "home.size"}
        iconOnly={compact}
        icon="size"
        label={b("size")}
        pinTitle={t("ribbon.arrange.sizeTitle")}
        onOpen={() => setOptions(readDisplay())}
        popupClassName="!w-size-popup py-1 text-menu"
        description={h("size")}
        disabled={!caps.size}
      >
        <SizePopup
          options={options}
          setOptions={setOptions}
          caps={caps}
          sel={sel}
          onSize={(size) => arrange({ kind: "set_size", ...size })}
          onPosition={(position) => arrange({ kind: "set_center", ...position })}
          onRotation={(degrees) => arrange({ kind: "set_rotation", degrees })}
          onMakeSame={(what) => arrange({ kind: "make_same", what })}
        />
      </RibbonMenu>
    ),
  };
}

export function FocusArrangeMenus() {
  const menus = useArrangementMenus(true);
  return (
    <>
      {menus.position}
      {menus.align}
      {menus.size}
    </>
  );
}

/** 「开始」选项卡的排列组。 */
export function ArrangeGroup() {
  const menus = useArrangementMenus(false);
  const { t } = useTranslation();
  const actions = useEditorActions();
  const sel = selectionCaps(actions.scene);
  const caps = arrangeCaps(sel);
  const focus = sizeFocus(sel);
  const angleSource = sizeFocus(sel, "rotation");
  const b = (id: string) => t(`ribbon.${id}`);
  const m = (id: string) => t(`ribbon.menu.${id}`);
  const h = (id: string) => t(`ribbon.hint.${id}`);
  const key = (id: ShortcutId) => shortcutLabel(id, isMac());
  const arrange = (action: ArrangeAction) => actions.arrange(action);
  const lockTargets = protectionTargets(actions.scene);
  const anyLocked = lockTargets.some((item) => item.locked);
  const canGroup = caps.group || caps.grouped;

  return (
    <RibbonGroup
      label={t("ribbon.groups.arrange")}
      launcher={{
        label: t("autoLayout.title"),
        dialog: true,
        disabled: !actions.scene?.items.length,
        onClick: actions.openLayout,
      }}
    >
      <div className="arrange-actions grid grid-flow-row grid-rows-2 gap-x-1 gap-y-2.5 pt-1">
        {menus.position}
        <SplitMenu
          icon="group"
          label={caps.grouped ? m("ungroup") : b("group")}
          description={h("group")}
          disabled={!canGroup}
          active={caps.grouped}
          onMain={() => arrange({ kind: caps.grouped ? "ungroup" : "group" })}
          items={[
            {
              label: m("group"),
              shortcut: commandKeys("group"),
              icon: "group",
              disabled: !caps.group,
              onPick: () => arrange({ kind: "group" }),
            },
            {
              label: m("ungroup"),
              shortcut: commandKeys("ungroup"),
              icon: "ungroup",
              active: caps.grouped,
              disabled: !caps.grouped,
              onPick: () => arrange({ kind: "ungroup" }),
            },
          ]}
        />
        <RibbonMenu
          searchCommand="home.flip"
          icon="flip"
          label={b("flip")}
          pinTitle={b("flip")}
          description={h("flip")}
          disabled={!caps.flip}
          popupClassName="!w-flip-popup py-1"
        >
          <div className="flex h-12 items-center gap-6 px-2.5 pb-1 text-menu">
            <span>{t("ribbon.arrange.mirror")}</span>
            {(["flipHorizontal", "flipVertical"] as const).map((id) => (
              <TransformButton
                key={id}
                name={id}
                disabled={!caps.flip}
                run={() => arrange({ kind: "flip", horizontal: id === "flipHorizontal" })}
              />
            ))}
          </div>
        </RibbonMenu>
        <RibbonMenu
          searchCommand="home.rotate"
          icon="rotate"
          label={b("rotate")}
          pinTitle={b("rotate")}
          description={h("rotate")}
          disabled={!caps.rotate && !caps.rotation}
          popupClassName="!w-rotate-popup py-1"
        >
          <div className="flex h-12 items-center justify-between px-2.5 pb-1 text-menu">
            <span>{b("rotate")}</span>
            {(["rotateClockwise", "rotateCounterClockwise"] as const).map((id) => (
              <TransformButton
                key={id}
                name={id}
                disabled={!caps.rotate || movableUnits(sel, "rotation") === 0}
                run={() =>
                  arrange({
                    kind: "rotate",
                    degrees: id === "rotateClockwise" ? QUARTER_TURN : -QUARTER_TURN,
                  })
                }
              />
            ))}
            <AngleControl
              key={actions.scene?.selection?.ids.join(",")}
              disabled={!caps.rotation}
              angle={angleSource?.rotation ?? 0}
              commit={(degrees) => arrange({ kind: "set_rotation", degrees })}
            />
          </div>
        </RibbonMenu>
        {menus.align}
        {menus.size}
        <SplitMenu
          icon={caps.locked ? "unlock" : "lock"}
          pinTitle={t("ribbon.protection.title")}
          popupClassName="!min-w-size-popup py-1 text-menu"
          label={caps.locked ? m("unlock") : b("lock")}
          description={h("lock")}
          disabled={!caps.lock}
          active={caps.locked}
          onMain={() => arrange({ kind: caps.locked ? "unlock" : "lock" })}
          items={[
            {
              label: m("lock"),
              shortcut: caps.locked ? undefined : key("toggleLock"),
              iconNode: <Glyph name="lock" />,
              active: caps.locked,
              disabled: caps.locked,
              onPick: () => arrange({ kind: "lock" }),
            },
            {
              label: m("unlock"),
              shortcut: caps.locked ? key("toggleLock") : undefined,
              iconNode: <Glyph name="unlock" />,
              disabled: !anyLocked,
              onPick: () => arrange({ kind: "unlock" }),
            },
            menuSeparator(),
          ]}
        >
          {/* 保护清单：勾选即调排列命令（浮层不收），混合态半选；跳过锁定层，保留单独锁定的对象 */}
          <ProtectionList
            items={lockTargets}
            onToggle={(aspect, on) => arrange({ kind: "set_protection", aspect, on })}
            onClear={() => arrange({ kind: "clear_protection" })}
          />
        </SplitMenu>
        <RibbonMenu
          searchCommand="home.replaceShape"
          icon="replaceShape"
          label={b("replaceShape")}
          description={h("replaceShape")}
          disabled={!caps.replaceShape}
        >
          {/* 当前值：符号包里的符号按 `包/符号` 标，内置形状按形状名标 */}
          <SymbolPicker
            value={focus?.stencil ?? focus?.shape}
            onPick={(id) => arrange({ kind: "replace_shape", ...splitSymbolId(id) })}
          />
        </RibbonMenu>
      </div>
    </RibbonGroup>
  );
}
