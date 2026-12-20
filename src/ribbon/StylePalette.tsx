import { useState, useRef, useEffect, useLayoutEffect, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { ChevronRight, Pipette, ArrowLeftRight, AlignJustify, AlignCenter } from "lucide-react";
import { WidthGlyph, DashGlyph, ArrowGlyph } from "@/components/StyleControls";
import { NumberField } from "@/components/ui/NumberField";
import documentColors from "@/lib/documentColors.json";
import { pushRecentColor, recentColors } from "@/lib/recentColors";
import {
  shadeColor,
  themeColorRows,
  LINE_WIDTHS,
  LINE_WIDTH_MIN,
  LINE_WIDTH_MAX,
  LINE_DASHES,
  ARROWHEADS,
} from "@/lib/styleOptions";
import { styleChange, useEditorActions } from "@/lib/editorActions";
import { cn } from "@/lib/utils";
import type { StyleSelection } from "./styleMenus";
import { useCloseRibbonMenu } from "./RibbonMenu";

const palette = documentColors.ribbon;
const row =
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

type Family = "width" | "dash" | "arrows";
function Cascade({
  family,
  selection,
  dismiss,
}: {
  family: Family;
  selection: StyleSelection;
  dismiss: () => void;
}) {
  const { t } = useTranslation();
  const { setStyle } = useEditorActions();
  const close = useCloseRibbonMenu();
  const ref = useRef<HTMLDivElement>(null);
  const { stroke, sel, patchStroke } = selection;
  const label = t(
    family === "arrows"
      ? "color.arrows"
      : family === "dash"
        ? "ribbon.style.dash"
        : "ribbon.style.width",
  );
  useLayoutEffect(() => {
    const popup = ref.current;
    const anchor = popup?.parentElement;
    if (!popup || !anchor) return;
    const position = () => {
      const owner = anchor.closest('[role="menu"]')!.getBoundingClientRect();
      const bounds = anchor.getBoundingClientRect();
      const x =
        owner.right + popup.offsetWidth > window.innerWidth - 8
          ? owner.left - popup.offsetWidth
          : owner.right;
      popup.style.left = Math.max(8, x - 1) + "px";
      popup.style.top =
        Math.max(8, Math.min(bounds.top - 4, window.innerHeight - popup.offsetHeight - 8)) + "px";
    };
    position();
    window.addEventListener("resize", position);
    window.addEventListener("scroll", position, true);
    return () => {
      window.removeEventListener("resize", position);
      window.removeEventListener("scroll", position, true);
    };
  }, []);
  const option = (name: string, icon: ReactNode, selected: boolean, onPick: () => void) => (
    <button
      key={name}
      type="button"
      className={cn(row, selected && "bg-menu-hover")}
      aria-pressed={selected}
      aria-label={name}
      onClick={() => {
        onPick();
        dismiss();
        close();
      }}
    >
      {icon}
      {name}
    </button>
  );
  return (
    <div
      ref={ref}
      role="group"
      aria-label={label}
      data-cascade
      className="fixed z-30 max-h-80 w-48 overflow-auto rounded-md bg-background p-1 shadow-md ring-1 ring-border/40"
    >
      {family === "width" && (
        <>
          {LINE_WIDTHS.map((width) =>
            option(width + " pt", <WidthGlyph width={width} />, stroke.width === width, () =>
              patchStroke({ width }),
            ),
          )}
          <NumberField
            label={t("ribbon.style.widthCustom")}
            value={stroke.width ?? 1}
            min={LINE_WIDTH_MIN}
            max={LINE_WIDTH_MAX}
            step={0.5}
            suffix="pt"
            onCommit={(width) => patchStroke({ width })}
          />
        </>
      )}
      {family === "dash" &&
        LINE_DASHES.map(({ id, value }) =>
          option(
            t(`panel.option.dash${id}`),
            <DashGlyph dash={value} />,
            stroke.dash === value,
            () => patchStroke({ dash: value }),
          ),
        )}
      {family === "arrows" &&
        (["begin", "end"] as const).map((end) => {
          const title = t(end === "begin" ? "ribbon.style.beginArrow" : "ribbon.style.endArrow");
          const field = end === "begin" ? "begin_arrow" : "end_arrow";
          return (
            <div key={end} role="group" aria-label={title}>
              <p className="px-2 py-1 text-tertiary">{title}</p>
              {ARROWHEADS.map(({ id, value }) =>
                option(
                  t(`panel.option.arrow.${id}`),
                  <ArrowGlyph kind={value} end={end} />,
                  sel.focus?.kind === "connector" && sel.focus[field] === value,
                  () => setStyle(styleChange({ [field]: value })),
                ),
              )}
            </div>
          );
        })}
    </div>
  );
}

function LineBranches({ selection }: { selection: StyleSelection }) {
  const { t } = useTranslation();
  const [current, setCurrent] = useState<Family | null>(null);
  const leave = useRef<number | undefined>(undefined);
  const cancelLeave = () => window.clearTimeout(leave.current);
  useEffect(() => () => window.clearTimeout(leave.current), []);
  const groups = [
    ["width", t("ribbon.style.width"), AlignJustify],
    ["dash", t("ribbon.style.dash"), AlignCenter],
    ["arrows", t("color.arrows"), ArrowLeftRight],
  ] as const;
  return (
    <div
      className="mb-0.5 mt-1 border-t border-border pt-1"
      onMouseEnter={cancelLeave}
      onMouseLeave={() => {
        cancelLeave();
        leave.current = window.setTimeout(() => setCurrent(null), 180);
      }}
    >
      {groups.map(([family, label, Symbol]) => {
        const off = family === "arrows" && !selection.sel.connectorCount;
        return (
          <div
            key={family}
            onMouseEnter={() => setCurrent(off ? null : family)}
            onKeyDown={(e) => {
              const main = e.currentTarget.querySelector("button")!;
              if (e.key === "ArrowRight" && e.target === main && !off) {
                e.preventDefault();
                e.stopPropagation();
                setCurrent(family);
                requestAnimationFrame(() =>
                  main.nextElementSibling?.querySelector("button")?.focus(),
                );
              } else if (current === family && (e.key === "ArrowLeft" || e.key === "Escape")) {
                e.preventDefault();
                e.stopPropagation();
                setCurrent(null);
                main.focus();
              }
            }}
          >
            <button
              type="button"
              role="menuitem"
              className={cn(row, current === family && "bg-menu-hover")}
              disabled={off}
              aria-haspopup="menu"
              aria-expanded={current === family}
              onClick={() => setCurrent(family)}
            >
              <Symbol size={16} />
              {label}
              <ChevronRight className="ml-auto" size={12} />
            </button>
            {!off && current === family && (
              <Cascade family={family} selection={selection} dismiss={() => setCurrent(null)} />
            )}
          </div>
        );
      })}
    </div>
  );
}

export function StylePalette({
  kind,
  selection,
  onColor,
  onMore,
}: {
  kind: "fill" | "line";
  selection: StyleSelection;
  onColor: (color: string | null) => void;
  onMore: () => void;
}) {
  const { t } = useTranslation();
  const { themeColors, openStyleTab } = useEditorActions();
  const close = useCloseRibbonMenu();
  const [recent, setRecent] = useState(recentColors);
  const line = kind === "line";
  const disabled = line ? !selection.caps.line : !selection.caps.fill;
  const current = line
    ? selection.stroke.width
      ? selection.stroke.color
      : null
    : selection.fill.color;
  const history = Array.from(new Set([...recent, ...palette.recent])).slice(0, 10);
  const theme = themeColorRows(themeColors);
  const pick = (color: string | null) => {
    if (disabled) return;
    if (color) setRecent(pushRecentColor(color));
    onColor(color);
    close();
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
          className={row}
          onClick={() => {
            close();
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
          className={row}
          onClick={async () => {
            if (!Dropper) {
              close();
              onMore();
              return;
            }
            try {
              pick((await new Dropper().open()).sRGBHex);
            } catch (e) {
              if ((e as Error).name !== "AbortError") {
                close();
                onMore();
              }
            }
          }}
        >
          {t("color.eyedropper")}
          <Pipette size={15} />
        </button>
        <button role="menuitem" type="button" className={row} onClick={() => pick(null)}>
          {t(line ? "color.noBorder" : "ribbon.style.fillNone")}
          <svg aria-hidden width="20" height="16" className="border border-border">
            <path d="M0 14L18 0" className="stroke-destructive" />
          </svg>
        </button>
        {line && <LineBranches selection={selection} />}
        <button
          role="menuitem"
          type="button"
          className={row}
          onClick={() => {
            close();
            openStyleTab(kind);
          }}
        >
          {t(line ? "ribbon.menu.lineOptions" : "ribbon.menu.fillOptions")}
        </button>
      </div>
    </fieldset>
  );
}
