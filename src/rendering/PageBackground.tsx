import { useId } from "react";

import { useImageAsset } from "@/lib/imageSources";
import type { BackgroundImageRef } from "@/lib/types/bindings/BackgroundImageRef";

/**
 * 页面背景图：按引擎给的引用与摆放方式画（铺满 / 居中一张 / 原尺寸平铺）。
 * 画布、放映、打印与页面导航器共用这一份；图片资源按引用经 `asset_get` 取一次并缓存
 * （与图片元素走同一个 `useImageAsset`）。取不到资源时什么都不画，页面底仍是背景色 / 纸面白。
 */
export function PageBackground({
  image,
  width,
  height,
}: {
  image?: BackgroundImageRef | null;
  width: number;
  height: number;
}) {
  const asset = useImageAsset(image?.href ?? null);
  const rawId = useId();
  if (!image || !asset?.data_url || image.width <= 0 || image.height <= 0) return null;
  const dataUrl = asset.data_url;
  const patternId = `page-background-${rawId.replace(/[^a-zA-Z0-9_-]/g, "")}`;
  if (image.fit === "tile") {
    return (
      <g data-page-background="">
        <defs>
          <pattern
            id={patternId}
            patternUnits="userSpaceOnUse"
            width={image.width}
            height={image.height}
          >
            <image
              href={dataUrl}
              width={image.width}
              height={image.height}
              preserveAspectRatio="none"
            />
          </pattern>
        </defs>
        <rect width={width} height={height} fill={`url(#${patternId})`} />
      </g>
    );
  }
  const placed =
    image.fit === "center"
      ? {
          x: (width - image.width) / 2,
          y: (height - image.height) / 2,
          width: image.width,
          height: image.height,
        }
      : { x: 0, y: 0, width, height };
  return (
    <image
      data-page-background=""
      href={dataUrl}
      x={placed.x}
      y={placed.y}
      width={placed.width}
      height={placed.height}
      preserveAspectRatio="none"
    />
  );
}
