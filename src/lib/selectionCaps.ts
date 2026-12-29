import { sceneItem } from "./sceneItems";
import type { LayerSummary } from "./types/bindings/LayerSummary";
import type {Reorder} from "@/lib/types/bindings/Reorder";
import type { ProtectionAspect } from "@/lib/types/bindings/ProtectionAspect";
import type { SameWhat } from "@/lib/types/bindings/SameWhat";
import type { RenderItem } from "@/lib/types/bindings/RenderItem";
import type { SceneDto } from "@/lib/types/bindings/SceneDto";

export function hasSelectableKind(scene: SceneDto | null, kind?: RenderItem["kind"]) {
  return !!scene?.items.some(
    (item) => (!kind || item.kind === kind) && !item.locked && !item.protection?.select,
  );
}

/**
 * 选择集的「可用条件」：从场景数据算出选择集里有什么（几类元素、几个排列单元、有没有成组、
 * 有没有锁定），功能区右半与右侧面板都靠它决定按钮置不置灰。只做计数与分类，不做几何。
 *
 * 常规样式回显沿用绘制顺序。排列工具单独使用引擎指定的主选对象。
 */

export interface SelectionCaps {
  /** 选中的元素（场景给的选择集顺序：按绘制顺序）。 */
  items: RenderItem[];
  /** 回显对象：选择集末尾的元素；没选中为 null。 */
  focus: RenderItem | null;
  /** 选中元素的个数（组里的成员各算一个）。 */
  count: number;
  shapeCount: number;
  connectorCount: number;
  textCount: number;
  imageCount: number;
  /** 能动的（没锁定的）元素个数。 */
  movableCount: number;
  /** 排列单元数：没成组的元素各算一个，一整个组算一个。 */
  unitCount: number;
  arrangeCount?: number;
  containerLocks?: NonNullable<SceneDto["selection"]>["container_locks"];
  arrangeReference?: RenderItem;
  canReplaceShape?: boolean;
  /** 整体旋转由引擎判断组保护和连线绑定，绝对角度仍按图形判断。 */
  rotatable?: boolean;
  /** 选中的里有成组的元素（选择集总是扩成整组）。 */
  hasGroup: boolean;
  groupActions?: NonNullable<SceneDto["selection"]>["group_actions"];
  /** 全部锁定。 */
  allLocked: boolean;
  /** 只读查看模式：改文档的按钮全部置灰（选择、缩放平移、切页与放映照常）。 */
  readOnly: boolean;
}

// 同一帧的工具栏、右栏和快捷键共用摘要。渲染项或选中顺序变化就重新计算。
// 只保留各场景数组最近的一组 id，避免框选过程中累积旧范围。
const summaries = new WeakMap<RenderItem[], { ids: string[]; readOnly: boolean; caps: SelectionCaps }>();

export function selectionCaps(scene: SceneDto | null): SelectionCaps {
  const ids = scene?.selection?.ids;
  const readOnly = scene?.read_only === true;
  if (scene && ids) {
    const cached = summaries.get(scene.items);
    if (cached?.ids === ids && cached.readOnly === readOnly) return cached.caps;
  }
  const items: RenderItem[] = [];
  const groups = new Set<string>();
  let loose = 0, movableCount = 0, shapeCount = 0, connectorCount = 0, textCount = 0, imageCount = 0;
  if (scene && ids) {
    for (const id of ids) {
      const item = sceneItem(scene.items, id);
      if (!item) continue;
      items.push(item);
      if (item.group_id) groups.add(item.group_id);
      else loose++;
      if (!item.locked && !item.layer_locked) movableCount++;
      switch (item.kind) {
        case "shape": shapeCount++; break;
        case "connector": connectorCount++; break;
        case "text": textCount++; break;
        case "image": imageCount++; break;
      }
    }
  }
  const caps = {
    items,
    focus: items.at(-1) ?? null,
    count: items.length,
    shapeCount,
    connectorCount,
    textCount,
    imageCount,
    movableCount,
    unitCount: loose + groups.size,
    arrangeCount: scene?.selection?.arrange_count,
    containerLocks: scene?.selection?.container_locks,
    arrangeReference: scene?.selection?.arrange_reference
      ? sceneItem(scene.items, scene.selection.arrange_reference)
      : undefined,
    canReplaceShape: scene?.selection?.can_replace_shape,
    rotatable: scene?.selection?.rotatable,
    hasGroup: groups.size > 0,
    groupActions: scene?.selection?.group_actions,
    allLocked: items.length > 0 && movableCount === 0,
    readOnly: scene?.read_only === true,
  };
  if (scene && ids) summaries.set(scene.items, { ids, readOnly, caps });
  return caps;
}

