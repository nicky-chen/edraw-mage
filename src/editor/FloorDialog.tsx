import { useState, useMemo } from "react";
import { useTranslation } from "react-i18next";
import { Modal } from "@/components/ui/Modal";
import { Button } from "@/components/ui/button";
import { useDrawingPreview } from "./useDrawingPreview";
import type { FloorPlan } from "@/lib/types/bindings/FloorPlan";
import type { RenderItem } from "@/lib/types/bindings/RenderItem";
import type { Point } from "@/lib/types/bindings/Point";
import type { ArrangeAction } from "@/lib/types/bindings/ArrangeAction";

import { PreviewPaper } from "@/rendering/PreviewPaper";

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
  const [all, setAll] = useState(false);
  const wall = !!draft.wall_only;
  const action = useMemo<Action>(
    () => ({ kind: "floor", id, all, data: draft, at: { x, y } }),
    [id, draft, x, y, all],
  );
  const { pending, failed, fail, loading, valid, preview, confirm } = useDrawingPreview(
    action,
    apply,
    close,
  );
  const edit = (patch: Partial<FloorPlan>) => {
    set({ ...draft, ...patch });
    fail(false);
  };
  const measured = preview?.page?.items.find((part) => !id || part.id === id);
  const control =
    "h-8 rounded-md border border-border px-2 bg-background text-sm tabular-nums focus-visible:ring-2 focus-visible:ring-ring";
  const title = t(id ? (wall ? "floorPlan.editWall" : "floorPlan.edit") : "floorPlan.insert");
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
            {!id && (
              <label className="flex items-center gap-2">
                <input
                  type="checkbox"
                  checked={wall}
                  onChange={(e) =>
                    edit({
                      wall_only: e.target.checked,
                      marks: draft.marks === "none" ? "none" : "both",
                    })
                  }
                />
                {t("floorPlan.wall")}
              </label>
            )}
            {(["width", "height", "thickness", "door", "window", "scale"] as const)
              .filter((field) => !wall || ["width", "thickness", "scale"].includes(field))
              .map((field) => (
                <label key={field} className="flex items-center justify-between gap-2">
                  {wall && field === "width" ? t("floorPlan.length") : t(`floorPlan.${field}`)}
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
                {(wall ? ["both", "none"] : ["both", "outer", "inner", "none"]).map((v) => (
                  <option key={v} value={v}>
                    {t(`floorPlan.${v}`)}
                  </option>
                ))}
              </select>
            </label>
            {!wall && (
              <>
                {" "}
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
              </>
            )}
            {id && (
              <label className="flex gap-2 items-center">
                <input
                  type="checkbox"
                  checked={all}
                  onChange={(e) => {
                    setAll(e.target.checked);
                    fail(false);
                  }}
                />
                {t("floorPlan.applyAll")}
              </label>
            )}
          </div>
          <div className="flex flex-1 min-w-0 flex-col gap-3 text-xs text-muted-foreground">
            <div
              aria-busy={loading}
              className="flex min-h-0 h-56 items-center justify-center rounded-md border bg-background p-3"
            >
              {preview?.page ? (
                <PreviewPaper page={preview.page} />
              ) : loading ? (
                t("formula.loading")
              ) : null}
            </div>
            <output
              aria-live="polite"
              className="min-h-5 flex flex-wrap items-center gap-x-3 text-sm font-medium tabular-nums text-foreground"
            >
              {valid &&
                measured?.text.map((line, index) => (
                  <span className="truncate" key={index}>
                    {line.content}
                  </span>
                ))}
            </output>
            {wall ? (
              <p>{t("floorPlan.wallHint")}</p>
            ) : (
              <>
                <p>{t("floorPlan.hint")}</p>
                {(["door", "window"] as const).map((kind) => {
                  const door = kind === "door";
                  const side = door ? "door_side" : "window_side";
                  const offset = door ? "door_offset" : "window_offset";
                  return (
                    <div className="flex gap-2 text-foreground" key={kind}>
                      <label className="flex flex-1 min-w-0 flex-col gap-1">
                        {t(door ? "floorPlan.doorSide" : "floorPlan.windowSide")}
                        <select
                          disabled={!draft[kind]}
                          className={control}
                          value={draft[side] ?? (door ? "bottom" : "top")}
                          onChange={(e) => edit({ [side]: e.target.value })}
                        >
                          {["top", "right", "bottom", "left"].map((key) => (
                            <option key={key} value={key}>
                              {t(key === "right" ? "floorPlan.rightWall" : `floorPlan.${key}`)}
                            </option>
                          ))}
                        </select>
                      </label>
                      <label className="flex flex-1 min-w-0 flex-col gap-1">
                        {t(door ? "floorPlan.doorOffset" : "floorPlan.windowOffset")}
                        <input
                          className={control + " min-w-0"}
                          type="number"
                          min={0}
                          max={100}
                          step={1}
                          disabled={!draft[kind]}
                          value={
                            draft[offset] === -1
                              ? ""
                              : (draft[offset] ?? (door ? (draft.right_hinge ? 85 : 15) : 50))
                          }
                          onChange={(e) =>
                            edit({ [offset]: e.target.value === "" ? -1 : e.target.valueAsNumber })
                          }
                        />
                      </label>
                    </div>
                  );
                })}
                <p>{t("floorPlan.moveHint")}</p>
                <p>{t("floorPlan.note")}</p>
              </>
            )}
          </div>
        </div>
        <div className="flex items-center justify-end gap-2">
          {(failed || (!loading && !valid)) && (
            <p role="alert" className="mr-auto text-xs text-muted-foreground">
              {t("floorPlan.check")}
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
