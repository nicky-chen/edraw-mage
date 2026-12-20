import type { ThemeSummary } from "@/lib/types/bindings/ThemeSummary";

/** 主题示意小图：四个节点 + 一条折线连接，全按主题默认方案的填充序列、线条色与连接线色上色；
 *  底部一条色带按组画出各配色方案的代表色（每组取填充序列的第二个），体现「一套主题多组配色」。
 *  功能区主题画廊（小）共用；名称走词条 `theme.<id>`。 */
export function ThemePreview({
  theme,
  size = "sm",
  className,
}: {
  theme: ThemeSummary;
  size?: "sm" | "lg";
  className?: string;
}) {
  // 填充序列只有一种颜色（默认主题）时四个节点同色，靠描边区分
  const fill = (index: number) => theme.fills[index % theme.fills.length];
  const schemes = theme.schemes ?? [];
  // 每组方案的代表色：取填充序列的第二个（比第一个更有辨识度；只有一格就用它）
  const schemeColors = schemes.map((scheme) => scheme.fills[1] ?? scheme.fills[0]);
  const stripWidth = 36;
  const scale = size === "sm" ? 1 : 2.4;
  return (
    <svg
      viewBox="0 0 44 32"
      width={44 * scale}
      height={32 * scale}
      className={className}
      aria-hidden="true"
    >
      <path d="M8 8h12v8h8v8h8" fill="none" stroke={theme.connector} strokeWidth={1.2} />
      <rect
        x="2"
        y="4"
        width="12"
        height="8"
        rx="1.5"
        fill={fill(0)}
        stroke={theme.line}
        strokeWidth={0.8}
      />
      <rect
        x="22"
        y="2"
        width="12"
        height="8"
        rx="1.5"
        fill={fill(1)}
        stroke={theme.line}
        strokeWidth={0.8}
      />
      <rect
        x="14"
        y="12"
        width="12"
        height="8"
        rx="1.5"
        fill={fill(2)}
        stroke={theme.line}
        strokeWidth={0.8}
      />
      <rect
        x="26"
        y="20"
        width="12"
        height="8"
        rx="1.5"
        fill={fill(3)}
        stroke={theme.line}
        strokeWidth={0.8}
      />
      {schemeColors.length > 1 && (
        <g>
          {schemeColors.map((color, index) => (
            <rect
              key={index}
              x={4 + (index * stripWidth) / schemeColors.length}
              y={29.5}
              width={stripWidth / schemeColors.length}
              height={2}
              fill={color}
            />
          ))}
        </g>
      )}
    </svg>
  );
}
