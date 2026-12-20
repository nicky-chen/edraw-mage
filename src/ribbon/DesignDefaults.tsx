import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Search } from "lucide-react";
import { useEditorActions } from "@/lib/editorActions";
import { dashArray, LINE_DASHES } from "@/lib/styleOptions";
import type { DefaultConnectorSettings } from "@/lib/types/bindings/DefaultConnectorSettings";
import type { StyleDefaultRequest } from "@/lib/types/bindings/StyleDefaultRequest";
import { cn } from "@/lib/utils";
import { RibbonMenu, useCloseRibbonMenu } from "./RibbonMenu";

const lines: DefaultConnectorSettings[] = (["orthogonal", "straight", "curved"] as const).flatMap(
  (kind): DefaultConnectorSettings[] => [
    { kind, width: 1, dash: "solid", end_arrow: "triangle" },
    { kind, width: 1, dash: "solid", end_arrow: "none" },
    { kind, width: 1.5, dash: "dash", end_arrow: "open" },
    { kind, width: 2, dash: "solid", end_arrow: "triangle" },
  ],
);

function LinePreview({ line }: { line: DefaultConnectorSettings }) {
  const path =
    line.kind === "straight"
      ? "M4 15H90"
      : line.kind === "orthogonal"
        ? "M4 24H46V6H90"
        : "M4 24C52 24 44 6 90 6";
  return (
    <svg
      width="96"
      height="30"
      viewBox="0 0 96 30"
      aria-hidden
      fill="none"
      stroke="currentColor"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path
        d={path}
        strokeWidth={line.width}
        strokeDasharray={dashArray(line.dash, line.width) ?? undefined}
      />
      {line.end_arrow !== "none" && (
        <path
          transform={line.kind === "straight" ? "translate(90 15)" : "translate(90 6)"}
          d={line.end_arrow === "triangle" ? "M-7 -3.5 1 0 -7 3.5Z" : "M-6 -4 1 0 -6 4"}
          fill={line.end_arrow === "triangle" ? "currentColor" : "none"}
          strokeWidth={line.width}
        />
      )}
    </svg>
  );
}

function useSaveDefault() {
  const { saveStyleDefault } = useEditorActions();
  const close = useCloseRibbonMenu();
  const [busy, setBusy] = useState(false);
  const pick = async (req: StyleDefaultRequest) => {
    if (busy) return;
    setBusy(true);
    try {
      if (await saveStyleDefault(req)) close();
    } finally {
      setBusy(false);
    }
  };
  return { busy, pick };
}

function ConnectorChoices() {
  const { t } = useTranslation();
  const current = useEditorActions().scene?.connector_defaults;
  const { pick, busy } = useSaveDefault();
  return (
    <>
      <p className="px-2.5 py-2 text-tertiary">{t("ribbon.defaults.futureLines")}</p>
      <div
        className="grid grid-cols-2 gap-1 px-1.5 pb-2"
        aria-busy={busy}
        onKeyDown={(event) => {
          const cells = Array.from(event.currentTarget.querySelectorAll("button"));
          const i = cells.indexOf(event.target as HTMLButtonElement);
          const delta = (
            { ArrowRight: 1, ArrowLeft: -1, ArrowDown: 2, ArrowUp: -2 } as Record<string, number>
          )[event.key];
          if (!delta || i < 0) return;
          event.preventDefault();
          event.stopPropagation();
          cells[(i + delta + cells.length) % cells.length].focus();
        }}
      >
        {lines.map((style) => {
          const dash = LINE_DASHES.find((item) => item.value === style.dash)!;
          const name = t("ribbon.defaults.choice", {
            kind: t(`panel.option.connectorKind.${style.kind}`),
            width: style.width,
            dash: t(`panel.option.dash${dash.id}`),
            arrow: t(`panel.option.arrow.${style.end_arrow}`),
          });
          const selected =
            current?.kind === style.kind &&
            current.width === style.width &&
            current.dash === style.dash &&
            current.end_arrow === style.end_arrow;
          return (
            <button
              key={name}
              type="button"
              role="menuitemradio"
              aria-checked={selected}
              title={name}
              aria-label={name}
              aria-disabled={busy}
              className={cn(
                "flex h-11 items-center justify-center rounded-md border border-transparent hover:bg-menu-hover focus-visible:bg-menu-hover",
                selected && "border-primary bg-accent text-primary",
              )}
              onClick={() => void pick({ kind: "connector", style })}
            >
              <LinePreview line={style} />
            </button>
          );
        })}
      </div>
    </>
  );
}

