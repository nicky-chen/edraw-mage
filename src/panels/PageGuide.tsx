import { useState } from "react";
import type { TFunction } from "i18next";
import { useTranslation } from "react-i18next";
import { useEditorActions } from "@/lib/editorActions";

const topics = ["manage", "layout", "view", "layers", "watermark"] as const;
type Topic = (typeof topics)[number];

function matching(t: TFunction, needle: string) {
  return topics.filter((id) =>
    [t(`guide.pages.${id}.title`), t(`guide.pages.${id}.tip`)].some((s) =>
      s.toLowerCase().includes(needle),
    ),
  );
}

export function matchesPageGuide(t: TFunction, needle: string) {
  return (
    t("ribbon.groups.pageSetup").toLowerCase().includes(needle) || matching(t, needle).length > 0
  );
}

export function PageGuide({ needle }: { needle: string }) {
  const { t } = useTranslation();
  const actions = useEditorActions();
  const [open, setOpen] = useState<Topic>();
  const rows = matching(t, needle);
  const commands = {
    manage: [t("ribbon.pagePreview"), actions.togglePagePreview],
    layout: [t("tabs.design"), () => actions.selectRibbonTab("design")],
    view: [t("ribbon.view.gridAndMargins"), actions.openGridSetup],
    layers: [t("ribbon.layers"), actions.openLayers],
    watermark: [t("ribbon.watermarkMenu.options"), actions.openWatermark],
  } as const;
  if (!rows.length)
    return <p className="mt-3 text-muted-foreground">{t("panel.noResults", { query: needle })}</p>;
  return (
    <ul className="mt-3 text-menu">
      {rows.map((id) => {
        const [label, run] = commands[id];
        return (
          <li key={id}>
            <button
              type="button"
              aria-expanded={open === id}
              className="flex h-8 w-full items-center gap-1.5 rounded-sm pl-0.5 text-left hover:bg-secondary hover:text-primary"
              onClick={() => setOpen(open === id ? undefined : id)}
            >
              <span className="h-1 w-1 shrink-0 rounded-full bg-foreground" />
              {t(`guide.pages.${id}.title`)}
            </button>
            {open === id && (
              <div className="ml-3 py-1 leading-5">
                <p>{t(`guide.pages.${id}.tip`)}</p>
                <button
                  type="button"
                  disabled={!actions.scene}
                  aria-pressed={id === "manage" ? actions.pagePreview : undefined}
                  className="mt-1 min-h-6 text-primary hover:underline disabled:text-disabled"
                  onClick={run}
                >
                  {label}
                </button>
              </div>
            )}
          </li>
        );
      })}
    </ul>
  );
}
