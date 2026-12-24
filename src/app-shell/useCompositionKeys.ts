import { useLayoutEffect } from "react";

/** 候选按键交给浏览器默认处理。早于菜单的 document 捕获和画布的 window 快捷键。 */
export function useCompositionKeys() {
  useLayoutEffect(() => {
    let owner: EventTarget | null = null;
    const begin = (event: CompositionEvent) => {
      owner = event.target;
    };
    const end = (event: Event) => {
      if (event.target === owner || event.target === window) owner = null;
    };
    const keyDown = (event: KeyboardEvent) => {
      // 部分内核首尾键只报 229，中间个别事件没有 isComposing。
      // 不取消默认行为，也不拦 input、compositionend 或修饰键的释放。
      if (event.isComposing || event.keyCode === 229 || (owner && event.target === owner)) {
        event.stopImmediatePropagation();
      }
    };
    window.addEventListener("compositionstart", begin, true);
    window.addEventListener("compositionend", end, true);
    window.addEventListener("blur", end, true);
    window.addEventListener("keydown", keyDown, true);
    return () => {
      window.removeEventListener("compositionstart", begin, true);
      window.removeEventListener("compositionend", end, true);
      window.removeEventListener("blur", end, true);
      window.removeEventListener("keydown", keyDown, true);
    };
  }, []);
}
