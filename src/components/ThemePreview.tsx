import type { ThemeSummary } from "@/lib/types/bindings/ThemeSummary";

/** 64×44 主题样图，右侧四枚色块取方案的基准色。 */
export function ThemePreview({ theme, scheme = 0 }: { theme: ThemeSummary; scheme?: number }) {
  const palette = theme.schemes?.[scheme] ?? theme;
  const { line, connector, fills, colors } = palette;
  const fill = (i: number) => fills[i % fills.length];
  return (
    <svg width="60" height="40" viewBox="0 0 60 40" aria-hidden="true" fill="none">
      <path d="M18 11H32V29H11" stroke={connector} strokeWidth="1" />
      <path d="M30 19h4l-2 3zM20 27v4l-3-2z" fill={connector} />
      <g stroke={line} strokeWidth={theme.id === "default" ? 0.8 : 1.25}>
        <rect x="8" y="8" width="10" height="6" fill={fill(0)} />
        <rect x="27" y="8" width="10" height="6" rx="3" fill={fill(1)} />
        <circle cx="13" cy="29" r="4" fill={fill(2)} />
        <path d="M26 29l6-4 6 4-6 4z" fill={fill(3)} />
      </g>
      {[0, 1, 2, 3].map((i) => (
        <rect
          key={i}
          x="46"
          y={7 + i * 7}
          rx="2.5"
          width="10"
          height="5"
          fill={colors?.[i * 5 + 2] ?? fill(i)}
        />
      ))}
    </svg>
  );
}