/** 未执行复制或剪切时，不能将上次的应用内剪贴板写回系统。只读查看时只能复制、不能剪切。 */
export function clipboardCaps(scene: SceneDto | null) {
  const selection = scene?.selection;
  const copy = !!selection?.ids.length && !(selection.all_locked ?? selectionCaps(scene).allLocked);
  return { copy, cut: copy && (selection?.can_remove ?? true) && scene?.read_only !== true };
}

/** 普通粘贴与选择性粘贴还可读取系统内容。定点粘贴使用应用内图形。只读查看时都不给。 */
export function pasteCaps(scene: SceneDto | null, systemReadable: boolean) {
  if (scene?.read_only === true) return { here: false, paste: false };
  const here = !!scene?.doc?.can_paste;
  return { here, paste: !!scene && (here || systemReadable) };
}

export function canSmartShape(scene: SceneDto | null) {
  return !!scene && scene.read_only !== true && (!scene.selection || !!scene.selection.smart);
}

/** 闭合轮廓、同层与保护状态由引擎一起判定。只读查看时不能改。 */
export function canBoolean(scene: SceneDto | null) {
  return scene?.selection?.can_boolean === true && scene.read_only !== true;
}

/** 符号库只接受单个图形的轮廓。 */
export function canSaveSymbol(scene: SceneDto | null) {
  const ids = scene?.selection?.ids;
  return !!scene && ids?.length === 1 && sceneItem(scene.items, ids[0])?.kind === "shape";
}

/** 样式类按钮的可用条件（审计报告 2.1 的矩阵）。 */
export interface StyleCaps {
  /** 填充：选择集里有图形或文本框才可用（连接线没有填充面）。 */
  fill: boolean;
  /** 线条：有选中就可用（图形描边、连接线、文本框边框）。 */
  line: boolean;
  /** 快速样式：有选中就可用。 */
  quickStyle: boolean;
  /** 阴影：图形与图片有阴影。 */
  shadow: boolean;
}

/** 文字内容与文字样式分别受保护。只读查看（`readOnly`）时文字一律不可改。折叠组的占位框
 *  （`placeholder`）不是真的元素文字——它的 id 是占位代表的元素，改了会写进那个成员——不可编辑。 */
export function canEditText(item: RenderItem, readOnly = false) {
  return (
    !readOnly &&
    !item.placeholder &&
    item.kind !== "image" &&
    !item.locked &&
    !item.layer_locked &&
    !item.protection?.text
  );
}

/** 和引擎的 style_blocked、fill_blocked 及文字保护共用同一组条件。只读查看（`readOnly`）时样式一律不可改。 */
export function allowsStyle(
  item: RenderItem,
  count: number,
  field: "style" | "fill" | "text" = "style",
  readOnly = false,
) {
  const protection = item.protection;
  if (readOnly || item.locked || item.layer_locked || protection?.style || (count > 1 && protection?.group_style))
    return false;
  if (field === "text") return canEditText(item);
  if (field === "fill") return (item.kind === "shape" || item.kind === "text") && !(count > 1 && protection?.group_fill);
  return true;
}

/** 字体、段落与命令搜索共同的选择条件，全部只读时不能改写新文字预设。 */
export function fontCaps(scene: SceneDto | null) {
  const caps = selectionCaps(scene);
  if (caps.readOnly) return { hasSelection: false, canFormat: false, pathLabel: false };
  const hasSelection = caps.items.some(item => allowsStyle(item, caps.count, "text"));
  return {
    hasSelection,
    canFormat: hasSelection || (!!scene && !scene.selection?.ids.length),
    pathLabel: hasSelection && caps.connectorCount === caps.count,
  };
}

/** 只有空选或纯图片选区进入绘制工具。方向混合时先统一为竖排。只读查看时绘制与改写都不可用，
 *  方向照样回显原值。 */
