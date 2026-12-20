import { useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";

import {
  ArrowUpDown,
  ArrowLeftRight,
  Equal,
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
import type { ArrangeTarget } from "@/lib/types/bindings/ArrangeTarget";
import type { Alignment } from "@/lib/types/bindings/Alignment";
import type { ArrangeAction } from "@/lib/types/bindings/ArrangeAction";
import type { DistributeAxis } from "@/lib/types/bindings/DistributeAxis";
import type { DistributeBasis } from "@/lib/types/bindings/DistributeBasis";
import type { SameWhat } from "@/lib/types/bindings/SameWhat";
import { cn } from "@/lib/utils";

import { RibbonGroup } from "./RibbonControls";
import { RibbonMenu, menuSeparator, useCloseRibbonMenu } from "./RibbonMenu";
import { ProtectionList } from "./protectionList";
import { SymbolPicker } from "./SymbolPicker";
import { DistributeIcon, Glyph, PopupBody, SplitMenu, type GlyphName } from "./styleMenus";

/**
 * 「开始」选项卡的排列组：两行四列——位置 / 组合 / 翻转 / 旋转，对齐 / 大小 / 锁定 / 替换形状，
 * 每个都是下拉（组合与锁定是分离按钮：主体直接执行，箭头开弹层）。
 * 可用条件见 `lib/selectionCaps.ts` 的 `arrangeCaps`；置灰的按钮弹层打不开。
 */

/** 功能区按钮一次转 90°。 */
const QUARTER_TURN = 90;

/** 快捷键提示按平台写：Mac 用符号。 */
const isMac = () => typeof navigator !== "undefined" && /mac/i.test(navigator.platform ?? "");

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

/** 六个对齐方向：对齐方式、词条 `ribbon.menu.<id>`、自绘图标名。 */
const ALIGNMENTS: readonly [Alignment, string, GlyphName][] = [
  ["left", "alignLeft", "alignLeft"],
  ["center", "alignCenterH", "alignCenterH"],
  ["right", "alignRight", "alignRight"],
  ["top", "alignTop", "alignTop"],
  ["middle", "alignMiddle", "alignMiddle"],
  ["bottom", "alignBottom", "alignBottom"],
];

/** 等距分布：每个轴向依次为开头、中线、末端、等间隙。 */
const DISTRIBUTE: readonly [DistributeAxis, DistributeBasis | undefined, string, string][] = [
  ["horizontal", "start", "distributeH", "distributeByLeft"],
  ["horizontal", "center", "distributeH", "distributeByCenter"],
  ["horizontal", "end", "distributeH", "distributeByRight"],
  ["horizontal", undefined, "distributeH", ""],
  ["vertical", "start", "distributeV", "distributeByTop"],
  ["vertical", "center", "distributeV", "distributeByCenter"],
  ["vertical", "end", "distributeV", "distributeByBottom"],
  ["vertical", undefined, "distributeV", ""],
];

const SAME = [
  ["width", "sameWidth", MoveHorizontal],
  ["height", "sameHeight", MoveVertical],
  ["angle", "sameAngle", RotateCw],
  ["size", "sameSize", Scaling],
] as const;

function AlignPopup({
  caps,
  onAlign,
  onDistribute,
}: {
  caps: ArrangeCaps;
  onAlign: (alignment: Alignment, target: ArrangeTarget) => void;
  onDistribute: (
    axis: DistributeAxis,
    basis: DistributeBasis | undefined,
    target: ArrangeTarget,
  ) => void;
}) {
  const { t } = useTranslation();
  const m = (id: string) => t("ribbon.menu." + id);
  const a = (id: string) => t("ribbon.arrange." + id);
  const { scene, arrange } = useEditorActions();
  const [page, setPage] = useState(false);
  const target = page ? "page" : "selection";
  return (
    <PopupBody className="flex flex-col gap-3 px-2 py-1.5 text-menu">
      <FieldSet title={m("alignSection")}>
        <div className="arrange-grid grid grid-cols-3 gap-y-1">
          {ALIGNMENTS.map(([alignment, id, glyph]) => (
            <GridButton
              key={id}
              label={m(id)}
              disabled={page ? !caps.align : !caps.alignToSelection}
              onPick={() => onAlign(alignment, target)}
            >
              <Glyph name={glyph} />
            </GridButton>
          ))}
        </div>
        <label className="flex h-6 items-center gap-2 -mb-0.5">
          <input
            type="checkbox"
            className="accent-primary"
            checked={page}
            onChange={(e) => setPage(e.target.checked)}
          />
          {a("targetPage")}
        </label>
      </FieldSet>
      <div role="separator" className="h-px bg-border" />
      <FieldSet title={m("distributeSection")}>
        <div className="arrange-grid grid grid-cols-4 gap-y-1">
          {DISTRIBUTE.map(([axis, basis, id, by]) => (
            <GridButton
              key={axis + by}
              label={by ? m(id) + "（" + m(by) + "）" : m(id)}
              disabled={!caps.distribute}
              onPick={() => onDistribute(axis, basis, target)}
            >
              {basis ? (
                <DistributeIcon axis={axis} basis={basis} />
              ) : (
                <Equal size={18} className={axis === "horizontal" ? "rotate-90" : ""} />
              )}
            </GridButton>
          ))}
        </div>
      </FieldSet>
      <div role="separator" className="h-px bg-border" />
      <FieldSet title={a("gap")}>
        {(["vertical", "horizontal"] as const).map((axis) => {
          const gap =
            axis === "vertical" ? scene?.selection?.vertical_gap : scene?.selection?.horizontal_gap;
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
                mixed={gap == null}
                disabled={!caps.alignToSelection}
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
    const pref = JSON.parse(localStorage.getItem(SIZE_OPTIONS) ?? "null");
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
  caps,
  sel,
  markAngle,
  onSize,
  onPosition,
  onRotation,
  onMakeSame,
}: {
  caps: ArrangeCaps;
  sel: SelectionCaps;
  /** 打开弹层是为了输入角度（从「其他旋转选项…」进来）：焦点落到角度上。 */
  markAngle: boolean;
  onSize: (size: { width?: number; height?: number; keep_ratio?: boolean }) => void;
  onPosition: (position: { x?: number; y?: number }) => void;
  onRotation: (degrees: number) => void;
  onMakeSame: (what: SameWhat) => void;
}) {
  const { t } = useTranslation();
  const actions = useEditorActions();
  const a = (id: string) => t(`ribbon.arrange.${id}`);
  const focus = sel.focus;
  // 位置显示的是选区外接框的左上角（引擎设置位置用的就是它），尺寸取回显对象自己的
  const origin = sel.items.length > 0 ? actions.scene?.selection?.geometry.bounds : null;
  const { keepRatio, setKeepRatio } = actions;
  const [options, setOptions] = useState(readDisplay);
  const { unit, precision, remember } = options;
  const update = (patch: Partial<DisplayOptions>) => {
    const next = { ...options, ...patch };
    setOptions(next);
    try {
      if (next.remember) localStorage.setItem(SIZE_OPTIONS, JSON.stringify(next));
      else localStorage.removeItem(SIZE_OPTIONS);
    } catch {
      /* 保留本次选择 */
    }
  };
  const measure = (field: "width" | "height" | "x" | "y", raw: number) => {
    const size = field === "width" || field === "height";
    const label = size ? t("common." + field) : a(field);
    return (
      <div className="flex items-center gap-1">
        <span className="w-3 text-xs">{field[0].toUpperCase()}</span>
        <NumberField
          label={label}
          hideLabel
          value={toRulerUnit(raw, unit)}
          precision={precision}
          min={size ? toRulerUnit(ELEMENT_SIZE_MIN, unit) : undefined}
          max={size ? toRulerUnit(ELEMENT_SIZE_MAX, unit) : undefined}
          disabled={!caps.size}
          onCommit={(value) => {
            const pt = fromRulerUnit(value, unit);
            if (size)
              onSize({
                [field]: Math.max(ELEMENT_SIZE_MIN, Math.min(ELEMENT_SIZE_MAX, pt)),
                ...(keepRatio ? { keep_ratio: true } : {}),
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
    <PopupBody className="flex flex-col gap-2.5 px-2.5 py-3 text-menu">
      <FieldSet title={a("size") + " (" + unit + ")"}>
        <div className="flex items-center justify-between">
          {measure("width", focus?.width ?? 0)}
          <button
            type="button"
            role="menuitem"
            title={a("lockRatio")}
            aria-label={a("lockRatio")}
            aria-pressed={keepRatio}
            disabled={!caps.size}
            onClick={() => setKeepRatio(!keepRatio)}
            className={cn(
              "flex h-6 w-6 items-center justify-center rounded-sm hover:bg-menu-hover",
              keepRatio && "bg-accent text-primary",
            )}
          >
            <Glyph name="linkRatio" />
          </button>
          {measure("height", focus?.height ?? 0)}
        </div>
      </FieldSet>
      <FieldSet title={a("position")}>
        <div className="flex justify-between">
          {measure("x", origin?.min_x ?? 0)}
          {measure("y", origin?.min_y ?? 0)}
        </div>
      </FieldSet>
      <div role="group" aria-label={a("rotation")} className="flex items-center justify-between">
        <span>{a("rotation")}</span>
        <NumberField
          label={a("angle")}
          hideLabel
          value={round2(focus?.rotation ?? 0)}
          min={-360}
          max={360}
          step={ROTATION_STEP}
          suffix="°"
          disabled={!caps.rotation}
          focusMark={markAngle}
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
              disabled={!caps.makeSame}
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

/** 「开始」选项卡的排列组。 */
export function ArrangeGroup() {
  const { t } = useTranslation();
  const actions = useEditorActions();
  const sel = selectionCaps(actions.scene);
  const caps = arrangeCaps(sel);
  const focus = sel.focus;
  const b = (id: string) => t(`ribbon.${id}`);
  const m = (id: string) => t(`ribbon.menu.${id}`);
  const h = (id: string) => t(`ribbon.hint.${id}`);
  const key = (id: ShortcutId) => shortcutLabel(id, isMac());
  const arrange = (action: ArrangeAction) => actions.arrange(action);
  const anyLocked = sel.items.some((item) => item.locked);
  // 「大小」弹层受控：「其他旋转选项…」从旋转菜单里把它打开，并把焦点落到角度上
  const [sizeOpen, setSizeOpen] = useState(false);
  const [focusAngle, setFocusAngle] = useState(false);
  const canGroup = caps.group || caps.grouped;

  return (
    <RibbonGroup label={t("ribbon.groups.arrange")}>
      <div className="arrange-actions grid grid-flow-row grid-rows-2 gap-x-1 gap-y-2.5 pt-1">
        <RibbonMenu
          icon="position"
          label={b("position")}
          pinTitle={b("position")}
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
              disabled: caps.grouped || !caps.group,
              onPick: () => arrange({ kind: "group" }),
            },
            {
              label: m("ungroup"),
              active: caps.grouped,
              disabled: !caps.grouped,
              onPick: () => arrange({ kind: "ungroup" }),
            },
          ]}
        />
        <RibbonMenu
          icon="flip"
          label={b("flip")}
          pinTitle={b("flip")}
          description={h("flip")}
          disabled={!caps.flip}
          items={[
            {
              label: m("flipHorizontal"),
              iconNode: <Glyph name="flipHorizontal" />,
              shortcut: key("flipHorizontal"),
              onPick: () => arrange({ kind: "flip", horizontal: true }),
            },
            {
              label: m("flipVertical"),
              iconNode: <Glyph name="flipVertical" />,
              shortcut: key("flipVertical"),
              onPick: () => arrange({ kind: "flip", horizontal: false }),
            },
          ]}
        />
        <RibbonMenu
          icon="rotate"
          label={b("rotate")}
          pinTitle={b("rotate")}
          description={h("rotate")}
          disabled={!caps.rotate}
          items={[
            {
              label: m("rotateClockwise"),
              iconNode: <Glyph name="rotateClockwise" />,
              shortcut: key("rotateClockwise"),
              onPick: () => arrange({ kind: "rotate", degrees: QUARTER_TURN }),
            },
            {
              label: m("rotateCounterClockwise"),
              iconNode: <Glyph name="rotateCounterClockwise" />,
              shortcut: key("rotateCounterClockwise"),
              onPick: () => arrange({ kind: "rotate", degrees: -QUARTER_TURN }),
            },
            menuSeparator(),
            {
              label: m("rotateMore"),
              // 没有可转的图形 / 文本框时角度无处可填：这一项与「大小」一起置灰
              disabled: !caps.rotation,
              onPick: () => {
                setFocusAngle(true);
                setSizeOpen(true);
              },
            },
          ]}
        />
        <RibbonMenu
          icon="align"
          label={b("align")}
          pinTitle={t("ribbon.arrange.alignTitle")}
          popupClassName="!w-align-popup py-1 text-menu"
          description={h("align")}
          disabled={!caps.align}
        >
          <AlignPopup
            caps={caps}
            onAlign={(alignment, target) => arrange({ kind: "align", alignment, target })}
            onDistribute={(axis, basis, target) =>
              arrange({ kind: "distribute", axis, basis, target })
            }
          />
        </RibbonMenu>
        <RibbonMenu
          icon="size"
          label={b("size")}
          pinTitle={t("ribbon.arrange.sizeTitle")}
          popupClassName="!w-size-popup py-1 text-menu"
          description={h("size")}
          disabled={!caps.size}
          open={sizeOpen}
          onOpenChange={(open) => {
            setSizeOpen(open);
            if (!open) setFocusAngle(false);
          }}
        >
          <SizePopup
            caps={caps}
            sel={sel}
            markAngle={focusAngle}
            onSize={(size) => arrange({ kind: "set_size", ...size })}
            onPosition={(position) => arrange({ kind: "set_position", ...position })}
            onRotation={(degrees) => arrange({ kind: "set_rotation", degrees })}
            onMakeSame={(what) => arrange({ kind: "make_same", what })}
          />
        </RibbonMenu>
        <SplitMenu
          icon="lock"
          label={caps.locked ? m("unlock") : b("lock")}
          description={h("lock")}
          disabled={!caps.lock}
          active={caps.locked}
          onMain={() => arrange({ kind: caps.locked ? "unlock" : "lock" })}
          items={[
            {
              label: m("lock"),
              iconNode: <Glyph name="lock" />,
              active: caps.locked,
              disabled: caps.locked,
              onPick: () => arrange({ kind: "lock" }),
            },
            {
              label: m("unlock"),
              iconNode: <Glyph name="unlock" />,
              disabled: !anyLocked,
              onPick: () => arrange({ kind: "unlock" }),
            },
            menuSeparator(),
          ]}
        >
          {/* 保护清单：勾选即调排列命令（浮层不收），混合态半选；作用于选区里的全部元素（锁定的也算） */}
          <ProtectionList
            items={sel.items}
            onToggle={(aspect, on) => arrange({ kind: "set_protection", aspect, on })}
            onClear={() => arrange({ kind: "clear_protection" })}
          />
        </SplitMenu>
        <RibbonMenu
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
