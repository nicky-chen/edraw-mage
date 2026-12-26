import type { KeyboardEvent } from "react";

/** 面板的页签共用同一套焦点与激活规则，方向键不会同时微调选区。 */
export function navigatePanelTabs(event: KeyboardEvent<HTMLButtonElement>) {
  if (event.metaKey || event.ctrlKey || event.altKey || event.nativeEvent.isComposing) return;
  const tabs = event.currentTarget.parentElement?.querySelectorAll<HTMLButtonElement>('[role="tab"]');
  if (!tabs?.length) return;
  const index = Array.from(tabs).indexOf(event.currentTarget);
  const n = tabs.length;
  const next = event.key === "Home" ? 0 : event.key === "End" ? n - 1
    : event.key === "ArrowLeft" ? (index + n - 1) % n
    : event.key === "ArrowRight" ? (index + 1) % n : null;
  if (next === null) return;
  event.preventDefault();
  event.stopPropagation();
  tabs[next].focus();
  if (next !== index) tabs[next].click();
}
