import { useCallback } from "react";

import { insertImage } from "@/lib/ipc";
import type { Bounds } from "@/lib/types/bindings/Bounds";

import type { EditorSession } from "./useEditorSession";

/** 插入二维码要用的编辑器状态（与图片插入同一条路：可视区正中、落库、可撤销）。 */
export interface QrCodeActionDeps {
  session: EditorSession;
  zoom: number;
  /** 在「页面 ∩ 可视区」的正中放一个给定尺寸的东西。 */
  placeAtVisibleCenter: (
    width: number,
    height: number,
  ) => {
    within: Bounds | null;
    x: number;
    y: number;
  };
}

/**
 * 插入二维码：`dataUrl` 是前端按模块矩阵画好的 SVG，`sidePt` 是用户选的边长（pt）。
 * 引擎按 96 DPI 从 SVG 的 width / height 换算显示尺寸，所以调用方要把边长换算成像素写进 SVG。
 */
export function useQrCodeInsert({ session, zoom, placeAtVisibleCenter }: QrCodeActionDeps) {
  return useCallback(
    async (dataUrl: string, sidePt: number) => {
      // `placeAtVisibleCenter` 给的是左上角：二维码的中心落在它与可视区的正中间
      const spot = placeAtVisibleCenter(sidePt, sidePt);
      await insertImage({
        data_url: dataUrl,
        x: spot.x + sidePt / 2,
        y: spot.y + sidePt / 2,
        zoom,
        name: "qrcode.svg",
        ...(spot.within ? { within: spot.within } : {}),
      });
      await session.loadScene(zoom);
    },
    [placeAtVisibleCenter, session, zoom],
  );
}
