import { useEffect, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { Pipette } from "lucide-react";
import documentColors from "@/lib/documentColors.json";
import {
  pushRecentColor,
  recentColors,
  subscribeRecentColors,
  normalizeColor,
} from "@/lib/recentColors";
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

/** 八列主题色左侧补两列中性色，避免十列网格让同一色系逐行错位。 */
export function paletteThemeRows(colors: readonly string[]) {
  const rows = themeColorRows(colors);
  if (rows.length !== 40) return rows;
  return Array.from({ length: 5 }, (_, i) => [
    defaultColors[10 * (i + 2)],
    defaultColors[10 * (i + 2) + 1],
    ...rows.slice(i * 8, i * 8 + 8),
  ]).flat();
}

function Chips({
  label,
  colors,
  value,
  onPick,
  named = false,
}: {
  named?: boolean;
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
          aria-label={named ? label + " " + color : color}
          title={color}
          aria-pressed={color === value}
          data-palette-chip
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
  textPalette,
}: {
  textPalette?: { standard: readonly string[]; more: string };
  themeColors: readonly string[];
  current: string | null;
  disabled?: boolean;
  onColor: (color: string) => void;
  onMore: () => void;
  children?: ReactNode;
}) {
  const { t } = useTranslation();
  const [recent, setRecent] = useState(recentColors);
  useEffect(() => subscribeRecentColors(setRecent), []);
  const history = Array.from(new Set([...recent, ...palette.recent].map(normalizeColor))).slice(
    0,
    10,
  );
  const theme = textPalette ? themeColors : paletteThemeRows(themeColors);
  const selected = current ? normalizeColor(current) : null;
  const pick = (color: string) => {
    if (disabled) return;
    if (color) pushRecentColor(color);
    onColor(color);
  };
  const Dropper = (
    window as Window & { EyeDropper?: new () => { open: () => Promise<{ sRGBHex: string }> } }
  ).EyeDropper;
  return (
    <fieldset
      disabled={disabled}
      onKeyDown={(event) => {
        if (!["ArrowDown", "ArrowUp", "ArrowLeft", "ArrowRight"].includes(event.key)) return;
        const buttons = Array.from(
          event.currentTarget.querySelectorAll<HTMLButtonElement>("[data-palette-chip]"),
        );
        const index = buttons.indexOf(event.target as HTMLButtonElement);
        if (index === -1) return;
        let next: HTMLButtonElement | undefined;
        if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
          next = buttons[index + (event.key === "ArrowLeft" ? -1 : 1)];
        } else {
          const rows = Array.from(event.currentTarget.querySelectorAll('[role="group"]')).flatMap(
            (group) => {
              const chips = Array.from(
                group.querySelectorAll<HTMLButtonElement>("[data-palette-chip]"),
              );
              return Array.from({ length: Math.ceil(chips.length / 10) }, (_, i) =>
                chips.slice(i * 10, i * 10 + 10),
              );
            },
          );
          const row = rows.findIndex((items) => items.includes(buttons[index]));
          const target = rows[row + (event.key === "ArrowUp" ? -1 : 1)];
          if (target) next = target[Math.min(target.length - 1, rows[row].indexOf(buttons[index]))];
        }
        if (!next) return;
        event.preventDefault();
        event.stopPropagation();
        next.focus();
      }}
      className="min-w-0 space-y-3 pt-2.5 disabled:opacity-50"
    >
      <div>
        <p className="mb-2 px-2.5">{t("color.recentColors")}</p>
        <Chips
          named={!!textPalette}
          label={t("color.recentColors")}
          colors={history}
          value={null}
          onPick={pick}
        />
      </div>
      {!textPalette && (
        <Chips
          label={t("color.sample")}
          colors={
            theme.length ? defaultColors.slice(0, Math.max(10, 70 - theme.length)) : defaultColors
          }
          value={selected}
          onPick={pick}
        />
      )}
      {theme.length > 0 && (
        <div className={textPalette ? undefined : "!mt-0"}>
          {textPalette && <p className="mb-2 px-2.5">{t("color.themeColors")}</p>}
          <Chips label={t("color.themeColors")} colors={theme} value={selected} onPick={pick} />
        </div>
      )}
      {(!textPalette || textPalette.standard.length > 0) && (
        <div>
          <p className="mb-2 px-2.5">{t("color.standardColors")}</p>
          <Chips
            label={t("color.standardColors")}
            colors={textPalette?.standard ?? palette.standard}
            value={selected}
            onPick={pick}
          />
        </div>
      )}
      <div>
        <button
          role="menuitem"
          type="button"
          className={paletteRow}
          onClick={() => {
            onMore();
          }}
        >
          {textPalette?.more ?? t("color.pickerTitle")}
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
