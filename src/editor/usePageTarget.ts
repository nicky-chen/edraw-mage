import { useCallback, useLayoutEffect, useMemo, useRef } from "react";
import type { SceneDto } from "@/lib/types/bindings/SceneDto";
import type { ClipboardRequest } from "@/lib/types/bindings/ClipboardRequest";

/** 每次进入页面都有独立的目标。切走再切回来，前一次打开的系统对话框仍然失效。 */
export function usePageTarget(scene: SceneDto | null) {
  const docId = scene?.doc.id;
  const pageId = scene?.page.id;
  const target = useMemo<ClipboardRequest["target"]>(
    () => docId && pageId ? [docId, pageId] : undefined,
    [docId, pageId],
  );
  const active = useRef<typeof target | null>(null);
  useLayoutEffect(() => {
    active.current = target;
    return () => { active.current = null; };
  }, [target]);
  const isCurrent = useCallback(() => active.current === target, [target]);
  return { target, isCurrent };
}
