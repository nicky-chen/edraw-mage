import type { FillTone } from "@/lib/types/bindings/FillTone";
import { useState, useRef, useEffect, useLayoutEffect, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { WidthGlyph, DashGlyph, ArrowGlyph } from "@/components/StyleControls";
import { NumberField } from "@/components/ui/NumberField";
import {
  LINE_WIDTHS,
  LINE_WIDTH_MIN,
  LINE_WIDTH_MAX,
  LINE_DASHES,
  ARROWHEADS,
  ARROW_SCALES,
} from "@/lib/styleOptions";
import { styleChange, useEditorActions } from "@/lib/editorActions";
import { cn } from "@/lib/utils";
import type { StyleSelection } from "./styleMenus";
import { useCloseRibbonMenu } from "./RibbonMenu";

import { PaletteGrid, paletteRow as row } from "@/components/PaletteGrid";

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
      const right = window.innerWidth - owner.right;
      const x =
        right < popup.offsetWidth + 8 && owner.left > right
          ? owner.left - popup.offsetWidth + 1
          : owner.right - 1;
      popup.style.left = Math.max(8, Math.min(x, window.innerWidth - popup.offsetWidth - 8)) + "px";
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
      style={{ maxHeight: "min(20rem, calc(100vh - 16px))", maxWidth: "calc(100vw - 16px)" }}
      className="fixed z-30 w-48 overflow-auto overscroll-contain rounded-md bg-background p-1 shadow-md ring-1 ring-border/40"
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
      {family === "arrows" && (
        <div role="group" aria-label={t("ribbon.style.arrowSize")}>
          <p className="px-2 py-1 text-tertiary">{t("ribbon.style.arrowSize")}</p>
          {ARROW_SCALES.map((scale) =>
            option(
              scale * 100 + "%",
              <svg aria-hidden="true" width="40" height="20" viewBox="0 0 40 20">
                <path d="M2 10h35" stroke="currentColor" />
                <path
                  d="M0 0 -6 -3 -6 3Z"
                  fill="currentColor"
                  transform={"translate(38 10) scale(" + scale + ")"}
                />
              </svg>,
              sel.focus?.kind === "connector" && (stroke.arrow_scale ?? 1) === scale,
              () => patchStroke({ arrow_scale: scale }),
            ),
          )}
        </div>
      )}
    </div>
  );
}

function LineSample({ family }: { family: Family }) {
  return (
    <svg aria-hidden width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor">
      {family === "width" ? (
        <>
          <path d="M1 2h14" />
          <path d="M1 7h14" strokeWidth="2" />
          <path d="M1 13h14" strokeWidth="3" />
        </>
      ) : family === "dash" ? (
        <>
          <path d="M1 2h14" />
          <path d="M1 6h14" strokeDasharray="2 1" />
          <path d="M1 10h14" strokeDasharray="1 2" />
          <path d="M1 14h14" strokeDasharray="2 1 1 1" />
        </>
      ) : (
        <path d="M1 2h14m-2 -2 2 2-2 2M15 8H1m2 -2-2 2 2 2M1 14h14m-2 -2 2 2-2 2M3 12l-2 2 2 2" />
      )}
    </svg>
  );
}

function LineBranches({ selection }: { selection: StyleSelection }) {
  const { t } = useTranslation();
  const [current, setCurrent] = useState<Family | null>(null);
  const leave = useRef<number | undefined>(undefined);
  const cancelLeave = () => window.clearTimeout(leave.current);
  useEffect(() => () => window.clearTimeout(leave.current), []);
  const groups = [
    ["width", t("ribbon.style.width")],
    ["dash", t("ribbon.style.dash")],
    ["arrows", t("color.arrows")],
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
      {groups.map(([family, label]) => {
        const off = family === "arrows" && !selection.sel.connectorCount;
        return (
          <div
            key={family}
            onMouseEnter={() => setCurrent(off ? null : family)}
            onBlur={(event) => {
              if (
                event.relatedTarget instanceof Node &&
                !event.currentTarget.contains(event.relatedTarget)
              ) {
                setCurrent((open) => (open === family ? null : open));
              }
            }}
            onKeyDown={(e) => {
              const main = e.currentTarget.querySelector("button")!;
              if (["ArrowRight", "Enter", " "].includes(e.key) && e.target === main && !off) {
                e.preventDefault();
                e.stopPropagation();
                cancelLeave();
                setCurrent(family);
                requestAnimationFrame(() => {
                  if (document.activeElement !== main) return;
                  const branch = main.nextElementSibling;
                  (
                    branch?.querySelector<HTMLButtonElement>('button[aria-pressed="true"]') ??
                    branch?.querySelector("button")
                  )?.focus();
                });
              } else if (
                current === family &&
                (e.key === "Escape" ||
                  (e.key === "ArrowLeft" && !(e.target instanceof HTMLInputElement)))
              ) {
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
              className={cn(row, "px-3.5", current === family && "bg-menu-hover")}
              disabled={off}
              aria-haspopup="menu"
              aria-expanded={current === family}
              onClick={() => setCurrent(family)}
            >
              <LineSample family={family} />
              {label}
              <svg aria-hidden className="ml-auto fill-current opacity-70" width="6" height="8">
                <path d="M1 1v6l4-3z" />
              </svg>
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
  onColor: (color: string | null, tone?: FillTone) => void;
  onMore: () => void;
}) {
  const { t } = useTranslation();
  const { theme, themeColors, openStyleTab } = useEditorActions();
  const close = useCloseRibbonMenu();
  const line = kind === "line";
  const disabled = line ? !selection.caps.line : !selection.caps.fill;
  const current = line
    ? selection.stroke.width
      ? selection.stroke.color
      : null
    : selection.fill.color;
  return (
    <PaletteGrid
      themeColors={theme === null ? [] : themeColors}
      line={line}
      current={current}
      disabled={disabled}
      onColor={(color, tone) => {
        onColor(color, tone);
        close();
      }}
      onMore={() => {
        close();
        onMore();
      }}
    >
      <button
        role="menuitem"
        type="button"
        className={cn(row, line && "px-3.5")}
        onClick={() => {
          onColor(null);
          close();
        }}
      >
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
    </PaletteGrid>
  );
}
