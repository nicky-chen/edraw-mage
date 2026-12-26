import { chartRenderer } from "@/library/chartRenderer";
import { useState, useEffect, useMemo, useRef, type Ref } from "react";
import { useTranslation } from "react-i18next";
import {
  chartValue,
  chartSeriesLabels,
  chartSettings,
  type ChartSetting,
  chartVariants,
  chartLabelKey,
  chartData,
  changeChartType,
  type ChartSpec,
  type ChartKind,
} from "@/lib/chartSpec";

function Compare({
  source,
  kind,
  slider,
}: {
  source: ChartSpec;
  kind: ChartKind;
  slider: Ref<HTMLInputElement>;
}) {
  const { t } = useTranslation();
  const data = useMemo(() => chartData(source), [source]);
  const [images, setImages] = useState<string[]>();
  const [index, choose] = useState(0);
  const [failed, fail] = useState(false);
  useEffect(() => {
    let active = true;
    const timer = window.setTimeout(() => {
      void chartRenderer()
        .then(({ renderChart }) => {
          if (!active) return;
          setImages(
            [source, changeChartType(source, kind)].map(
              (spec) => renderChart(spec, (index) => t("chartEdit.name", { index })).data_url,
            ),
          );
        })
        .catch(() => {
          if (active) fail(true);
        });
    }, 120);
    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  }, [source, kind, t]);
  if (!data || (!images && !failed)) return null;
  const labels = chartSeriesLabels(data.names, data.rows.length, (index) =>
    t("chartEdit.name", { index }),
  );
  return (
    <div
      data-chart-compare=""
      className="absolute left-0 right-0 top-full mx-auto max-h-64 max-w-full w-dialog-w overflow-auto rounded-md border bg-background p-2"
    >
      {failed ? (
        <p role="status">{t("chartEdit.invalid")}</p>
      ) : (
        <>
          <div className="grid grid-cols-2 gap-2">
            {images?.map((src, i) => (
              <figure className="text-center" key={i}>
                <img
                  src={src}
                  draggable={false}
                  className="max-h-32 w-full object-contain"
                  alt={t(chartLabelKey(i ? kind : source.kind))}
                />
                <figcaption>{t(chartLabelKey(i ? kind : source.kind))}</figcaption>
              </figure>
            ))}
          </div>
          <label className="flex items-center gap-2 p-1">
            <span className="truncate">{data.categories[index]}</span>
            <input
              ref={slider}
              type="range"
              aria-label={t("structure.comparePoint")}
              min={0}
              max={data.categories.length - 1}
              value={index}
              className="min-w-0 flex-1 accent-primary"
              onChange={(e) => choose(Number(e.target.value))}
            />
          </label>
          <div aria-live="polite" className="flex flex-wrap justify-center gap-2 tabular-nums">
            {data.rows.map((row, i) => (
              <span key={i}>
                {labels[i]} · {chartValue(source, row[index], i)}
              </span>
            ))}
          </div>
        </>
      )}
    </div>
  );
}

export function ChartVariantTools({
  spec,
  open,
}: {
  spec: ChartSpec;
  open: (s: ChartSpec, setting?: ChartSetting) => void;
}) {
  const { t } = useTranslation();
  const [hover, show] = useState<ChartKind>();
  const variants = useMemo(
    () => chartVariants(spec.kind).filter((kind) => chartData(changeChartType(spec, kind))),
    [spec],
  );
  const source = useRef<HTMLButtonElement | null>(null);
  const slider = useRef<HTMLInputElement | null>(null);
  const pendingFocus = useRef(false);
  useEffect(() => {
    if (!hover) return;
    const close = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopImmediatePropagation();
        pendingFocus.current = false;
        if (document.activeElement === slider.current)
          source.current?.focus({ preventScroll: true });
        show(undefined);
      }
    };
    window.addEventListener("keydown", close, true);
    return () => window.removeEventListener("keydown", close, true);
  }, [hover]);
  return (
    <div
      role="toolbar"
      aria-label={t("chartEdit.type")}
      onPointerLeave={() => {
        // WebKit 在上一层面板卸载后可能迟发离开事件，不应取消按键请求。
        if (!pendingFocus.current && document.activeElement !== slider.current) show(undefined);
      }}
      onBlur={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget)) {
          pendingFocus.current = false;
          show(undefined);
        }
      }}
      className="absolute inset-x-1 top-7 z-10 mx-auto flex w-fit max-w-full flex-wrap rounded-md border bg-background p-1 text-xs"
    >
      {(["edit", ...variants] as const).map((action) => {
        const display = (el: HTMLButtonElement) => {
          pendingFocus.current = false;
          source.current = el;
          show(action === "edit" || action === spec.kind ? undefined : action);
        };
        return (
          <button
            key={action}
            type="button"
            className="rounded-sm px-2 py-1 hover:bg-menu-hover focus-visible:ring-1 focus-visible:ring-primary"
            aria-keyshortcuts={action !== "edit" && action !== spec.kind ? "ArrowDown" : undefined}
            onPointerEnter={(e) => {
              if (!pendingFocus.current && document.activeElement !== slider.current)
                display(e.currentTarget);
            }}
            onFocus={(e) => display(e.currentTarget)}
            onKeyDown={(e) => {
              if (e.key !== "ArrowDown" || action === "edit" || action === spec.kind) return;
              e.preventDefault();
              e.stopPropagation();
              display(e.currentTarget);
              if (slider.current && hover === action) slider.current.focus();
              else pendingFocus.current = true;
            }}
            onClick={() => open(action === "edit" ? spec : changeChartType(spec, action))}
          >
            {t(
              action === "edit" || action === "line" || action === "bar"
                ? `chartEdit.${action}`
                : chartLabelKey(action),
            )}
          </button>
        );
      })}
      {chartSettings(spec.kind).map((key) => (
        <button
          key={key}
          type="button"
          aria-haspopup="dialog"
          className="rounded-sm px-2 py-1 hover:bg-menu-hover focus-visible:ring-1 focus-visible:ring-primary"
          onPointerEnter={() => show(undefined)}
          onFocus={() => show(undefined)}
          onClick={() => open(spec, key)}
        >
          {t(`chartEdit.${key}`)}
        </button>
      ))}
      {hover && (
        <Compare
          key={hover}
          source={spec}
          kind={hover}
          slider={(el) => {
            slider.current = el;
            if (el && pendingFocus.current) {
              pendingFocus.current = false;
              el.focus();
            }
          }}
        />
      )}
    </div>
  );
}
