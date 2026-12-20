import { createContext, useContext, type ReactNode } from "react";

/**
 * 取值后的回调：功能区弹层里是「收起弹层」，面板里不设（改完接着改）。
 * 色板、选项组、样式网格、阴影预置取值后都会调它。放在独立文件里，
 * `StyleControls` 与 `TileStyleGrid` 都要从这里取，避免互相 import 成环。
 */

const AfterPick = createContext<(() => void) | null>(null);

/** 给里面所有取值控件挂上「取值后做的事」。 */
export function PickFeedback({
  onPick,
  children,
}: {
  onPick: () => void;
  children: ReactNode;
}) {
  return <AfterPick.Provider value={onPick}>{children}</AfterPick.Provider>;
}

/** 取值后要做的事（没有就什么都不做）。 */
export function useAfterPick() {
  const after = useContext(AfterPick);
  return () => after?.();
}
