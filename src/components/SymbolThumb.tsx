import type { SymbolSummary } from "@/lib/types/bindings/SymbolSummary";

/**
 * 符号缩略图：照引擎给的轮廓与细节线画线稿（符号库面板、替换形状菜单共用）。
 * 视图框就是符号的默认尺寸，比例不失真；线宽固定 1px，不随缩放变细。
 */
export function SymbolThumb({
  symbol,
  width = 40,
  height = 28,
  className,
}: {
  symbol: SymbolSummary;
  width?: number;
  height?: number;
  className?: string;
}) {
  return (
    <svg
      viewBox={`0 0 ${symbol.width} ${symbol.height}`}
      width={width}
      height={height}
      className={className}
      aria-hidden="true"
    >
      <path
        d={symbol.path}
        vectorEffect="non-scaling-stroke"
        strokeWidth={1}
        className="fill-none stroke-icon-gray"
      />
      {symbol.details && (
        <path
          d={symbol.details}
          vectorEffect="non-scaling-stroke"
          strokeWidth={1}
          className="fill-none stroke-icon-gray"
        />
      )}
    </svg>
  );
}
