import { arrangeCaps, canReorder, movableUnits, selectionCaps, type ArrangeCaps } from "./selectionCaps";
import { matchesShortcut, type ShortcutEvent, type ShortcutId } from "./styleOptions";
import type { ViewSettings } from "./editorActions";
import type { ArrangeTarget } from "./types/bindings/ArrangeTarget";
import type { ArrangeAction } from "./types/bindings/ArrangeAction";
import type { SceneDto } from "./types/bindings/SceneDto";

/** 所有移动入口传同一份页边距。隐藏边距时固定纸张以纸边为界，自动扩展页保留向外拖动。 */
export function movementTarget(
  view: Pick<ViewSettings, "margins" | "gridNumbers">,
  autoExpand = false,
): ArrangeTarget | undefined {
  if (!view.margins) return autoExpand ? undefined : "page";
  const { left, right, top, bottom } = view.gridNumbers;
  return { page_margins_mm: { left, right, top, bottom } };
}

/** 一个组合与一个散图一样，只有页面可作为参照。 */
export function alignmentTarget(caps: ArrangeCaps) {
  return caps.alignToSelection ? "selection" : "page";
}

/** 仅用于没有显式选择参照物的搜索和键盘命令。 */
export function resolveArrangeCommand(scene: SceneDto | null, action: ArrangeAction): ArrangeAction {
  if (action.kind !== "align") return action;
  return { ...action, target: alignmentTarget(arrangeCaps(selectionCaps(scene))) };
}

export const ALIGNMENTS = [
  ["left", "alignLeft"],
  ["center", "alignCenterH"],
  ["right", "alignRight"],
  ["top", "alignTop"],
  ["middle", "alignMiddle"],
  ["bottom", "alignBottom"],
] as const;

export function alignmentAxis(alignment: (typeof ALIGNMENTS)[number][0]) {
  return alignment === "left" || alignment === "center" || alignment === "right" ? "x" : "y";
}

export const REORDERS = [
  ["to_front", "toFront", "bringToFront"],
  ["to_back", "toBack", "sendToBack"],
  ["forward", "forward", "bringForward"],
  ["backward", "backward", "sendBackward"],
] as const;

interface Command {
  label: string;
  shortcut?: ShortcutId;
  action: ArrangeAction;
}

export const ARRANGE_COMMANDS: readonly Command[] = [
  ...REORDERS.map(([order, label, shortcut]) => ({
    label,
    shortcut,
    action: { kind: "reorder", order } as const,
  })),
  ...ALIGNMENTS.map(([alignment, label]) => ({
    label,
    shortcut: label,
    action: { kind: "align", alignment, target: "selection" } as const,
  })),
  {
    label: "distributeH",
    shortcut: "distributeH",
    action: { kind: "distribute", axis: "horizontal", target: "selection" },
  },
  { label: "distributeV", action: { kind: "distribute", axis: "vertical", target: "selection" } },
  {
    label: "flipHorizontal",
    shortcut: "flipHorizontal",
    action: { kind: "flip", horizontal: true },
  },
  { label: "flipVertical", shortcut: "flipVertical", action: { kind: "flip", horizontal: false } },
  {
    label: "rotateClockwise",
    shortcut: "rotateClockwise",
    action: { kind: "rotate", degrees: 90 },
  },
  {
    label: "rotateCounterClockwise",
    shortcut: "rotateCounterClockwise",
    action: { kind: "rotate", degrees: -90 },
  },
  { label: "lock", shortcut: "toggleLock", action: { kind: "lock" } },
  { label: "unlock", shortcut: "toggleLock", action: { kind: "unlock" } },
];

// 键位命中与可执行分开判断。禁用时仍须拦截浏览器和其他编辑快捷键。
export function arrangeShortcut(event: ShortcutEvent, allLocked: boolean) {
  return ARRANGE_COMMANDS.find(
    ({ shortcut, action }) =>
      shortcut &&
      matchesShortcut(event, shortcut) &&
      (shortcut !== "toggleLock" || action.kind === (allLocked ? "unlock" : "lock")),
  )?.action;
}

export function canArrange(scene: SceneDto | null, action: ArrangeAction) {
  const selection = selectionCaps(scene);
  const caps = arrangeCaps(selection);
  switch (action.kind) {
    case "group":
      return caps.group;
    case "ungroup":
      return caps.grouped;
    case "lock":
      return caps.lock && !caps.locked;
    case "unlock":
      return selection.items.some(item => !item.layer_locked && item.locked);
    case "reorder":
      return caps.position && canReorder(scene, action.order);
    case "flip":
      return caps.flip;
    case "rotate":
      return caps.rotate && movableUnits(selection, "rotation") > 0;
    case "align":
      return (action.target === "selection" ? caps.alignToSelection : caps.align)
        && movableUnits(selection, alignmentAxis(action.alignment)) > 0;
    case "distribute":
      return caps.distribute && movableUnits(selection, action.axis === "horizontal" ? "x" : "y") >= 3;
    case "replace_shape":
      return caps.replaceShape;
    default:
      return false;
  }
}