export function verticalTextCaps(caps: SelectionCaps) {
  const draw = !caps.readOnly && caps.count === caps.imageCount;
  const writable = caps.items.filter(item => allowsStyle(item, caps.count, "text", caps.readOnly));
  const targets = writable.length ? writable : caps.items.filter(item => item.kind !== "image");
  return {
    draw,
    enabled: draw || writable.length > 0,
    vertical: targets.length > 0 && targets.every(item =>
      (item.text_style ?? item.text[0]?.style)?.writing_mode === "vertical_rl"
    ),
  };
}

export function styleCaps(caps: SelectionCaps): StyleCaps {
  if (caps.readOnly) return { fill: false, line: false, quickStyle: false, shadow: false };
  const any = caps.items.some((item) => allowsStyle(item, caps.count));
  return {
    fill: caps.items.some((item) => allowsStyle(item, caps.count, "fill")),
    line: any,
    quickStyle: any,
    shadow: caps.items.some((item) => allowsStyle(item, caps.count) && (item.kind === "shape" || item.kind === "image")),
  };
}

/** 快速样式画廊按选择集的类型换一套。 */
export type QuickStyleKind = "shape" | "connector" | "text";

/** 选择集的类型：只选了连接线是连接线类，只选了文本框是文本类，其余（有图形、或混选）都是图形类。 */
export function quickStyleKind(caps: SelectionCaps): QuickStyleKind {
  if (caps.count === 0 || caps.imageCount > 0) return "shape";
  if (caps.shapeCount === 0 && caps.textCount === 0) return "connector";
  if (caps.shapeCount === 0 && caps.connectorCount === 0) return "text";
  return "shape";
}

/** 排列类按钮的可用条件。 */
export interface ArrangeCaps {
  /** 位置（层级调整）：选区里有能动的元素。 */
  position: boolean;
  /** 「组合」：不足两个单元时置灰；选中的已成组时主区是「取消组合」，照样可点。 */
  group: boolean;
  /** 选中的已成组：主区显示「取消组合」。 */
  grouped: boolean;
  /** 翻转：选择集里有图形或图片（文字不镜像，文本框与连接线翻了也看不出来）。 */
  flip: boolean;
  /** 旋转 ±90°：有能动的元素。 */
  rotate: boolean;
  /** 对齐：有能动的元素（相对页面的项单选也能用）。 */
  align: boolean;
  /** 对齐到选区 / 在选区里等距分布：至少两个单元。 */
  alignToSelection: boolean;
  /** 等距分布：至少三个单元。 */
  distribute: boolean;
  /** 大小与位置的输入框：有能动的图形 / 文本框 / 图片（连接线没有宽高）。 */
  size: boolean;
  /** 旋转角度输入框：同上。 */
  rotation: boolean;
  /** 调整为一样：多选，且主选对象可以提供尺寸和角度。 */
  makeSame: boolean;
  /** 有不属于锁定层的选中对象时才能单独加锁或解锁。 */
  lock: boolean;
  /** 全部已锁定：主区显示「解除锁定」。 */
  locked: boolean;
  /** 普通换形只用于单个可改写图形。同类替换另有确认入口。 */
  replaceShape: boolean;
}

function editableBox(item: RenderItem) {
  return item.kind !== "connector" && !item.locked && !item.layer_locked;
}

/** 各字段优先回显主图形。单项受保护时，改用该字段实际能修改的图形。 */
export function sizeFocus(
  caps: SelectionCaps,
  field?: "width" | "height" | "rotation",
  ratio = false,
) {
  const writable = (item: RenderItem) => {
    if (!editableBox(item)) return false;
    if (!field) return true;
    return field === "rotation" ? !item.protection?.rotation : allowsDimension(item, field, ratio);
  };
  if (caps.arrangeReference && writable(caps.arrangeReference)) return caps.arrangeReference;
  // 全部受保护时仍显示只读值。
  let fallback = caps.arrangeReference && editableBox(caps.arrangeReference) ? caps.arrangeReference : null;
  for (let i = caps.items.length - 1; i >= 0; i--) {
    const item = caps.items[i];
    if (writable(item)) return item;
    if (!fallback && editableBox(item)) fallback = item;
  }
  return fallback;
}

