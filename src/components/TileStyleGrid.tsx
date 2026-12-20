import { useTranslation } from "react-i18next";

import { useAfterPick } from "@/components/AfterPick";
import type { TileStyle } from "@/lib/types/bindings/TileStyle";
import type { TileSummary } from "@/lib/types/bindings/TileSummary";
import { cn } from "@/lib/utils";

/**
 * 图案 / 纹理的样式网格：每种样式一格，按目录数据把平铺单元画出来（3×3 遍铺开，看得出接缝）。
 * 预览的画法与画布 / 导出是同一份单元数据（`fill_tile_catalog` 下发），颜色用界面当前的
 * 前景 / 背景色。功能区弹层与右侧面板共用。
 */

/** 一个 3×3 的平铺预览：单元数据自带跨边拷贝，直接铺开就是接好缝的样子。 */
function TilePreview({
  tile,
  foreground,
  background,
}: {
  tile: TileSummary;
  foreground: string;
  background: string;
}) {
  const { width, height } = tile;
  const offsets = [-1, 0, 1].flatMap((ox) => [-1, 0, 1].map((oy) => ({ ox, oy })));
  const shapes = (shift: { ox: number; oy: number }) =>
    tile.shapes.map((shape, index) =>
      shape.stroke === null ? (
        <path
          key={`${shift.ox},${shift.oy},${index}`}
          d={shape.d}
          fill={foreground}
          transform={`translate(${shift.ox * width} ${shift.oy * height})`}
        />
      ) : (
        <path
          key={`${shift.ox},${shift.oy},${index}`}
          d={shape.d}
          fill="none"
          stroke={foreground}
          strokeWidth={shape.stroke}
          strokeLinecap="round"
          strokeLinejoin="round"
          transform={`translate(${shift.ox * width} ${shift.oy * height})`}
        />
      ),
    );
  return (
    <svg
      viewBox={`${-width} ${-height} ${width * 3} ${height * 3}`}
      preserveAspectRatio="xMidYMid meet"
      className="h-5 w-7"
      aria-hidden="true"
    >
      <rect x={-width} y={-height} width={width * 3} height={height * 3} fill={background} />
      {offsets.map((shift) => shapes(shift))}
    </svg>
  );
}

/** 样式网格：当前样式高亮；取值后触发「取值后收起弹层」的约定。 */
export function TileStyleGrid({
  tiles,
  value,
  foreground,
  background,
  label,
  onPick,
  disabled = false,
  columns = 4,
  className,
}: {
  /** 目录里属于当前种类的那几项（`fill_tile_catalog` 的子集）。 */
  tiles: readonly TileSummary[];
  /** 当前样式；没有或多选不一致为 null。 */
  value: TileStyle | null;
  foreground: string;
  background: string;
  /** 网格的无障碍名称（「图案样式」/「纹理样式」）。 */
  label: string;
  onPick: (style: TileStyle) => void;
  disabled?: boolean;
  columns?: number;
  className?: string;
}) {
  const { t } = useTranslation();
  const after = useAfterPick();
  return (
    <div
      role="radiogroup"
      aria-label={label}
      className={cn("grid gap-1", disabled && "pointer-events-none opacity-60", className)}
      style={{ gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))` }}
    >
      {tiles.map((tile) => {
        const active = tile.style === value;
        const name = t(`ribbon.style.effects.tile.${tile.style}`);
        return (
          <button
            key={tile.style}
            type="button"
            role="radio"
            aria-checked={active}
            title={name}
            aria-label={name}
            disabled={disabled}
            onClick={() => {
              onPick(tile.style);
              after();
            }}
            className={cn(
              "flex h-8 items-center justify-center rounded-sm border",
              active
                ? "border-primary bg-accent"
                : "border-border hover:border-primary hover:bg-secondary",
            )}
          >
            <TilePreview tile={tile} foreground={foreground} background={background} />
          </button>
        );
      })}
    </div>
  );
}
