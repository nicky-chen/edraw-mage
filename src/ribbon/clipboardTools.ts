import type { EditorActions } from "@/lib/editorActions";
import { pasteCaps } from "@/lib/selectionCaps";
import { canReadSystemClipboard } from "@/lib/systemClipboard";

export function pasteAvailable({ scene }: EditorActions) {
  return pasteCaps(scene, canReadSystemClipboard()).paste;
}

export function brushState({ formatBrush, formatBrushLocked, scene }: EditorActions) {
  const active = formatBrush !== null || formatBrushLocked;
  return { active, available: active || !!scene?.selection?.ids.length };
}

export function toggleBrush(actions: EditorActions) {
  const { active, available } = brushState(actions);
  if (!available) return;
  if (active) actions.cancelFormatBrush();
  else actions.armFormatBrush();
}
