import { useTranslation } from "react-i18next";
import documentColors from "@/lib/documentColors.json";
import { normalizeColor } from "@/lib/recentColors";
import { PaletteGrid, paletteRow } from "./PaletteGrid";

export interface ColorMenuProps {
  /** 当前值（十六进制）；`null` 是没设颜色（「无颜色」项高亮）。 */
  value: string | null;
  /** 选了一个颜色；选「无颜色」时给 `null`。 */
  onChange: (color: string | null) => void;
  /** 显示「无颜色」项（清除颜色）。 */
  allowNone?: boolean;
  /** 「无颜色」项的文案；默认「无颜色」（高光这类可以换成自己的说法）。 */
  noneLabel?: string;
  /** 「主题颜色」分区；默认文档色板。 */
  themeColors?: readonly string[];
  /** 默认使用功能区的标准色，剔除主题已有的颜色。 */
  standardColors?: readonly string[];
  /** 点了「更多颜色…」：调用方收起菜单、打开取色器对话框（对话框要渲染在浮层外面）。 */
  onMore: () => void;
}

export function ColorMenu({
  value,
  onChange,
  allowNone = false,
  noneLabel,
  themeColors = documentColors.palette,
  standardColors = documentColors.ribbon.standard,
  onMore,
}: ColorMenuProps) {
  const { t } = useTranslation();
  const theme = themeColors.map(normalizeColor);
  const standard = standardColors.filter((color) => !theme.includes(normalizeColor(color)));
  return (
    <PaletteGrid
      current={value === null ? null : normalizeColor(value)}
      onColor={onChange}
      themeColors={themeColors}
      textPalette={{ standard, more: t("color.more") }}
      onMore={onMore}
    >
      {allowNone && (
        <button
          type="button"
          role="menuitem"
          aria-pressed={value === null}
          onClick={() => onChange(null)}
          className={paletteRow + " aria-pressed:bg-accent"}
        >
          {noneLabel ?? t("color.none")}
          <svg
            width="18"
            height="16"
            aria-hidden="true"
            className="border border-border bg-background"
          >
            <path d="M0 14L16 0" className="stroke-destructive" />
          </svg>
        </button>
      )}
    </PaletteGrid>
  );
}