function allowsDimension(item: RenderItem, field: "width" | "height", ratio: boolean) {
  const p = item.protection;
  return !p?.[field] && !((ratio || p?.aspect) && (p?.width || p?.height));
}

/** 移动和相对旋转按组判断，任一成员锁住该轴就不能只移动其余部分。 */
export function movableUnits(caps: SelectionCaps, field: "x" | "y" | "rotation", boxesOnly = false) {
  const groups = new Map<string, boolean>();
  const boxGroups = new Set<string>();
  const blocked = field === "rotation" || !caps.containerLocks ? undefined : new Set(
    caps.containerLocks.filter(entry => entry[field === "x" ? 1 : 2]).map(([id]) => id),
  );
  let count = 0;
  for (const item of caps.items) {
    if (item.locked || item.layer_locked) continue;
    const group = item.group_id;
    const allowed = !item.protection?.[field] && !blocked?.has(item.id);
    const included = !boxesOnly || item.kind !== "connector";
    if (group) {
      groups.set(group, groups.get(group) !== false && allowed);
      if (included) boxGroups.add(group);
    } else if (included && allowed) count++;
  }
  for (const group of boxGroups) if (groups.get(group)) count++;
  return Math.min(count, caps.arrangeCount ?? caps.unitCount);
}

export function ratioProtected(caps: SelectionCaps) {
  const boxes = caps.items.filter(editableBox);
  return boxes.length > 0 && boxes.every(item => item.protection?.aspect);
}

export function canMeasure(caps: SelectionCaps, field: "width" | "height" | "x" | "y", ratio: boolean) {
  if (field === "x" || field === "y")
    return movableUnits(caps, field, true) > 0;
  return caps.items.some(item => editableBox(item) && allowsDimension(item, field, ratio));
}

export function canMatch(caps: SelectionCaps, what: SameWhat) {
  const ref = caps.arrangeReference ?? caps.focus;
  if (!ref || ref.kind === "connector") return false;
  return caps.items.some(item => {
    if (item === ref || !editableBox(item)) return false;
    if (ref.table_cell && item.group_id === ref.group_id) return false;
    if (what === "angle") return !item.protection?.rotation;
    if (what === "size") return allowsDimension(item, "width", false) || allowsDimension(item, "height", false);
    return allowsDimension(item, what, false);
  });
}

export function arrangeCaps(caps: SelectionCaps): ArrangeCaps {
  const any = caps.count > 0;
  const movable = caps.movableCount > 0;
  if (caps.readOnly) {
    return {
      position: false,
      group: false,
      grouped: caps.groupActions?.[1] ?? caps.hasGroup,
      flip: false,
      rotate: false,
      align: false,
      alignToSelection: false,
      distribute: false,
      size: false,
      rotation: false,
      makeSame: false,
      lock: false,
      locked: any && caps.allLocked,
      replaceShape: false,
    };
  }
  return {
    position: movable,
    group: caps.groupActions?.[0] ?? caps.unitCount >= 2,
    grouped: caps.groupActions?.[1] ?? caps.hasGroup,
    flip: caps.items.some((item) => (item.kind === "shape" || item.kind === "image") && !item.locked && !item.layer_locked),
    rotate: caps.rotatable ?? movableUnits(caps, "rotation") > 0,
    align: movable,
    alignToSelection: movable && (caps.arrangeCount ?? caps.unitCount) >= 2,
    distribute: movable && (caps.arrangeCount ?? caps.unitCount) >= 3,
    size: caps.items.some(editableBox),
    rotation: caps.items.some(item => editableBox(item) && !item.protection?.rotation),
    makeSame: canMatch(caps, "size") || canMatch(caps, "angle"),
    lock: caps.items.some((item) => !item.layer_locked),
    locked: any && caps.allLocked,
    replaceShape: caps.count === 1 && !caps.hasGroup && caps.canReplaceShape !== false &&
      caps.focus?.kind === "shape" && allowsStyle(caps.focus, 1),
  };
}

/** 复选框的三态：关 / 开 / 半选（选区里一部分开、一部分关）。 */
export type CheckState = boolean | "mixed";

