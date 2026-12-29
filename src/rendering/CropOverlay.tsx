import { useTranslation } from "react-i18next";

import { useImageAsset } from "@/lib/imageSources";
import type { Handle } from "@/lib/types/bindings/Handle";
import type { RenderItem } from "@/lib/types/bindings/RenderItem";
import { itemTransform } from "./SvgScene";

/** 裁剪手柄（八个，不含旋转）。 */
type CropHandle = Exclude<Handle, "rotate">;

/** 八个手柄在裁剪区里的位置（0 是左 / 上，1 是右 / 下）。 */
const HANDLES: [CropHandle, number, number][] = [
  ["nw", 0, 0],
  ["n", 0.5, 0],
  ["ne", 1, 0],
  ["e", 1, 0.5],
  ["se", 1, 1],
  ["s", 0.5, 1],
  ["sw", 0, 1],
  ["w", 0, 0.5],
];

/** 手柄光标按它的朝向：横（e/w）、竖（n/s）、左上—右下（nw/se）、右上—左下（ne/sw）。 */
const CURSORS: Record<CropHandle, string> = {
  nw: "cursor-nwse-resize",
  se: "cursor-nwse-resize",
  ne: "cursor-nesw-resize",
  sw: "cursor-nesw-resize",
  n: "cursor-ns-resize",
  s: "cursor-ns-resize",
  e: "cursor-ew-resize",
  w: "cursor-ew-resize",
};

/**
 * 裁剪模式的覆盖层：整张原图垫在元素框里（裁剪时看得见框外被裁掉的部分），裁剪区之外压暗、
 * 里面透亮，八个手柄是带标识的 DOM 节点（`data-crop-handle`），拖起来交给引擎的 `crop` 手势。
 * 画在图片自己的局部坐标里（跟着旋转 / 镜像），手柄的屏幕大小恒定（按 1 / zoom 反缩）。
 * 还没拖过时裁剪区就是整张图。
 */
export function CropOverlay({ item, zoom }: { item: RenderItem; zoom: number }) {
  const { t } = useTranslation();
  const asset = useImageAsset(item.href);
  const w = item.width;
  const h = item.height;
  const crop = item.crop ?? { x: 0, y: 0, width: 1, height: 1 };
  const x = crop.x * w;
  const y = crop.y * h;
  const cw = crop.width * w;
  const ch = crop.height * h;
  const size = 8 / zoom;
  return (
    <g data-crop-overlay="" aria-label={t("image.cropHint")} pointerEvents="none">
      <g transform={itemTransform(item, true)}>
        {asset && (
          <image
            href={asset.data_url}
            x={0}
            y={0}
            width={w}
            height={h}
            preserveAspectRatio="none"
          />
        )}
        {/* 裁剪区之外压暗（外框减去内框，evenodd） */}
        <path
          d={`M0 0H${w}V${h}H0Z M${x} ${y}V${y + ch}H${x + cw}V${y}Z`}
          fillRule="evenodd"
          className="fill-foreground/30"
        />
        <rect
          x={x}
          y={y}
          width={cw}
          height={ch}
          className="fill-none stroke-primary"
          strokeWidth={1 / zoom}
        />
        {HANDLES.map(([name, fx, fy]) => (
          <g
            key={name}
            data-crop-handle={name}
            transform={`translate(${x + cw * fx} ${y + ch * fy})`}
            className={CURSORS[name]}
            pointerEvents="all"
          >
            <rect
              x={-size / 2 - 2 / zoom}
              y={-size / 2 - 2 / zoom}
              width={size + 4 / zoom}
              height={size + 4 / zoom}
              fill="transparent"
            />
            <rect
              x={-size / 2}
              y={-size / 2}
              width={size}
              height={size}
              className="fill-primary-foreground stroke-primary"
              strokeWidth={1 / zoom}
            />
          </g>
        ))}
      </g>
    </g>
  );
}
