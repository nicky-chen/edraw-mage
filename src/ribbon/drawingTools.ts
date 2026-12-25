import { allowsStyle, selectionCaps } from "@/lib/selectionCaps";
import { styleChange, type EditorActions } from "@/lib/editorActions";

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
  const resizeWithText = targets.length
    ? checkedState(targets.map((item) => item.auto_fit === "resize_shape"))
    : actions.textDefaults?.auto_fit !== "none";
  const applyText = (patch: NonNullable<typeof actions.textDefaults>) => {
    if (targets.length) actions.setTextProps(patch);
    else actions.setTextDefaults?.({ ...actions.textDefaults, ...patch });
  };

  return { hasText, wrap, resizeWithText, applyText };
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
