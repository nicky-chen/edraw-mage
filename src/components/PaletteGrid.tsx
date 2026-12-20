import { useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { Pipette } from "lucide-react";
import documentColors from "@/lib/documentColors.json";
import { pushRecentColor, recentColors } from "@/lib/recentColors";
import { shadeColor, themeColorRows } from "@/lib/styleOptions";
import { cn } from "@/lib/utils";

const palette = documentColors.ribbon;
export const paletteRow =
  "flex h-7 w-full items-center gap-2 rounded-sm px-2.5 text-left text-menu hover:bg-menu-hover focus-visible:bg-menu-hover disabled:text-disabled";
const shades = [88, 75, 60, 40, 10, -22];
const defaultColors = [
  ...palette.base,
  ...shades.flatMap((s, i) =>
    palette.base.map((color, j) =>
      shadeColor(color, j === 0 ? -(8 + i * 8) : j === 1 ? 82 - i * 14 : s),
    ),
  ),
];

function Chips({
  label,
  colors,
  value,
  onPick,
}: {
  label: string;
  colors: readonly string[];
  value: string | null;
  onPick: (color: string) => void;
}) {
  return (
    <div role="group" aria-label={label} className="mx-auto grid w-fit grid-cols-10 gap-x-1">
      {colors.map((color, index) => (
        <button
          key={index}
          type="button"
          aria-label={color}
          title={color}
          aria-pressed={color === value}
          className={cn(
            "h-palette-chip w-palette-chip hover:z-10 hover:ring-2 hover:ring-primary focus-visible:z-10 focus-visible:ring-2 focus-visible:ring-primary",
            color === value
              ? "relative z-10 ring-2 ring-primary"
              : "ring-1 ring-inset ring-foreground/5",
          )}
          style={{ backgroundColor: color }}
          onClick={() => onPick(color)}
        />
      ))}
    </div>
  );
}

export function PaletteGrid({
  themeColors,
  current,
  disabled = false,
  onColor,
  onMore,
  children,
}: {
  themeColors: readonly string[];
  current: string | null;
  disabled?: boolean;
  onColor: (color: string) => void;
  onMore: () => void;
  children?: ReactNode;
}) {
  const { t } = useTranslation();
  const [recent, setRecent] = useState(recentColors);
  const history = Array.from(new Set([...recent, ...palette.recent])).slice(0, 10);
  const theme = themeColorRows(themeColors);
  const pick = (color: string) => {
    if (disabled) return;
    if (color) setRecent(pushRecentColor(color));
    onColor(color);
  };
  const Dropper = (
    window as Window & { EyeDropper?: new () => { open: () => Promise<{ sRGBHex: string }> } }
  ).EyeDropper;
  return (
    <fieldset disabled={disabled} className="min-w-0 space-y-3 pt-2.5 disabled:opacity-50">
      <div>
        <p className="mb-2 px-2.5">{t("color.recentColors")}</p>
        <Chips label={t("color.recentColors")} colors={history} value={null} onPick={pick} />
      </div>
      <Chips
        label={t("color.sample")}
        colors={
          theme.length ? defaultColors.slice(0, Math.max(10, 70 - theme.length)) : defaultColors
        }
        value={current}
        onPick={pick}
      />
      {theme.length > 0 && (
        <div className="!mt-0">
          <Chips label={t("color.themeColors")} colors={theme} value={current} onPick={pick} />
        </div>
      )}
      <div>
        <p className="mb-2 px-2.5">{t("color.standardColors")}</p>
        <Chips
          label={t("color.standardColors")}
          colors={palette.standard}
          value={current}
          onPick={pick}
        />
      </div>
      <div>
        <button
          role="menuitem"
          type="button"
          className={paletteRow}
          onClick={() => {
            onMore();
          }}
        >
          {t("color.pickerTitle")}
          <span
            className="h-4 w-5"
            style={{ background: "linear-gradient(125deg," + palette.standard.join(",") + ")" }}
          />
        </button>
        <button
          role="menuitem"
          type="button"
          className={paletteRow}
          onClick={async () => {
            if (!Dropper) {
              onMore();
              return;
            }
            try {
              pick((await new Dropper().open()).sRGBHex);
            } catch (e) {
              if ((e as Error).name !== "AbortError") {
                onMore();
              }
            }
          }}
        >
          {t("color.eyedropper")}
          <Pipette size={15} />
        </button>
        {children}
      </div>
    </fieldset>
  );
}
