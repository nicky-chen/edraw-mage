import { useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { useEditorActions } from "@/lib/editorActions";
import type { PickedImage } from "@/lib/types/bindings/PickedImage";
import { cn } from "@/lib/utils";

const kinds = ["bar", "line", "pie", "ring", "area"] as const;
export type ChartKind = (typeof kinds)[number];

export function EChartForm({
  values,
  change,
}: {
  values: string;
  change: (values: string) => void;
}) {
  const { t } = useTranslation();
  const { insertImage } = useEditorActions();
  const [type, setType] = useState<ChartKind>("bar");
  const [rendered, setRendered] = useState<{
    type: ChartKind;
    values: string;
    image: PickedImage;
  }>();
  const [error, setError] = useState(false);
  const data = useMemo(
    () =>
      values
        .trim()
        .split(/[\s,，;；]+/)
        .map(Number),
    [values],
  );
  const valid =
    data.length >= 2 &&
    data.length <= 12 &&
    data.some((v) => v > 0) &&
    data.every((v) => Number.isFinite(v) && v >= 0 && v <= 1e9);
  const image = rendered?.values === values && rendered.type === type ? rendered.image : undefined;
  useEffect(() => {
    let live = true;

    if (valid) {
      void import("./renderChart")
        .then(({ renderChart }) => {
          if (live) {
            setRendered({ type, values, image: renderChart(type, data) });
            setError(false);
          }
        })
        .catch(() => {
          if (live) setError(true);
        });
    }
    return () => {
      live = false;
    };
  }, [type, values, valid, data]);
  return (
    <div className="space-y-3">
      <div className="grid grid-cols-2 gap-1">
        {kinds.map((k) => (
          <button
            key={k}
            type="button"
            aria-pressed={k === type}
            onClick={() => setType(k)}
            className={cn(
              "rounded-md border border-border p-1.5 hover:bg-menu-hover",
              k === type && "border-primary text-primary",
            )}
          >
            {k === "bar" || k === "line" ? t("rail."+k) : t(`insertMenu.${k}`)}
          </button>
        ))}
      </div>
      <label className="block">
        {t("insertMenu.values")}
        <textarea
          rows={3}
          value={values}
          onChange={(e) => change(e.target.value)}
          aria-invalid={!valid}
          className="mt-1 w-full resize-y rounded-sm border border-input p-2"
        />
      </label>
      {!valid || error ? (
        <p role="alert">{t(error ? "insertMenu.failed" : "rail.valueHint")}</p>
      ) : image ? (
        <img className="w-full" src={image.data_url} alt={t("insertMenu.preview")} />
      ) : (
        <p role="status">{t("rail.loading")}</p>
      )}
      <button
        type="button"
        disabled={!image}
        className="w-full rounded-md bg-primary p-2 text-primary-foreground disabled:opacity-50"
        onClick={() => image && insertImage({ kind: "picked", picked: image })}
      >
        {t("insertMenu.svg")}
      </button>
    </div>
  );
}
