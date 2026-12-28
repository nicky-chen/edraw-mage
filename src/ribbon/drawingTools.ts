import { allowsStyle, selectionCaps } from "@/lib/selectionCaps";
import { styleChange, type EditorActions } from "@/lib/editorActions";
import type { AutoFit } from "@/lib/types/bindings/AutoFit";

export const selectionKinds = [
  ["connector", "menu.selectAllConnectors"],
  ["shape", "menu.selectAllShapes"],
  ["text", "menu.selectAllTexts"],
] as const;
export const drawingTools = ["rectangle", "ellipse", "line", "bezier"] as const;
export const connectorTools = ["orthogonal", "curved", "straight"] as const;

export function chooseConnector(
  actions: EditorActions,
  kind: (typeof connectorTools)[number] | "freehand",
) {
  actions.setFreehandConnector(kind === "freehand");
  if (kind === "freehand") actions.setTool("connector");
  else actions.setConnectorKind(kind);
}

/** 部分开启时保留半选，下一次操作统一开启。 */
function checkedState(values: boolean[]): boolean | "mixed" {
  return values.every(Boolean) ? true : values.some(Boolean) ? "mixed" : false;
}

export function textToolOptions(actions: EditorActions) {
  const { items: selected } = selectionCaps(actions.scene);
  const textItems = selected.filter(
    (item) =>
      item.kind === "shape" ||
      item.kind === "text" ||
      (item.kind === "connector" && item.text.length > 0),
  );
  const writable = textItems.filter((item) => allowsStyle(item, selected.length, "text"));
  const targets = writable.length ? writable : textItems;
  const hasText = !!writable.length || !selected.length;
  const wrap = targets.length
    ? checkedState(targets.map((item) => item.text_wrap !== false))
    : actions.textDefaults?.wrap !== false;
  // 「大小随不随文字走」三档互斥：不调整 / 高度随文字 / 缩小文字适应。
  // 全部一致才回显该档（混合态三档都不亮，与 wrap 的半选不同——设置只能一次给一档）。
  const fit = (
    targets.length
      ? targets.map((item) => item.auto_fit ?? "none")
      : [actions.textDefaults?.auto_fit ?? "resize_shape"]
  ) as AutoFit[];
  const first = fit[0] ?? "none";
  const autoFit: AutoFit | "mixed" = fit.every((kind) => kind === first) ? first : "mixed";
  const applyText = (patch: NonNullable<typeof actions.textDefaults>) => {
    if (targets.length) actions.setTextProps(patch);
    else actions.setTextDefaults?.({ ...actions.textDefaults, ...patch });
  };

  return { hasText, wrap, autoFit, applyText };
}

export function obstacleOption(actions: EditorActions) {
  const { items: selected, connectorCount } = selectionCaps(actions.scene);
  // 自动避障：选中的全是连接线时反映那几条的现状，改的是它们（顺带记作新线的默认值）；
  // 否则是新线默认值的开关
  const connectorsOnly = connectorCount > 0 && selected.length === connectorCount;
  const lines = connectorsOnly ? selected.filter((item) => allowsStyle(item, selected.length)) : [];
  const avoidChecked = connectorsOnly
    ? checkedState((lines.length ? lines : selected).map((item) => item.avoid ?? true))
    : actions.avoidObstacles;
  const disabled = connectorsOnly && !lines.length;
  const toggle = () => {
    if (disabled) return;
    const avoid = avoidChecked !== true;
    actions.setAvoidObstacles(avoid);
    if (connectorsOnly) actions.setStyle({ ...styleChange({}), avoid });
  };

  return { disabled, checked: avoidChecked, toggle };
}
