import type { EditorActions } from "@/lib/editorActions";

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
