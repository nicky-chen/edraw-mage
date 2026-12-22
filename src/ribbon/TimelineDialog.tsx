import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Modal } from "@/components/ui/Modal";
import { Button } from "@/components/ui/button";
import { useEditorActions } from "@/lib/editorActions";
import { templateCatalog } from "@/lib/ipc";
import { timelineTemplates } from "@/lib/timeline";
import type { TemplateSummary } from "@/lib/types/bindings/TemplateSummary";
import { cn } from "@/lib/utils";

export function TimelineDialog({ close }: { close: () => void }) {
  const [attempt, retry] = useState(0);
  return <TimelinePicker key={attempt} close={close} retry={() => retry((n) => n + 1)} />;
}

function TimelinePicker({ close, retry }: { close: () => void; retry: () => void }) {
  const { t } = useTranslation();
  const actions = useEditorActions();
  const [templates, setTemplates] = useState<TemplateSummary[]>([]);
  const [selected, select] = useState("");
  const [count, setCount] = useState<string | null>(null);
  const valid = count === null || (Number.isInteger(Number(count)) && Number(count) >= 2 && Number(count) <= 64);
  const [related, setRelated] = useState(true);
  const [error, setError] = useState(false);
  const initialFocus = useRef(document.activeElement);
  useEffect(() => {
    const anchor = initialFocus.current;
    return () => {
      if (anchor instanceof HTMLElement && anchor.isConnected) anchor.focus();
    };
  }, []);
  useEffect(() => {
    let live = true;
    void templateCatalog({ zoom: 1 })
      .then((catalog) => {
        if (!live) return;
        const items = timelineTemplates(catalog.categories);
        if (!items.length) return setError(true);
        setTemplates(items);
        select(items[0].id);
      })
      .catch(() => {
        if (live) setError(true);
      });
    return () => {
      live = false;
    };
  }, []);

  function insert(id: string) {
    if (!id || !valid) return;
    if (count === null) actions.insertTemplate(id);
    else actions.insertTemplate(id, undefined, undefined, Number(count));
    if (related) actions.openMaterials("timeline");
    close();
  }
  return (
    <Modal
      title={t("timeline.title")}
      centeredTitle
      onClose={close}
      className="h-timeline-height max-h-full w-timeline-width max-w-full overflow-hidden"
    >
      <form
        className="flex min-h-0 flex-1 flex-col"
        onSubmit={(e) => {
          e.preventDefault();
          insert(selected);
        }}
      >
        <div
          className="min-h-0 flex-1 overflow-y-auto px-6 pt-2"
          role="radiogroup"
          aria-label={t("ribbon.timeline")}
        >
          {error ? (
            <button type="button" onClick={retry} className="text-primary">
              {t("start.retry")}
            </button>
          ) : !templates.length ? (
            <p role="status">{t("rail.loading")}</p>
          ) : (
            (["h", "v"] as const).map((axis) => (
              <section key={axis} className="mb-4">
                <h3 className="mb-3 text-sm font-medium leading-5">{axis === "h" ? t("timeline.h") : t("timeline.v")}</h3>
                <div className="grid grid-cols-2 gap-4">
                  {templates
                    .filter((item) => item.id.startsWith("timeline_" + axis + "_"))
                    .map((item) => {
                      const label = t("template." + item.id);
                      return (
                        <label
                          key={item.id}
                          title={label}
                          onDoubleClick={(e) => {
                            e.preventDefault();
                            insert(item.id);
                          }}
                          className={cn(
                            "relative flex h-timeline-card cursor-pointer items-center justify-center rounded-md border p-1 hover:border-primary focus-within:ring-1 focus-within:ring-primary",
                            selected === item.id ? "border-primary" : "border-border",
                          )}
                        >
                          <input
                            autoFocus={item === templates[0]}
                            type="radio"
                            className="absolute inset-0 cursor-pointer opacity-0"
                            name="timeline"
                            aria-label={label}
                            checked={selected === item.id}
                            onChange={() => select(item.id)}
                            onKeyDown={(e) => {
                              if (e.key === "Enter") {
                                e.preventDefault();
                                insert(item.id);
                              }
                            }}
                          />
                          <svg
                            aria-hidden="true"
                            className="h-full w-full"
                            viewBox={["0 0", item.width, item.height].join(" ")}
                            dangerouslySetInnerHTML={{ __html: item.thumbnail }}
                          />
                        </label>
                      );
                    })}
                </div>
              </section>
            ))
          )}
        </div>
        <div className="flex shrink-0 flex-wrap items-center gap-3 px-6 pb-5 pt-3 text-xs">
          <label className="flex items-center gap-1">
            {t("timeline.count")}
            <input
              type="number"
              className="h-7 w-14 rounded border border-input bg-background px-1 focus:border-primary aria-invalid:border-destructive"
              min={2}
              max={64}
              required
              aria-invalid={!valid}
              value={count ?? (selected.startsWith("timeline_v_") ? 3 : 5)}
              onChange={e => setCount(e.target.value)}
            />
          </label>
          <label className="mr-auto flex items-center gap-2">
            <input
              type="checkbox"
              checked={related}
              onChange={(e) => setRelated(e.target.checked)}
              className="accent-primary"
            />
            {t("timeline.library")}
          </label>
          <Button type="submit" size="sm" className="w-selection-action" disabled={!selected || !valid}>
            {t("common.confirm")}
          </Button>
          <Button
            type="button"
            size="sm"
            className="w-selection-action"
            variant="secondary"
            onClick={close}
          >
            {t("common.cancel")}
          </Button>
        </div>
      </form>
    </Modal>
  );
}
