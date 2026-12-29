import { useState, useMemo } from "react";
import { useTranslation } from "react-i18next";
import { Modal } from "@/components/ui/Modal";
import { Button } from "@/components/ui/button";
import { useDrawingPreview } from "./useDrawingPreview";
import type { PrecisionDraw } from "@/lib/types/bindings/PrecisionDraw";
import type { PrecisionTool } from "@/lib/types/bindings/PrecisionTool";
import type { Point } from "@/lib/types/bindings/Point";
import type { ArrangeAction } from "@/lib/types/bindings/ArrangeAction";

import { PreviewPaper } from "@/rendering/PreviewPaper";

type Action = Extract<ArrangeAction, { kind: "precision" }>;
export function PrecisionDialog({
  tool,
  center,
  apply,
  close,
}: {
  tool: PrecisionTool;
  center: Point;
  apply: (action: Action) => Promise<boolean>;
  close: () => void;
}) {
  const { t } = useTranslation();
  const arc = tool === "quarter_arc",
    star = tool === "star5",
    spiral = tool === "spiral",
    poly = tool === "pentagon",
    line = tool === "line",
    rounded = tool === "rounded_rectangle";
  const [draft, set] = useState<PrecisionDraw>(() => ({
    tool,
    width: 120,
    height: 80,
    radius: rounded ? 12 : 60,
    inner: spiral ? 0 : 28,
    count: spiral ? 3 : 5,
    angle: arc ? 90 : 0,
    clockwise: true,
    closed: false,
  }));
  const [relative, toggle] = useState(false);
  const [ratio, setRatio] = useState({ inset: 50, decay: 25, quarters: 12 });
  const { x, y } = center;
  const action = useMemo<Action>(() => {
    // 未显示的输入可能尚未填完，不把它的空值传给引擎。
    const data = !relative
      ? draft
      : star
        ? { ...draft, inner: 0, inset_percent: ratio.inset }
        : { ...draft, inner: 0, count: 1, decay_percent: ratio.decay, quarters: ratio.quarters };
    return { kind: "precision", data, at: { x, y } };
  }, [draft, x, y, relative, ratio, star]);
  const { pending, failed, fail, loading, valid, preview, confirm } = useDrawingPreview(
    action,
    apply,
    close,
  );
  const edit = (patch: Partial<PrecisionDraw>) => {
    set({ ...draft, ...patch });
    fail(false);
  };
  const title = t("precisionDraw.title") + " · " + t(line ? "ribbon.tools.line" : "shape." + tool);
  const field = (
    key: "width" | "height" | "radius" | "inner" | "count" | "angle" | keyof typeof ratio,
    name: string,
    min: number,
    max: number,
  ) => {
    const extra = key === "inset" || key === "decay" || key === "quarters";
    const value = extra ? ratio[key] : draft[key];
    return (
      <label className="flex items-center justify-between gap-2">
        {name}
        <input
          type="number"
          min={min}
          max={max}
          step={key === "count" || key === "quarters" ? 1 : "any"}
          value={Number.isFinite(value) ? value : ""}
          onChange={(e) => {
            if (extra) {
              setRatio({ ...ratio, [key]: e.target.valueAsNumber });
              fail(false);
            } else edit({ [key]: e.target.valueAsNumber });
          }}
          className="h-8 w-28 rounded-md border border-border px-2 bg-background text-right tabular-nums focus-visible:ring-2 focus-visible:ring-ring"
        />
      </label>
    );
  };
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
        <div className="flex gap-5">
          <div className="flex w-64 shrink-0 flex-col gap-3">
            {!poly &&
              !star &&
              !spiral &&
              field(
                "width",
                t(line ? "precisionDraw.length" : arc ? "precisionDraw.x" : "common.width"),
                1,
                10000,
              )}
            {!poly &&
              !star &&
              !spiral &&
              !line &&
              field("height", t(arc ? "precisionDraw.y" : "common.height"), 1, 10000)}
            {(rounded || poly || star || spiral) &&
              field("radius", t("precisionDraw.radius"), rounded ? 0.1 : 1, 10000)}
            {(star || spiral) && (
              <label className="flex gap-2 items-center">
                <input
                  type="checkbox"
                  checked={relative}
                  onChange={(e) => {
                    toggle(e.target.checked);
                    fail(false);
                  }}
                />
                {t(star ? "precisionDraw.relative" : "precisionDraw.taper")}
              </label>
            )}
            {relative &&
              (star ? (
                field("inset", t("precisionDraw.inset"), 0.1, 99)
              ) : (
                <>
                  {field("decay", t("precisionDraw.decay"), 0.1, 99)}
                  {field("quarters", t("precisionDraw.quarters"), 1, 128)}
                </>
              ))}
            {!relative &&
              (star || spiral) &&
              field("inner", t("precisionDraw.inner"), spiral ? 0 : 0.1, 10000)}
            {(star || poly || (spiral && !relative)) &&
              field(
                "count",
                t(
                  spiral
                    ? "precisionDraw.turns"
                    : star
                      ? "precisionDraw.tips"
                      : "precisionDraw.edges",
                ),
                spiral ? 1 : 3,
                spiral ? 32 : 128,
              )}
            {field(
              "angle",
              t(
                arc
                  ? "precisionDraw.sweep"
                  : star || spiral || poly
                    ? "precisionDraw.start"
                    : "precisionDraw.angle",
              ),
              arc ? 1 : -1000000,
              arc ? 360 : 1000000,
            )}
            {(spiral || arc) && (
              <label className="flex gap-2 items-center">
                <input
                  type="checkbox"
                  checked={draft.clockwise}
                  onChange={(e) => edit({ clockwise: e.target.checked })}
                />
                {t("precisionDraw.clockwise")}
              </label>
            )}
            {arc && (
              <label className="flex gap-2 items-center">
                <input
                  type="checkbox"
                  checked={draft.closed}
                  onChange={(e) => edit({ closed: e.target.checked })}
                />
                {t("precisionDraw.closed")}
              </label>
            )}
            <p className="text-xs text-muted-foreground">{t("precisionDraw.note")}</p>
          </div>
          <div
            aria-busy={loading}
            className="flex min-w-0 flex-1 h-64 items-center justify-center rounded-md border bg-background p-4"
          >
            {preview?.page ? (
              <PreviewPaper page={preview.page} />
            ) : loading ? (
              t("formula.loading")
            ) : null}
          </div>
        </div>
        <div className="flex items-center justify-end gap-2">
          {(failed || (!loading && !valid)) && (
            <p role="alert" className="mr-auto text-xs text-muted-foreground">
              {t("precisionDraw.invalid")}
            </p>
          )}
          <Button size="sm" variant="secondary" onClick={close}>
            {t("common.cancel")}
          </Button>
          <Button size="sm" disabled={!valid} onClick={() => void confirm()}>
            {t("maps.insert")}
          </Button>
        </div>
      </fieldset>
    </Modal>
  );
}