export const protectionSections = [
  ["sizeSection", ["width", "height", "aspect", "x", "y", "rotation"]],
  ["connectorSection", ["start", "end"]],
  ["editSection", ["text", "ungroup"]],
  ["pickSection", ["select", "delete", "edge_pick", "connect"]],
  ["styleSection", ["style", "group_style", "group_fill", "theme"]],
] as const satisfies readonly (readonly [string, readonly ProtectionAspect[]])[];

// 搜索结果逐项取状态，同一选区只过滤一次锁定图层。
const editableTargets = new WeakMap<SelectionCaps, RenderItem[]>();
/** 保护清单与搜索命令的作用对象。只读查看时没有可保护的目标（清单与命令一律不可用）。 */
export function protectionTargets(scene: SceneDto | null) {
  const caps = selectionCaps(scene);
  if (caps.readOnly) return [];
  const cached = editableTargets.get(caps);
  if (cached) return cached;
  const targets = caps.items.filter(item => !item.layer_locked);
  editableTargets.set(caps, targets);
  return targets;
}

/** 同一组可见项供锁定下拉和搜索使用；只读查看时 `protectionTargets` 给的是空表，每一项都不可用。 */
export function canProtect(items: RenderItem[], aspect: ProtectionAspect) {
  if (aspect === "start" || aspect === "end") return items.some(item => item.kind === "connector");
  if (aspect === "text") return items.some(item => item.raw_text != null);
  return !!items.length;
}

export function protectionCheck(items: RenderItem[], aspect: ProtectionAspect): CheckState {
  const first = !!items[0]?.protection?.[aspect];
  return items.some(item => !!item.protection?.[aspect] !== first) ? "mixed" : first;
}

export function protectionState(items: RenderItem[]): Record<ProtectionAspect, CheckState> {
  const of = (aspect: ProtectionAspect) => protectionCheck(items, aspect);
  return {
    width: of("width"),
    height: of("height"),
    aspect: of("aspect"),
    x: of("x"),
    y: of("y"),
    rotation: of("rotation"),
    start: of("start"),
    end: of("end"),
    ungroup: of("ungroup"),
    text: of("text"),
    select: of("select"),
    delete: of("delete"),
    connect: of("connect"),
    style: of("style"),
    group_style: of("group_style"),
    group_fill: of("group_fill"),
    theme: of("theme"),
    edge_pick: of("edge_pick"),
  };
}

/** 选区里有没有任何一个元素开着任何一项保护（「取消所有保护」据此决定可不可点）。 */
export function someProtection(items: RenderItem[]): boolean {
  return items.some((item) => item.protection != null && Object.values(item.protection).some(Boolean));
}

/** 可选的目标由引擎按整组计算。旧场景只检查选择集和目标层。只读查看时不能把元素挪到别的层。 */
export function canMoveToLayer(scene: SceneDto | null, layer: LayerSummary) {
  const selection = scene?.selection;
  if (scene?.read_only === true) return false;
  return !!selection?.ids.length && !selection.all_locked && layer.visible && !layer.locked &&
    (selection.layer_targets?.includes(layer.id) ?? true);
}

/** 使用引擎按组、按层计算的方向。旧场景没有方向字段时沿用原来的可用条件。只读查看时层级不动。 */
export function canReorder(scene:SceneDto|null,order:Reorder){
 const selection=scene?.selection;
 if(scene?.read_only === true || !selection || selection.all_locked) return false;
 return (order==="to_front"||order==="forward"?selection.can_raise:selection.can_lower)??true;
}

/** 符号编辑区操作的是选中的图形。开始页工具可先激活再点画布。只读查看时连接点与文字框工具都不可用。 */
export function symbolEditCaps(scene: SceneDto | null) {
  const { count, focus, readOnly } = selectionCaps(scene);
  if (readOnly) return { ports: false, text: false };
  const ports = count === 1 && focus?.kind === "shape" && !focus.locked;
  return { ports, text: ports && !focus.protection?.text && !focus.protection?.select };
}

/** 批量换图只列出选区中允许改图像内容的对象。只读查看时一张都不列。 */
export function editableImages(caps: SelectionCaps) {
  if (caps.readOnly) return [];
  return caps.imageCount < 2 ? [] : caps.items.filter(
    item => item.kind === "image" && item.href && !item.locked &&
      !item.protection?.style && !item.protection?.select,
  );
}
