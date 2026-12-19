import type { ThemeSummary } from "@/lib/types/bindings/ThemeSummary";

/** 主题示意小图：四个节点 + 一条折线连接，全按主题的填充序列、线条色与连接线色上色。
 *  功能区主题画廊（小）与主题面板（大）共用；名称走词条 `theme.<id>`。 */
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
    </svg>
  );
}
