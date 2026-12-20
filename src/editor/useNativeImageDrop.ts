import { useEffect } from "react";
import { isTauri } from "@tauri-apps/api/core";
import { getCurrentWebviewWindow } from "@tauri-apps/api/webviewWindow";

/**
 * 桌面端：把图片文件从系统里拖进窗口。Tauri 在原生层接走文件拖放，页面收不到 HTML5 的拖放事件，
 * 只给得出文件路径与松开处（物理像素）——`onDrop(paths, client)` 把它们交给调用方，`client` 已换算成
 * CSS 像素。浏览器里没有这一套（HTML5 拖放自己就能用），什么都不做。
 */
export function useNativeImageDrop(
  onDrop: (paths: string[], client: { x: number; y: number }) => void,
): void {
  useEffect(() => {
    if (!isTauri()) return;
    let disposed = false;
    let unlisten: (() => void) | undefined;
    const listen = async () => {
      try {
        const stop = await getCurrentWebviewWindow().onDragDropEvent(({ payload }) => {
          if (payload.type !== "drop") return;
          const ratio = window.devicePixelRatio || 1;
          onDrop(payload.paths, {
            x: payload.position.x / ratio,
            y: payload.position.y / ratio,
          });
        });
        if (disposed) stop();
        else unlisten = stop;
      } catch {
        // 听不上（宿主不支持）：桌面端的拖放不响应，「图片」按钮等其余入口照常
      }
    };
    void listen();
    return () => {
      disposed = true;
      unlisten?.();
    };
  }, [onDrop]);
}
