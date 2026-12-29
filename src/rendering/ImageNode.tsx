import type { ReactNode } from "react";

import { useImageAsset } from "@/lib/imageSources";
import type { RenderItem } from "@/lib/types/bindings/RenderItem";


/**
 * 图片元素：按渲染项的引用取到字节后画一个 `<image>`（拉伸到元素的框——缩放手柄改的就是这个框），
 * 上面描一圈边框。引用还没解析（或取不到）时只画得出边框；透明命中区一直在，从框里就点得中、拖得动。
 * 有裁剪区（`item.crop`，图片像素的比例坐标）时用嵌套 `<svg viewBox>` 只露出那一块，同样拉伸铺满框。
 * 变换由画布按渲染项算好传进来（与图形同一套：位移 + 旋转 + 镜像 / 不含位移的那一半）。
 */
export function ImageNode({
  item,
  ink = item.stroke,
  shapeTransform,
  localTransform,
  shadowFilter,
}: {
  item: RenderItem;
  ink?: string;
  /** 元素的变换（位移 + 旋转 + 镜像）。 */
  shapeTransform: string;
  /** 元素框内的变换（旋转 + 镜像，不含位移）。 */
  localTransform: string;
  /** 外阴影滤镜的 id；没有阴影为 null。 */
  shadowFilter: string | null;
}) {
  const asset = useImageAsset(item.href);
  const border = (transform: string): ReactNode => item.stroke_outline ? (
    <path d={item.stroke_outline} transform={transform} fill={ink} fillRule="evenodd" fillOpacity={item.stroke_opacity} stroke="none" />
  ) : (
    <path
      d={item.path ?? undefined}
      transform={transform}
      fill="none"
      stroke={ink}
      strokeOpacity={item.stroke_opacity}
      strokeWidth={item.stroke_width}
      strokeDasharray={item.stroke_dasharray ?? undefined}
      strokeLinejoin="round"
      strokeLinecap={item.line_cap ?? "round"}
    />
  );
  // 图片铺满元素框、不保持原始比例：框被拉成什么样，图片就是什么样
  const picture = (transform: string): ReactNode =>
    asset ? (
      item.crop ? (
        // 非破坏裁剪：嵌套的 `<svg>` 只露出裁剪区（单位框里的比例坐标），拉伸铺满元素框
        <g transform={transform}>
          <svg
            x={0}
            y={0}
            width={item.width}
            height={item.height}
            viewBox={`${item.crop.x} ${item.crop.y} ${item.crop.width} ${item.crop.height}`}
            preserveAspectRatio="none"
          >
            <image
              href={asset.data_url}
              x={0}
              y={0}
              width={1}
              height={1}
              preserveAspectRatio="none"
            />
          </svg>
        </g>
      ) : (
        <image
          href={asset.data_url}
          transform={transform}
          x={0}
          y={0}
          width={item.width}
          height={item.height}
          preserveAspectRatio="none"
        />
      )
    ) : null;
  return (
    <>
      {/* 透明命中区：引擎认图片的整个框（含透明像素），这里垫一块，字节没到时也点得中 */}
      <rect
        x={0}
        y={0}
        width={item.width}
        height={item.height}
        transform={shapeTransform}
        fill="transparent"
      />
      {shadowFilter ? (
        // 带阴影：滤镜挂在外层组上（坐标系只平移、不旋转），投影方向不随图片旋转；图片与边框一起投影
        <g transform={`translate(${item.x} ${item.y})`} filter={`url(#${shadowFilter})`}>
          {picture(localTransform)}
          {border(localTransform)}
        </g>
      ) : (
        <>
          {picture(shapeTransform)}
          {border(shapeTransform)}
        </>
      )}
    </>
  );
}

export function CardImage({ item, transform }: { item: RenderItem; transform: string }) {
  const asset = useImageAsset(item.href);
  if (!item.photo_rect || !asset) return null;
  const [x, y, width, height] = item.photo_rect;
  return (
    <image href={asset.data_url} x={x} y={y} width={width} height={height} transform={transform} />
  );
}
