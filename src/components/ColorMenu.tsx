import { useTranslation } from "react-i18next";

import documentColors from "@/lib/documentColors.json";
import { normalizeColor, pushRecentColor, recentColors } from "@/lib/recentColors";
import { cn } from "@/lib/utils";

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
  /** 「标准颜色」分区；默认文档色板的 `standard` 段——色板里还没有这一段时与主题颜色相同，
   *  这时不再重复列一遍。已在主题颜色里出现过的色也不重复列。 */
  standardColors?: readonly string[];
  /** 点了「更多颜色…」：调用方收起菜单、打开取色器对话框（对话框要渲染在浮层外面）。 */
  onMore: () => void;
}

/** 文档色板里的「标准颜色」段；色板文件还没有这一段时是 `undefined`。 */
function standardPalette(): readonly string[] | undefined {
  const file = documentColors as typeof documentColors & { standard?: unknown };
  return Array.isArray(file.standard) ? (file.standard as string[]) : undefined;
}

/**
 * 一段色板：小标题 + 10 列色块，当前值描一圈。`named` 为真时色块的无障碍名称带上分区名——
 * 最近使用里的色与上面两段重复，不带名字读屏与按名查找就分不开。
 */
function ColorSection({
  title,
  colors,
  current,
  onPick,
  named = false,
}: {
  title: string;
  colors: readonly string[];
  current: string | null;
  onPick: (color: string) => void;
  named?: boolean;
}) {
  return (
    <div role="group" aria-label={title}>
      <div className="px-2 pb-0.5 pt-1.5 text-tertiary">{title}</div>
      <div className="grid grid-cols-10 gap-1 px-2 py-1">
        {colors.map((color) => {
          const name = named ? `${title} ${color}` : color;
          return (
            <button
              key={name}
              type="button"
              title={name}
              aria-label={name}
              aria-pressed={current !== null && current === normalizeColor(color)}
              onClick={() => onPick(color)}
              className={cn(
                "h-4 w-4 rounded-sm border border-border hover:ring-1 hover:ring-primary",
                current !== null &&
                  current === normalizeColor(color) &&
                  "ring-1 ring-primary hover:ring-primary",
              )}
            >
              <span className="block h-full w-full rounded-sm" style={{ backgroundColor: color }} />
            </button>
          );
        })}
      </div>
    </div>
  );
}

/** 「无颜色」的小样：空白的方框加一道斜线。 */
function NoneSwatch() {
  return (
    <svg viewBox="0 0 12 12" width={12} height={12} aria-hidden="true">
      <rect
        x={1}
        y={1}
        width={10}
        height={10}
        className="fill-background stroke-current"
        strokeWidth={1}
      />
      <path d="M1.5 10.5L10.5 1.5" className="stroke-current" strokeWidth={1} />
    </svg>
  );
}

/**
 * 取色菜单的内容：主题颜色 / 标准颜色 / 最近使用颜色 / 无颜色 / 更多颜色…，分区顺序固定。
 * 放在下拉浮层里用；它只负责列出与回调——收起浮层、打开取色器对话框由调用方做。
 * 选过的色自动记进「最近使用颜色」（`localStorage`，各处取色共用一份）。
 */
export function ColorMenu({
  value,
  onChange,
  allowNone = false,
  noneLabel,
  themeColors = documentColors.palette,
  standardColors = standardPalette(),
  onMore,
}: ColorMenuProps) {
  const { t } = useTranslation();
  const current = value === null ? null : normalizeColor(value);
  const theme = themeColors.map((color) => normalizeColor(color));
  // 标准颜色与主题颜色一样时不重复列；其中已在主题颜色里的色也不重复
  const standard = (standardColors ?? themeColors).filter(
    (color) => !theme.includes(normalizeColor(color)),
  );
  const recent = recentColors();
  const pick = (color: string) => {
    pushRecentColor(color);
    onChange(color);
  };
  const menuItem =
    "flex h-6 items-center rounded-sm px-2 text-xs text-foreground hover:bg-accent hover:text-primary";

  return (
    <div className="min-w-56 py-0.5">
      <ColorSection
        title={t("color.themeColors")}
        colors={themeColors}
        current={current}
        onPick={pick}
      />
      {standard.length > 0 && (
        <ColorSection
          title={t("color.standardColors")}
          colors={standard}
          current={current}
          onPick={pick}
        />
      )}
      {recent.length > 0 && (
        <ColorSection
          title={t("color.recentColors")}
          colors={recent}
          current={current}
          onPick={pick}
          named
        />
      )}
      <div className="flex items-center gap-1 px-2 py-1">
        {allowNone && (
          <button
            type="button"
            role="menuitem"
            aria-pressed={current === null}
            onClick={() => onChange(null)}
            className={cn(menuItem, "gap-1.5", current === null && "bg-accent text-primary")}
          >
            <NoneSwatch />
            <span>{noneLabel ?? t("color.none")}</span>
          </button>
        )}
        <button
          type="button"
          role="menuitem"
          aria-haspopup="dialog"
          onClick={onMore}
          className={cn(menuItem, "ml-auto")}
        >
          {t("color.more")}
        </button>
      </div>
    </div>
  );
}
