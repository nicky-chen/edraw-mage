import type { BooleanOp } from "@/lib/types/bindings/BooleanOp";
import type { IconName } from "@/components/icons/Icon";

export const booleanActions = [
  ["boolUnion", "boolUnion", "union"],
  ["boolCombine", "boolCombine", "combine"],
  ["boolClipTop", "boolClip", "clip_top"],
  ["boolSplit", "boolSplit", "split"],
  ["boolIntersect", "boolIntersect", "intersect"],
  ["boolClipBottom", "boolSubtract", "clip_bottom"],
] as const satisfies ReadonlyArray<readonly [string, IconName, BooleanOp]>;
