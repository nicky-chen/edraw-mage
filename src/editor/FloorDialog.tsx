import { useState, useMemo, useEffect } from "react";
import { useTranslation } from "react-i18next";
import { Modal } from "@/components/ui/Modal";
import { Button } from "@/components/ui/button";
import { smartPreview } from "@/lib/ipc";
import type { FloorPlan } from "@/lib/types/bindings/FloorPlan";
import type { RenderItem } from "@/lib/types/bindings/RenderItem";
import type { Point } from "@/lib/types/bindings/Point";
import type { ArrangeAction } from "@/lib/types/bindings/ArrangeAction";
import type { PagePreview } from "@/lib/types/bindings/PagePreview";
import { PreviewPaper } from "./PagePreviewStrip";

type Action = Extract<ArrangeAction, { kind: "floor" }>;
export function FloorDialog({
  item,
  center,
  pageScale,
  apply,
  close,
}: {
  item?: RenderItem;
  center: Point;
  pageScale: number;
  apply: (action: Action) => Promise<boolean>;
  close: () => void;
}) {
  const { t } = useTranslation();
  const [draft, set] = useState<FloorPlan>(
    () =>
      item?.floor ?? {
        width: 6000,
        height: 4000,
        thickness: 200,
        door: 900,
        window: 1800,
        right_hinge: false,
        scale: pageScale >= 5 && pageScale <= 300 ? pageScale : 50,
        precision: 2,
        unit: "m",
        marks: "both",
        area: true,
      },
  );
  const id = item?.floor ? item.id : null;
  const { x, y } = center;
  const action = useMemo<Action>(
    () => ({ kind: "floor", id, data: draft, at: { x, y } }),
    [id, draft, x, y],
  );
  const [pending, wait] = useState(false);
  const [failed, fail] = useState(false);
  const [preview, show] = useState<{ action: Action; page: PagePreview | null }>();
  useEffect(() => {
    let active = true;
    const timer = setTimeout(() => {
      void smartPreview(action).then(
        (page) => {
          if (active) show({ action, page });
        },
        () => {
          if (active) show({ action, page: null });
        },
      );
    }, 120);
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [action]);
  const loading = preview?.action !== action;
  const valid = !loading && !!preview?.page;
  const edit = (patch: Partial<FloorPlan>) => {
    set({ ...draft, ...patch });
    fail(false);
  };
  const confirm = async () => {
    if (!valid || pending) return;
    wait(true);
    try {
      if (await apply(action)) {
        close();
        return;
      }
    } catch {
      /* 草稿保留供调整 */
    }
    fail(true);
    wait(false);
  };
  const control =
    "h-8 rounded-md border border-border px-2 bg-background text-sm tabular-nums focus-visible:ring-2 focus-visible:ring-ring";
  const title = t(id ? "floorPlan.edit" : "floorPlan.insert");
  return (
    <Modal
      title={title}
      onClose={() => {
        if (!pending) close();
      }}
      className="w-map-width max-h-full max-w-full text-sm"
    >
      <fieldset
        disabled={pending}
        className="flex min-h-0 min-w-0 flex-col gap-4 overflow-auto px-5 py-4"
      >
        <div className="flex gap-4">
          <div className="flex w-64 shrink-0 flex-col gap-2">
            {(["width", "height", "thickness", "door", "window", "scale"] as const).map((field) => (
              <label key={field} className="flex items-center justify-between gap-2">
                {t(`floorPlan.${field}`)}
                <input
                  className={control + " w-28 text-right"}
                  type="number"
                  step={field === "scale" ? 1 : "any"}
                  min={field === "door" || field === "window" ? 0 : 1}
                  value={Number.isFinite(draft[field]) ? draft[field] : ""}
                  onChange={(e) => edit({ [field]: e.target.valueAsNumber })}
                />
              </label>
            ))}
            <label className="flex items-center justify-between">
              {t("floorPlan.unit")}
              <select
                className={control + " w-28"}
                value={draft.unit}
                onChange={(e) => edit({ unit: e.target.value as FloorPlan["unit"] })}
              >
                {["mm", "cm", "m", "ft", "in"].map((unit) => (
                  <option key={unit}>{unit}</option>
                ))}
              </select>
            </label>
            <label className="flex items-center justify-between">
              {t("floorPlan.precision")}
              <select
                className={control + " w-28"}
                value={draft.precision}
                onChange={(e) => edit({ precision: Number(e.target.value) })}
              >
                {[0, 1, 2, 3, 4].map((n) => (
                  <option key={n}>{n}</option>
                ))}
              </select>
            </label>
            <label className="flex items-center justify-between">
              {t("floorPlan.marks")}
              <select
                className={control}
                value={draft.marks}
                onChange={(e) => edit({ marks: e.target.value as FloorPlan["marks"] })}
              >
                {["both", "outer", "inner", "none"].map((v) => (
                  <option key={v} value={v}>
                    {t(`floorPlan.${v}`)}
                  </option>
                ))}
              </select>
            </label>
            <label className="flex gap-2 items-center">
              <input
                type="checkbox"
                checked={draft.area}
                onChange={(e) => edit({ area: e.target.checked })}
              />
              {t("floorPlan.area")}
            </label>
            <label className="flex gap-2 items-center">
              <input
                disabled={!draft.door}
                type="checkbox"
                checked={draft.right_hinge}
                onChange={(e) => edit({ right_hinge: e.target.checked })}
              />
              {t("floorPlan.right")}
            </label>
          </div>
          <div className="flex flex-1 min-w-0 flex-col gap-3 text-xs text-muted-foreground">
            <div
              aria-busy={loading}
              className="flex min-h-0 h-72 items-center justify-center rounded-md border bg-background p-3"
            >
              {preview?.page ? (
                <PreviewPaper page={preview.page} />
              ) : loading ? (
                t("formula.loading")
              ) : null}
            </div>
            <p>{t("floorPlan.hint")}</p>
            <p>{t("floorPlan.note")}</p>
          </div>
        </div>
        <div className="flex items-center justify-end gap-2">
          {(failed || (!loading && !valid)) && (
            <p role="alert" className="mr-auto text-xs text-muted-foreground">
              {t("floorPlan.failed")}
            </p>
          )}
          <Button size="sm" variant="secondary" onClick={close}>
            {t("common.cancel")}
          </Button>
          <Button size="sm" disabled={!valid} onClick={() => void confirm()}>
            {t(id ? "common.confirm" : "maps.insert")}
          </Button>
        </div>
      </fieldset>
    </Modal>
  );
}
