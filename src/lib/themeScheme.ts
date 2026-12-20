import type { ThemeScheme } from "@/lib/types/bindings/ThemeScheme";
import type { ThemeSummary } from "@/lib/types/bindings/ThemeSummary";

/**
 * 主题摘要里当前套用的那组配色方案（「颜色」菜单、主题颜色色板都按它取色）。
 * 方案下标越界（主题后来少了方案）退回默认方案（第一组）；摘要没带 `schemes`
 * （旧数据）时按顶上的配色拼一组，调用处照常取到颜色。
 */
export function activeScheme(
  theme: ThemeSummary | undefined,
  index: number,
): ThemeScheme | undefined {
  if (!theme) return undefined;
  const schemes = theme.schemes ?? [];
  return schemes[index] ?? schemes[0] ?? summaryAsScheme(theme);
}

function summaryAsScheme(theme: ThemeSummary): ThemeScheme {
  return {
    id: "",
    fills: theme.fills,
    line: theme.line,
    text: theme.text,
    connector: theme.connector,
    colors: theme.colors,
  };
}
