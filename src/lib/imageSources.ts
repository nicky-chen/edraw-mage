import { useCallback, useEffect, useSyncExternalStore } from "react";

import { assetGet } from "@/lib/ipc";
import { assetIdOfHref } from "@/lib/imageAssets";
import type { ImageAsset } from "@/lib/types/bindings/ImageAsset";

// 图片资源的页面级缓存：资源 id → 取到的资源。场景里同一个引用出现多少次（复制 / 粘贴的副本）、
// 手势帧带回来多少回，都只经 `asset_get` 取一次；渲染项里只带引用，图片字节不随场景反复传。

/** 已经取到的资源。 */
const loaded = new Map<string, ImageAsset>();
/** 取不到的资源（库里没有、后端报错）：记下来不再反复取，画布上只画得出边框。 */
const missing = new Set<string>();
/** 在途的请求：同一个资源的并发请求合并成一个。 */
const pending = new Map<string, Promise<unknown>>();
const listeners = new Set<() => void>();

function announce(): void {
  for (const listener of listeners) listener();
}

function load(id: string): Promise<unknown> {
  const running = pending.get(id);
  if (running) return running;
  const request = assetGet({ id })
    .then((asset) => {
      loaded.set(id, asset);
    })
    .catch(() => {
      missing.add(id);
    })
    .finally(() => {
      pending.delete(id);
      announce();
    });
  pending.set(id, request);
  return request;
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/**
 * 渲染项的图片引用（`asset:<资源 id>`）→ 图片资源。第一次见到一个引用时经 `asset_get` 取回
 * （取回前为 null，到手后组件自动重画）；取不到也一直是 null，不再重试。
 */
export function useImageAsset(href: string | null | undefined): ImageAsset | null {
  const id = assetIdOfHref(href);
  const getSnapshot = useCallback(() => (id ? (loaded.get(id) ?? null) : null), [id]);
  const asset = useSyncExternalStore(subscribe, getSnapshot, () => null);
  useEffect(() => {
    if (id && !loaded.has(id) && !missing.has(id)) void load(id);
  }, [id]);
  return asset;
}

/** 双击时同步检查画布已经装载的 SVG，普通图片仍在同一用户手势内打开文件选择器。 */
export function loadedSvg(href?:string | null){
 const id=assetIdOfHref(href);
 const image=id?loaded.get(id):null;
 return image?.mime==="image/svg+xml"?image.data_url:undefined;
}
