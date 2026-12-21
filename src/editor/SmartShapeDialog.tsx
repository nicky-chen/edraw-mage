import { useEffect, useState } from "react";
import { ArrowLeftRight } from "lucide-react";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import { Modal } from "@/components/ui/Modal";
import { NumberField } from "@/components/ui/NumberField";
import { useEditorActions } from "@/lib/editorActions";
import documentColors from "@/lib/documentColors.json";
import { smartPreview } from "@/lib/ipc";
import type { PagePreview } from "@/lib/types/bindings/PagePreview";
import type { SmartSelection } from "@/lib/types/bindings/SmartSelection";
import type { SmartRule } from "@/lib/types/bindings/SmartRule";
import { MermaidPreview } from "./MermaidDialog";

const initial: SmartRule = {
  layout: "linear",
  count: 4,
  columns: 3,
  gap_x: 24,
  gap_y: 24,
  vertical: false,
  reverse: false,
  angle: -90,
  sweep: 360,
  diameter: 320,
  odd: null,
  even: null,
};
export function SmartShapeDialog({ info, close }: { info: SmartSelection; close: () => void }) {
  const { t } = useTranslation();
  const { scene, arrange } = useEditorActions();
  const [source, setSource] = useState(info.source);
  const main = source === info.source ? info.main : info.source;
  const swap = !!main && !info.rule;
  const [rule, setRule] = useState<SmartRule>(() => info.rule ?? initial);
  const [result, setResult] = useState<{
    rule: SmartRule;
    source: string;
    preview: PagePreview | null;
  }>();
  const current = result?.rule === rule && result.source === source ? result.preview : undefined;
  const change = (patch: Partial<SmartRule>) => setRule((prev) => ({ ...prev, ...patch }));
  useEffect(() => {
    let live = true;
    const timer = setTimeout(() => {
      void smartPreview({ kind: "smart_shape", source, rule })
        .then((preview) => {
          if (live) setResult({ rule, source, preview });
        })
        .catch(() => {
          if (live) setResult({ rule, source, preview: null });
        });
    }, 80);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [source, rule]);
  const slot = (id: string | null, label: string) => {
    const item = scene?.items.find((i) => i.id === id);
    return (
      <div className="min-w-0 flex-1">
        <p className="mb-1.5 text-muted-foreground">{label}</p>
        <div
          draggable={swap}
          onDragStart={(e) => {
            if (swap && id) e.dataTransfer.setData("text/plain", id);
          }}
          onDragOver={(e) => {
            if (swap) e.preventDefault();
          }}
          onDrop={(e) => {
            e.preventDefault();
            if (
              swap &&
              main &&
              e.dataTransfer.getData("text/plain") === (id === source ? main : source)
            )
              setSource(main);
          }}
          className={
            "flex h-16 items-center justify-center gap-2 rounded-md border border-dashed px-2 text-center " +
            (swap ? "cursor-grab hover:border-primary" : "")
          }
        >
          {item ? (
            <>
              <svg
                aria-hidden
                viewBox={`0 0 ${item.width} ${item.height}`}
                className="h-9 w-14 shrink-0 overflow-visible"
              >
                <path
                  d={item.path ?? undefined}
                  fill={item.fill ?? "none"}
                  stroke={item.stroke}
                  vectorEffect="non-scaling-stroke"
                />
                <path
                  d={item.detail_path ?? undefined}
                  fill="none"
                  stroke={item.stroke}
                  vectorEffect="non-scaling-stroke"
                />
              </svg>
              <span className="truncate">{item.raw_text || t(`shape.${item.shape}`)}</span>
            </>
          ) : (
            <span className="text-xs text-muted-foreground">{t("smart.empty")}</span>
          )}
        </div>
      </div>
    );
  };
  const number = (
    key: "count" | "columns" | "gap_x" | "gap_y" | "angle" | "sweep" | "diameter",
    min: number,
    max: number,
    suffix?: string,
  ) => (
    <NumberField
      label={t(`smart.${key}`)}
      value={rule[key]}
      min={min}
      max={max}
      precision={suffix ? 1 : 0}
      inlineUnit
      suffix={suffix}
      onCommit={(v) => change({ [key]: v })}
      className="justify-between"
    />
  );
  const grid = rule.layout === "grid" || rule.layout === "snake";
  const arc = rule.layout === "arc";
  const flag = (key: "vertical" | "reverse") => (
    <label className="flex items-center gap-2">
      <input
        type="checkbox"
        checked={rule[key]}
        onChange={(e) => change({ [key]: e.target.checked })}
      />
      {t(`smart.${key}`)}
    </label>
  );
  const color = (key: "odd" | "even", fallback: string) => {
    const label = t(`smart.${key}`);
    return (
      <div className="flex items-center gap-1.5">
        <label className="flex items-center gap-1.5">
          <input
            type="checkbox"
            checked={!!rule[key]}
            onChange={(e) => change({ [key]: e.target.checked ? fallback : null })}
          />
          {label}
        </label>
        <input
          aria-label={label}
          className="h-6 w-7 cursor-pointer bg-transparent"
          type="color"
          value={rule[key] ?? fallback}
          onChange={(e) => change({ [key]: e.target.value })}
        />
      </div>
    );
  };
  return (
    <Modal
      title={info.rule ? t("smart.edit") : t("ribbon.smartShape")}
      onClose={close}
      className="w-dialog-w max-w-full max-h-full"
    >
      <div className="min-h-0 overflow-auto p-4 text-menu">
        <div className="flex items-end gap-3">
          {slot(source, t("smart.source"))}
          {swap && main && (
            <Button
              variant="ghost"
              size="sm"
              className="mb-4"
              title={t("smart.swap")}
              aria-label={t("smart.swap")}
              onClick={() => setSource(main)}
            >
              <ArrowLeftRight size={16} />
            </Button>
          )}
          {slot(main, t("smart.main"))}
        </div>
        <div className="my-4 grid grid-cols-4 gap-1 rounded-md bg-secondary p-1">
          {(["linear", "grid", "snake", "arc"] as const).map((layout) => (
            <Button
              key={layout}
              size="sm"
              variant={layout === rule.layout ? "default" : "ghost"}
              aria-pressed={layout === rule.layout}
              onClick={() => change({ layout })}
            >
              {t(`smart.${layout}`)}
            </Button>
          ))}
        </div>
        <div className="flex flex-wrap items-stretch gap-5">
          <div className="flex w-60 flex-col gap-3">
            {number("count", info.minimum, 64)}
            {info.minimum > 2 && (
              <p className="text-xs text-muted-foreground">
                {t("smart.limit", { n: info.minimum })}
              </p>
            )}
            {grid && number("columns", 1, 64)}
            {arc ? (
              <>
                {number("diameter", 1, 5000, "pt")}
                {number("angle", -360, 360, "°")}
                {number("sweep", 1, 360, "°")}
              </>
            ) : (
              <>
                {(grid || !rule.vertical) && number("gap_x", 0, 500, "pt")}
                {(grid || rule.vertical) && number("gap_y", 0, 500, "pt")}
              </>
            )}
            <div className="flex flex-wrap gap-4">
              {rule.layout === "linear" && flag("vertical")}
              {flag("reverse")}
            </div>
            {info.can_fill && (
              <div className="flex flex-wrap gap-3 border-t pt-3">
                {color("odd", documentColors.smartShape.odd)}
                {color("even", documentColors.smartShape.even)}
              </div>
            )}
          </div>
          <div className="flex h-56 min-w-48 flex-1 items-center justify-center rounded-md border bg-secondary p-2 text-muted-foreground">
            {current === null ? (
              <p role="alert">{t("smart.failed")}</p>
            ) : (
              result?.preview && (
                <MermaidPreview preview={result.preview} label={t("smart.preview")} />
              )
            )}
          </div>
        </div>
      </div>
      <div className="flex justify-end gap-2 border-t px-4 py-3">
        <Button variant="outline" onClick={close}>
          {t("common.cancel")}
        </Button>
        <Button
          disabled={current === null}
          onClick={() => {
            arrange({ kind: "smart_shape", source, rule });
            close();
          }}
        >
          {t("common.confirm")}
        </Button>
      </div>
    </Modal>
  );
}
