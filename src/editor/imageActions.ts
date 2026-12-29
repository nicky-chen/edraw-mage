import { styleChange } from "@/lib/editorActions";
import type { Fill } from "@/lib/types/bindings/Fill";
import { dropFrameUrl } from "@/lib/dropFrame";
import { loadImageAsset } from "@/lib/imageSources";
import { useCallback, useRef,useLayoutEffect } from "react";

import {
  chooseImage,
  ImageTooLargeError,
  readImagePick,
  type ImagePick,
} from "@/lib/imageAssets";
import { sceneHit, assetUpload, insertImage as insertImageRequest, replaceImage as replaceImageRequest } from "@/lib/ipc";
import type { Bounds } from "@/lib/types/bindings/Bounds";
import type { Point } from "@/lib/types/bindings/Point";

import { usePageTarget } from "./usePageTarget";
import type { EditorSession } from "./useEditorSession";

/** 插入 / 替换图片要用的编辑器状态。 */
export interface ImageActionDeps {
  session: EditorSession;
  zoom: number;
  /** 在「页面 ∩ 可视区」的正中放一个给定尺寸的东西。图片画多大由引擎按像素尺寸定，这里只要它给的可视区与正中。 */
  placeAtVisibleCenter: (width: number, height: number) => {
    within: Bounds | null;
    x: number;
    y: number;
  };
  /** 出错时的提示（读文件失败、引擎拒收）。 */
  onError: (message: string) => void;
  /** 「图片太大」的提示文案。 */
  tooLargeMessage: string;
}

/**
 * 「插入图片」与「替换图片」两个动作的实现：编辑器视图把它们交给功能区、画布与样式面板。
 * 选文件、读文件在 `lib/imageAssets`；这里管落点、可视区、刷新场景与出错提示。
 */
export function useImageActions({
  session,
  zoom,
  placeAtVisibleCenter,
  onError,
  tooLargeMessage,
}: ImageActionDeps) {
  /** 插入 / 替换的流程一次只跑一个：文件对话框开着时再点「图片」不重复弹。 */
  const busy = useRef(false);
  const latest=useRef(session.scene);
  useLayoutEffect(()=>{latest.current=session.scene},[session.scene]);
  const { target, isCurrent } = usePageTarget(session.scene);

  /** 跑一段插入 / 替换的流程，同一时刻只跑一个（见 `busy`）。返回的 Promise 在流程整个收尾
   *  （包括重取场景）之后才落定——混合拖放里要先等图片落定、再去开工程文件；
   *  另一个流程正跑着时这次调用被忽略，Promise 立即落定。 */
  const run = useCallback(
    (flow: () => Promise<unknown>): Promise<void> => {
      if (busy.current) return Promise.resolve();
      busy.current = true;
      return flow()
        .then(() => undefined)
        .catch((error: unknown) => {
          onError(
            error instanceof ImageTooLargeError
              ? tooLargeMessage
              : error instanceof Error
                ? error.message
                : String(error),
          );
        })
        .finally(() => {
          busy.current = false;
        });
    },
    [onError, tooLargeMessage],
  );

  /** 插入图片。返回的 Promise 在场景重取完才落定（见 `run`），拖放里图片和工程文件一起进来时靠它排先后。 */
  const insertImage = useCallback(
    (pick?: ImagePick | ImagePick[], at?: Point): Promise<void> =>
      run(async () => {
        // 可视区（比它大的图片引擎会等比缩到装得下，找空位也不出它）与它的正中
        const spot = placeAtVisibleCenter(0, 0);
        const center = at ?? { x: spot.x, y: spot.y };
        const picks = pick ? (Array.isArray(pick) ? pick : [pick]) : [];
        const chosen = picks.length > 0 ? picks : await pickAll();
        let inserted = false;
        try {
          for (const one of chosen) {
            const image = await readImagePick(one);
            if (!isCurrent()) return;
            // 只处理明确拖入的单张图片。查找命中点不改变当前选区。
            if (at && chosen.length === 1 && image.data_url !== dropFrameUrl &&
                session.scene?.items.some(item=>item.kind==="image")) {
              const id = await sceneHit({x:at.x,y:at.y,zoom,additive:false,nested:true});
              const item = session.scene.items.find(candidate=>candidate.id===id);
              if (item?.kind==="image" && item.href && !item.locked && !item.protection?.style &&
                  !item.protection?.select && (await loadImageAsset(item.href))?.data_url===dropFrameUrl) {
                const current=latest.current?.items.find(other=>other.id===id);
                if (!isCurrent() || current?.href!==item.href || current.locked || current.protection?.style || current.protection?.select) return;
                await replaceImageRequest({id:item.id,data_url:image.data_url,zoom,name:image.name});
                inserted = true;
                continue;
              }
              if (!isCurrent()) return;
            }
            await insertImageRequest({
              ...(target ? { target } : {}),
              data_url: image.data_url,
              x: center.x,
              y: center.y,
              zoom,
              name: image.name,
              ...(spot.within ? { within: spot.within } : {}),
            });
            inserted = true;
          }
        } finally {
          // 中途有失败：前面已经插进去的也要显示出来
          if (inserted && isCurrent()) await session.loadScene(zoom);
        }
      }),
    [placeAtVisibleCenter, run, session, zoom, target, isCurrent],
  );

  const replaceImage = useCallback(
    (id: string, pick?: ImagePick) => {
      void run(async () => {
        const picked = pick ?? await chooseImage();
        if (!picked) return;
        const image = await readImagePick(picked);
        if (!isCurrent()) return;
        await replaceImageRequest({ id, data_url: image.data_url, zoom, name: image.name });
        await session.loadScene(zoom);
      });
    },
    [run, session, zoom, isCurrent],
  );

  const chooseBackgroundImage = useCallback(() => {
    const fit = session.scene?.page.background_image?.fit ?? "stretch";
    void run(async () => {
      const pick = await chooseImage();
      if (!pick || !isCurrent()) return;
      const image = await readImagePick(pick);
      if (!isCurrent()) return;
      const uploaded = await assetUpload({ data_url: image.data_url, name: image.name });
      if (!isCurrent()) return;
      await session.page({
        kind: "set_background_image",
        image: { asset_id: uploaded.id, fit, width: uploaded.width_pt, height: uploaded.height_pt },
      }, zoom);
    });
  }, [session, zoom, run, isCurrent]);

  const chooseFillImage = useCallback((fill: Fill) => {
    const ids = session.scene?.selection?.ids;
    if (!ids?.length) return;
    const unchanged = () => {
      const selection = latest.current?.selection?.ids;
      return isCurrent() && ids.length === selection?.length && ids.every((id, i) => id === selection[i]);
    };
    run(async () => {
      const pick = await chooseImage();
      if (!pick || !unchanged()) return;
      const image = await readImagePick(pick);
      if (!unchanged()) return;
      const asset = await assetUpload({ data_url: image.data_url, name: image.name });
      if (!unchanged()) return;
      await session.setStyle(styleChange({fill: {
        kind: "image", color: null, gradient: null, opacity: fill.opacity,
        image: { asset_id: asset.id, fit: fill.image?.fit ?? "stretch", width: asset.width_pt, height: asset.height_pt },
      }}), zoom);
    });
  }, [session, zoom, run, isCurrent]);

  return { insertImage, replaceImage, chooseBackgroundImage, chooseFillImage };
}

/** 选文件（没给现成的图片时）：取消按「一张都没有」处理。 */
async function pickAll(): Promise<ImagePick[]> {
  const picked = await chooseImage();
  return picked ? [picked] : [];
}