function FontChoices() {
  const { t } = useTranslation();
  const { scene, fonts } = useEditorActions();
  const { pick, busy } = useSaveDefault();
  const [query, setQuery] = useState("");
  const current = scene?.text_defaults?.font_family;
  const choices = Array.from(new Set(current ? [current, ...fonts] : fonts)).filter((name) =>
    name.toLowerCase().includes(query.trim().toLowerCase()),
  );
  return (
    <>
      <p className="px-2.5 py-2 text-tertiary">{t("ribbon.defaults.futureText")}</p>
      <label className="mx-2 flex h-7 items-center gap-1 rounded-sm border border-border px-1.5 focus-within:border-primary">
        <Search size={14} className="text-tertiary" />
        <input
          data-autofocus=""
          type="search"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          className="min-w-0 flex-1 bg-transparent outline-none"
          aria-label={t("ribbon.font.search")}
          placeholder={t("ribbon.font.search")}
          onKeyDown={(e) => {
            if (e.nativeEvent.isComposing || e.keyCode === 229 || !choices.length) return;
            if (e.key === "Enter") {
              e.preventDefault();
              void pick({ kind: "font", family: choices[0] });
            } else if (e.key === "ArrowDown" || e.key === "ArrowUp") {
              e.preventDefault();
              const options = e.currentTarget
                .closest('[role="menu"]')
                ?.querySelectorAll<HTMLButtonElement>('[role="menuitemradio"]');
              options?.[e.key === "ArrowDown" ? 0 : options.length - 1]?.focus();
            }
          }}
        />
      </label>
      <div className="my-1 max-h-80 overflow-y-auto px-1" aria-busy={busy}>
        {choices.map((family) => (
          <button
            key={family}
            title={family}
            type="button"
            role="menuitemradio"
            aria-label={family}
            aria-checked={family === current}
            aria-disabled={busy}
            className={cn(
              "flex h-10 w-full items-center justify-between gap-1 rounded-sm px-2 text-left hover:bg-menu-hover focus-visible:bg-menu-hover",
              family === current && "bg-accent text-primary",
            )}
            onClick={() => void pick({ kind: "font", family })}
          >
            <span className="truncate">{family}</span>
            <span className="shrink-0 text-base" style={{ fontFamily: JSON.stringify(family) }}>
              {t("ribbon.defaults.sample")}
            </span>
          </button>
        ))}
        {!choices.length && (
          <p className="px-2 py-3 text-tertiary">{t("ribbon.font.noMatch", { query })}</p>
        )}
      </div>
    </>
  );
}

export function DesignDefaults() {
  const { t } = useTranslation();
  const { loadFonts } = useEditorActions();
  return (
    <>
      <RibbonMenu
        label={t("ribbon.connectorStyle")}
        icon="connectorStyle"
        pinTitle={t("ribbon.defaults.connector")}
        popupClassName="!w-gallery py-1 text-menu"
      >
        <ConnectorChoices />
      </RibbonMenu>
      <RibbonMenu
        label={t("ribbon.textStyle")}
        icon="textStyle"
        pinTitle={t("ribbon.defaults.font")}
        popupClassName="!w-gallery py-1 text-menu"
        onOpen={loadFonts}
      >
        <FontChoices />
      </RibbonMenu>
    </>
  );
}
