import { CornerDownRight, GitBranch, Minus, PenTool, Spline, Waypoints } from "lucide-react";
import { styleSelection } from "@/lib/styleSelection";
import { trackBranchExit } from "./branchHover";
import { RibbonBranch } from "./RibbonBranch";
import type { FillTone } from "@/lib/types/bindings/FillTone";
import { useState, useRef, useEffect, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { WidthGlyph, DashGlyph, ArrowGlyph, ArrowSizePicker } from "@/components/StyleControls";
import { NumberField } from "@/components/ui/NumberField";
import {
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

import { PaletteGrid, paletteRow as row } from "@/components/PaletteGrid";

type Family = "width" | "dash" | "arrows" | "route";
const routes = [
  ["straight", Minus], ["curved", Spline], ["orthogonal", CornerDownRight],
  ["freehand", Waypoints], ["bezier", PenTool],
] as const;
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
  const { stroke, sel, patchStroke } = selection;
  const { mixed, arrows, connectorKind, avoid } = styleSelection(sel);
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
    <>
      {family === "route" && (
        <>
          {routes.map(([kind, Icon]) =>
            option(t(`ribbon.lineTypes.${kind}`), <Icon size={16} />, connectorKind === kind,
              () => setStyle(styleChange({ connector_kind: kind }))),
          )}
          <button
            type="button"
            role="menuitemcheckbox"
            aria-checked={avoid ?? "mixed"}
            className={cn(row, "border-t", avoid && "text-primary")}
            onClick={() => {
              setStyle(styleChange({ avoid: avoid !== true }));
              dismiss();
              close();
            }}
          >
            <GitBranch size={16} />
            {t("ribbon.tools.avoid")}
            <span className="ml-auto" aria-hidden>{avoid === null ? "−" : avoid ? "✓" : ""}</span>
          </button>
        </>
      )}
      {family === "width" && (
        <>
          {LINE_WIDTHS.map((width) =>
            option(width + " pt", <WidthGlyph width={width} />, !mixed.width && stroke.width === width, () =>
              patchStroke({ width }),
            ),
          )}
          <NumberField
            label={t("ribbon.style.widthCustom")}
            value={stroke.width ?? 1}
            mixed={mixed.width}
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
            !mixed.dash && stroke.dash === value,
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
                  arrows?.[end] === value,
                  () => setStyle(styleChange({ [field]: value })),
                ),
              )}
            </div>
          );
        })}
      {family === "arrows" && (
        <div className="px-1 pb-1">
          <p className="px-1 py-1 text-tertiary">{t("ribbon.style.arrowSize")}</p>
          <ArrowSizePicker
            value={null} scales={arrows?.scales}
            onPick={patch => {
              patchStroke(patch);
              dismiss();
              close();
            }}
          />
        </div>
      )}
    </>
  );
}

function LineSample({ family }: { family: Family }) {
  if (family === "route") return <CornerDownRight size={16} />;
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
  const leave = useRef<(() => void) | undefined>(undefined);
  const cancelLeave = () => leave.current?.();
  useEffect(() => () => leave.current?.(), []);
  const groups = [
    ["width", t("ribbon.style.width")],
    ["dash", t("ribbon.style.dash")],
    ["arrows", t("color.arrows")],
    ["route", t("panel.lineKind")],
  ] as const;
  return (
    <div
      className="mb-0.5 mt-1 border-t border-border pt-1"
      onMouseEnter={cancelLeave}
      onMouseLeave={(event) => {
        cancelLeave();
        leave.current = trackBranchExit(event.currentTarget, event, () => setCurrent(null));
      }}
    >
      {groups.map(([family, label]) => {
        if (family === "route" && !selection.sel.connectorCount) return null;
        const off = (family === "arrows" || family === "route") && !styleSelection(selection.sel).canStyleConnector;
        return (
          <RibbonBranch
            key={family}
            label={label}
            disabled={off}
            opened={current === family}
            show={() => setCurrent(family)}
            dismiss={() => setCurrent((open) => (off || open === family ? null : open))}
            cancelLeave={cancelLeave}
            icon={<LineSample family={family} />}
            rowClass={cn(row, "px-3.5")}
            popupClass="w-48 p-1"
          >
            <Cascade family={family} selection={selection} dismiss={() => setCurrent(null)} />
          </RibbonBranch>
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
  const { lineColor, fillColor } = styleSelection(selection.sel);
  const current = line ? lineColor : fillColor;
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
