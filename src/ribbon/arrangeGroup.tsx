import { useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";

import { ComingSoon } from "@/components/StyleControls";
import { NumberField } from "@/components/ui/NumberField";
import { useEditorActions } from "@/lib/editorActions";
import { arrangeCaps, selectionCaps, type ArrangeCaps, type SelectionCaps } from "@/lib/selectionCaps";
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
import {
  DistributeIcon,
  Glyph,
  PopupBody,
  PopupSeparator,
  SplitMenu,
  type GlyphName,
} from "./styleMenus";

/**
 * 「开始」选项卡的排列组：两行四列——位置 / 组合 / 翻转 / 旋转，对齐 / 大小 / 锁定 / 替换形状，
 * 每个都是下拉（组合与锁定是分离按钮：主体直接执行，箭头开弹层）。
 * 可用条件见 `lib/selectionCaps.ts` 的 `arrangeCaps`；置灰的按钮弹层打不开。
 */

/** 功能区按钮一次转 90°。 */
const QUARTER_TURN = 90;

/** 快捷键提示按平台写：Mac 用符号。 */
const isMac = () =>
  typeof navigator !== "undefined" && /mac/i.test(navigator.platform ?? "");

/** 弹层里的图标宫格：一排三个，按钮带自绘图标（无障碍名称挂在外面的 FieldSet 上）。 */
function IconGrid({ children }: { children: ReactNode }) {
  return <div className="grid w-fit grid-cols-3 gap-1">{children}</div>;
}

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
        "flex h-6 w-7 items-center justify-center rounded-sm border border-border text-foreground hover:border-primary hover:bg-accent hover:text-primary",
        disabled && "border-border text-disabled hover:bg-transparent hover:text-disabled",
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

/** 等距分布：两个轴向 × 三种基准边（不给基准就是等间隙）。 */
const DISTRIBUTE: readonly [DistributeAxis, DistributeBasis, string, string][] = [
  ["horizontal", "start", "distributeH", "distributeByLeft"],
  ["horizontal", "center", "distributeH", "distributeByCenter"],
  ["horizontal", "end", "distributeH", "distributeByRight"],
  ["vertical", "start", "distributeV", "distributeByTop"],
  ["vertical", "center", "distributeV", "distributeByCenter"],
  ["vertical", "end", "distributeV", "distributeByBottom"],
];

const SAME: readonly [SameWhat, string][] = [
  ["size", "sameSize"],
  ["width", "sameWidth"],
  ["height", "sameHeight"],
  ["angle", "sameAngle"],
];

/** 对齐弹层：对齐 / 等距分布各一组（相对选区），再一组相对页面的对齐；末尾是还没做的「更多对齐方式…」。 */
function AlignPopup({
  caps,
  onAlign,
  onDistribute,
}: {
  caps: ArrangeCaps;
  onAlign: (alignment: Alignment, target: ArrangeTarget) => void;
  onDistribute: (axis: DistributeAxis, basis: DistributeBasis, target: ArrangeTarget) => void;
}) {
  const { t } = useTranslation();
  const m = (id: string) => t(`ribbon.menu.${id}`);
  return (
    <>
      <PopupBody className="flex w-fit flex-col gap-2">
        <FieldSet title={m("alignSection")}>
          <IconGrid>
            {ALIGNMENTS.map(([alignment, id, glyph]) => (
              <GridButton
                key={id}
                label={m(id)}
                disabled={!caps.alignToSelection}
                onPick={() => onAlign(alignment, "selection")}
              >
                <Glyph name={glyph} />
              </GridButton>
            ))}
          </IconGrid>
        </FieldSet>
        <FieldSet title={m("distributeSection")}>
          <IconGrid>
            {DISTRIBUTE.map(([axis, basis, id, by]) => (
              <GridButton
                key={`${axis}-${basis}`}
                label={`${m(id)}（${m(by)}）`}
                disabled={!caps.distribute}
                onPick={() => onDistribute(axis, basis, "selection")}
              >
                <DistributeIcon axis={axis} basis={basis} />
              </GridButton>
            ))}
          </IconGrid>
        </FieldSet>
        <FieldSet title={m("alignToPage")}>
          <IconGrid>
            {ALIGNMENTS.map(([alignment, id, glyph]) => (
              <GridButton
                key={id}
                label={m(id)}
                disabled={!caps.align}
                onPick={() => onAlign(alignment, "page")}
              >
                <Glyph name={glyph} />
              </GridButton>
            ))}
          </IconGrid>
        </FieldSet>
        {/* 相对整页的等距分布：第一个贴着页面起点、最后一个贴着页面终点 */}
        <FieldSet title={m("distributeToPage")}>
          <IconGrid>
            {DISTRIBUTE.map(([axis, basis, id, by]) => (
              <GridButton
                key={`page-${axis}-${basis}`}
                label={`${m(id)}（${m(by)}）`}
                disabled={!caps.distribute}
                onPick={() => onDistribute(axis, basis, "page")}
              >
                <DistributeIcon axis={axis} basis={basis} />
              </GridButton>
            ))}
          </IconGrid>
        </FieldSet>
      </PopupBody>
      <PopupSeparator />
      <ComingSoon label={m("moreAlign")} kind="item" />
    </>
  );
}

/** 大小弹层：大小（宽、高、锁定纵横比）/ 位置（X、Y）/ 旋转（角度）；多选时追加「调整为一样」。 */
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
  const close = useCloseRibbonMenu();
  const { keepRatio, setKeepRatio } = actions;
  return (
    <PopupBody className="flex flex-col gap-2">
      <FieldSet title={a("size")}>
        <NumberField
          label={t("common.width")}
          value={round2(focus?.width ?? 0)}
          min={ELEMENT_SIZE_MIN}
          max={ELEMENT_SIZE_MAX}
          disabled={!caps.size}
          onCommit={(width) => onSize(keepRatio ? { width, keep_ratio: true } : { width })}
        />
        <NumberField
          label={t("common.height")}
          value={round2(focus?.height ?? 0)}
          min={ELEMENT_SIZE_MIN}
          max={ELEMENT_SIZE_MAX}
          disabled={!caps.size}
          onCommit={(height) => onSize(keepRatio ? { height, keep_ratio: true } : { height })}
        />
        <button
          type="button"
          role="menuitem"
          title={a("lockRatio")}
          aria-label={a("lockRatio")}
          aria-pressed={keepRatio}
          disabled={!caps.size}
          onClick={() => setKeepRatio(!keepRatio)}
          className={cn(
            "flex w-fit items-center gap-1.5 rounded-sm px-1.5 py-0.5 text-xs hover:bg-secondary",
            keepRatio ? "bg-accent text-primary" : "text-foreground",
          )}
        >
          <Glyph name="linkRatio" />
          {a("lockRatio")}
        </button>
      </FieldSet>
      <FieldSet title={a("position")}>
        <NumberField
          label={a("x")}
          value={round2(origin?.min_x ?? 0)}
          step={1}
          disabled={!caps.size}
          onCommit={(x) => onPosition({ x })}
        />
        <NumberField
          label={a("y")}
          value={round2(origin?.min_y ?? 0)}
          step={1}
          disabled={!caps.size}
          onCommit={(y) => onPosition({ y })}
        />
      </FieldSet>
      <FieldSet title={a("rotation")}>
        <NumberField
          label={a("angle")}
          value={round2(focus?.rotation ?? 0)}
          min={-360}
          max={360}
          step={ROTATION_STEP}
          suffix="°"
          disabled={!caps.rotation}
          focusMark={markAngle}
          onCommit={onRotation}
        />
      </FieldSet>
      {sel.count > 1 && (
        <>
          <PopupSeparator />
          <div role="group" aria-label={t("ribbon.menu.sameSize")} className="flex flex-wrap gap-1">
            {SAME.map(([what, id]) => (
              <button
                key={what}
                type="button"
                role="menuitem"
                title={t(`ribbon.menu.${id}`)}
                disabled={!caps.makeSame}
                onClick={() => {
                  close();
                  onMakeSame(what);
                }}
                className={cn(
                  "rounded-sm border px-2 py-0.5 text-xs text-foreground hover:border-primary hover:bg-accent hover:text-primary",
                  !caps.makeSame && "border-border text-disabled hover:bg-transparent hover:text-disabled",
                )}
              >
                {t(`ribbon.menu.${id}`)}
              </button>
            ))}
          </div>
        </>
      )}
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
              onPick: () => arrange({ kind: "reorder", order: "to_front" }),
            },
            {
              label: m("toBack"),
              iconNode: <Glyph name="toBack" />,
              shortcut: key("sendToBack"),
              onPick: () => arrange({ kind: "reorder", order: "to_back" }),
            },
            {
              label: m("forward"),
              iconNode: <Glyph name="forward" />,
              shortcut: key("bringForward"),
              onPick: () => arrange({ kind: "reorder", order: "forward" }),
            },
            {
              label: m("backward"),
              iconNode: <Glyph name="backward" />,
              shortcut: key("sendBackward"),
              onPick: () => arrange({ kind: "reorder", order: "backward" }),
            },
            menuSeparator(),
            {label:t("autoLayout.title"),iconNode:<Glyph name="toFront" />,onPick:actions.openLayout,disabled:sel.items.length<2},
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
          pinTitle={b("align")}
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
          pinTitle={b("size")}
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
