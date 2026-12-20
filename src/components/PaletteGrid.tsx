import { useEffect, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { Pipette } from "lucide-react";
import type { FillTone } from "@/lib/types/bindings/FillTone";
import documentColors from "@/lib/documentColors.json";
import {
  pushRecentColor,
  recentColors,
  subscribeRecentColors,
  normalizeColor,
} from "@/lib/recentColors";
import { shadeColor, themeColorColumns, themeColorRows } from "@/lib/styleOptions";
import { cn } from "@/lib/utils";

const palette = documentColors.ribbon;
export const paletteRow =
  "flex h-7 w-full items-center gap-2 rounded-sm px-2.5 text-left text-menu hover:bg-menu-hover focus-visible:bg-menu-hover disabled:text-disabled";
// 第一行是基色。两列灰阶分别从白、黑出发，彩色列使用同一组亮度。
const levels = [
  [0, -8, -16, -24, -32, -40, -48],
  [0, 50, 40, 35, 26, 19, 10],
  [0, 80, 65, 45, 25, -10, -25],
] as const;

function mainPalette(colors: readonly string[]) {
  // 引擎的主题按每列五档传输，第三档为基色。短主题用出厂色补足。
  const groups = themeColorColumns(colors);
  const variants = themeColorRows(colors);
  const bases = palette.base.map((fallback, column) =>
    column < 2 || column >= groups + 2 ? fallback : variants[groups * 2 + column - 2],
  );
  const tones = levels[2].flatMap((_, row) =>
    bases.map((base, column) => ({ base, percent: levels[Math.min(column, 2)][row] })),
  );
  return { tones, colors: tones.map(({ base, percent }) => shadeColor(base, percent)) };
}
const defaultColors = mainPalette([]).colors;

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
  tones,
}: {
  named?: boolean;
  label: string;
  colors: readonly string[];
  value: string | null;
  tones?: readonly FillTone[];
  onPick: (color: string, tone?: FillTone) => void;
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
              ? "relative z-10 border-2 border-background ring-2 ring-primary"
              : "ring-1 ring-inset ring-foreground/5",
          )}
          style={{ backgroundColor: color }}
          onClick={() => onPick(color, tones?.[index])}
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
  line = false,
}: {
  line?: boolean;
  textPalette?: { standard: readonly string[]; more: string };
  themeColors: readonly string[];
  current: string | null;
  disabled?: boolean;
  onColor: (color: string, tone?: FillTone) => void;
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
  const main = textPalette ? null : mainPalette(themeColors);
  const theme = main?.colors ?? themeColors;
  const selected = current ? normalizeColor(current) : null;
  const pick = (color: string, tone?: FillTone) => {
    if (disabled) return;
    if (color) pushRecentColor(color);
    if (tone?.percent) onColor(color, tone);
    else onColor(color);
  };
  const actionRow = cn(paletteRow, line && "px-3.5");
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
        // 跨出首尾行要接到列表命令，不能横向跳到相邻颜色。
        if (!next && (event.key === "ArrowUp" || event.key === "ArrowDown")) {
          const commands = event.currentTarget.querySelectorAll<HTMLButtonElement>(
            'button:not([data-palette-chip]):not(:disabled):not([aria-disabled="true"])',
          );
          next = commands[event.key === "ArrowUp" ? commands.length - 1 : 0];
        }
        if (!next) return;
        event.preventDefault();
        event.stopPropagation();
        next.focus();
      }}
      className="min-w-0 space-y-3 pt-2 disabled:opacity-50"
    >
      <div>
        <p className="mb-2 px-2.5 text-menu">{t("color.recentColors")}</p>
        <Chips
          named={!!textPalette}
          label={t("color.recentColors")}
          colors={history}
          value={null}
          onPick={pick}
        />
      </div>
      {theme.length > 0 && (
        <div>
          {textPalette && <p className="mb-2 px-2.5">{t("color.themeColors")}</p>}
          <Chips
            label={t(main && !themeColors.length ? "color.sample" : "color.themeColors")}
            colors={theme}
            tones={main?.tones}
            value={selected}
            onPick={pick}
          />
        </div>
      )}
      {(!textPalette || textPalette.standard.length > 0) && (
        <div>
          <p className="mb-1.5 px-2.5 text-menu">{t("color.standardColors")}</p>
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
          className={actionRow}
          onClick={() => {
            onMore();
          }}
        >
          {textPalette?.more ?? t("color.pickerTitle")}
          <span
            className="h-4 w-5"
            style={{
              background:
                "radial-gradient(closest-side, white, transparent), conic-gradient(from 30deg," +
                palette.standard.join(",") +
                "," +
                palette.standard[0] +
                ")",
            }}
          />
        </button>
        <button
          role="menuitem"
          type="button"
          className={actionRow}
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
          <Pipette size={16} strokeWidth={2.5} />
        </button>
        {children}
      </div>
    </fieldset>
  );
}
