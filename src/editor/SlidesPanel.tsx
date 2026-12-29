import { useEffect, useRef, useState, type PointerEvent } from "react";
import { createPortal } from "react-dom";
import { useTranslation } from "react-i18next";
import { ChevronDown, ChevronUp, CirclePlus, Presentation, Trash2 } from "lucide-react";
import { Icon } from "@/components/icons/Icon";
import { Button } from "@/components/ui/button";
import { exportSlides } from "@/lib/exportSlides";
import { exportErrorMessage } from "@/lib/export";
import type { SceneDto } from "@/lib/types/bindings/SceneDto";
import type { SlideRegion } from "@/lib/types/bindings/SlideRegion";
import type { SlideshowSaveRequest } from "@/lib/types/bindings/SlideshowSaveRequest";
import type { SlideshowRemoveRequest } from "@/lib/types/bindings/SlideshowRemoveRequest";
import type { SlideshowState } from "./Slideshow";
import type { PageStep } from "@/lib/types/bindings/PageStep";
import { SlideStepsDialog } from "./SlideStepsDialog";
import { usePagePreviews } from "./PagePreviewStrip";
import { PreviewPaper } from "@/rendering/PreviewPaper";

/** 只发起止点与纵横比。图上虚线框是指针预览，实际截取范围由引擎裁切。 */
function Capture({ wide, finish }: { wide: boolean; finish: (region?: SlideRegion) => void }) {
  const { t } = useTranslation();
  const viewport = document.querySelector<HTMLElement>("[data-canvas-viewport]");
  const paper = viewport?.querySelector<SVGSVGElement>('[data-canvas="page"]');
  const anchor = useRef<{ x: number; y: number; id: number } | null>(null);
  const [draft, setDraft] = useState<SlideRegion | null>(null);
  useEffect(() => {
    const cancel = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.stopPropagation();
        finish();
      }
    };
    window.addEventListener("keydown", cancel, true);
    return () => window.removeEventListener("keydown", cancel, true);
  }, [finish]);
  if (!paper || !viewport) return null;
  const point = (event: PointerEvent) => {
    const matrix = paper.getScreenCTM();
    return matrix
      ? new DOMPoint(event.clientX, event.clientY).matrixTransform(matrix.inverse())
      : null;
  };
  const frame = (event: PointerEvent) => {
    const start = anchor.current,
      end = point(event);
    if (!start || !end || start.id !== event.pointerId) return;
    return { x: start.x, y: start.y, width: end.x - start.x, height: end.y - start.y, wide };
  };
  return createPortal(
    <div
      data-slide-capture=""
      aria-label={t("slides.manualHint")}
      className="absolute inset-0 z-10 cursor-crosshair touch-none bg-foreground/10"
      onPointerDown={(event) => {
        if (event.button !== 0 || anchor.current) return;
        const p = point(event);
        if (
          !p ||
          !paper.viewBox.baseVal ||
          p.x < 0 ||
          p.y < 0 ||
          p.x > paper.viewBox.baseVal.width ||
          p.y > paper.viewBox.baseVal.height
        )
          return;
        anchor.current = { x: p.x, y: p.y, id: event.pointerId };
        event.currentTarget.setPointerCapture(event.pointerId);
      }}
      onPointerMove={(event) => {
        const r = frame(event);
        if (r) setDraft(r);
      }}
      onPointerUp={(event) => {
        const r = frame(event);
        if (r) {
          anchor.current = null;
          finish(r);
        }
      }}
      onContextMenu={(event) => {
        event.preventDefault();
        finish();
      }}
      onPointerCancel={() => finish()}
    >
      <div className="pointer-events-none mx-auto mt-2 w-max max-w-full rounded-md bg-background px-3 py-1 text-xs">
        {t("slides.manualHint")}
      </div>
      {draft &&
        createPortal(
          <path
            fill="none"
            className="stroke-primary"
            strokeDasharray="5 3"
            strokeWidth={2}
            vectorEffect="non-scaling-stroke"
            d={[
              "M",
              draft.x,
              draft.y,
              "h",
              draft.width,
              "v",
              draft.height,
              "h",
              -draft.width,
              "Z",
            ].join(" ")}
          />,
          paper,
        )}
    </div>,
    viewport,
  );
}

export function SlidesPanel({
  scene,
  zoom,
  save,
  remove,
  play,
  applySteps,
}: {
  scene: SceneDto;
  zoom: number;
  save: (req: SlideshowSaveRequest) => Promise<unknown>;
  remove: (req: SlideshowRemoveRequest) => Promise<unknown>;
  play: (state: SlideshowState) => void;
  applySteps?: (steps: PageStep[]) => Promise<unknown>;
}) {
  const { t } = useTranslation();
  const { previews, failed } = usePagePreviews(scene);
  const plan = scene.slideshows?.find((p) => p.regions);
  const rows = plan?.pages.map((page, i) => ({ page, region: plan.regions?.[i] ?? null })) ?? [];
  const [wide, setWide] = useState(
    () =>
      rows
        .slice()
        .reverse()
        .find((r) => r.region)?.region?.wide ?? true,
  );
  const [capture, setCapture] = useState<string | null>(null);
  const [stepsOpen, setStepsOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [error, setError] = useState("");
  if (capture && capture !== scene.page.id) setCapture(null);
  const drawing = capture === scene.page.id;
  const locked = busy || drawing;
  async function run(action: () => Promise<unknown>) {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      await action();
    } catch (e) {
      setError(exportErrorMessage(e, (key) => t(key)));
    } finally {
      setBusy(false);
      setExporting(false);
    }
  }
  const write = (next: typeof rows) =>
    run(() =>
      next.length
        ? save({
            id: plan?.id,
            name: t("panel.slides"),
            pages: next.map((row) => row.page),
            regions: next.map((row) => row.region),
            zoom,
          })
        : remove({ id: plan!.id, zoom }),
    );
  const move = (i: number, to: number) => {
    const next = rows.slice();
    next.splice(to, 0, ...next.splice(i, 1));
    void write(next);
  };
  const start = (at = 0) =>
    play({
      pages: rows.slice(at).map((r) => r.page),
      regions: rows.slice(at).map((r) => r.region),
    });
  const label = t("panel.slides");
  return (
    <section aria-label={label} className="flex min-h-0 flex-1 flex-col text-xs">
      <h2 className="flex h-8 shrink-0 items-center border-b border-border px-5 text-menu font-medium">
        {label}
      </h2>
      <div className="shrink-0 border-b border-border px-5 py-3">
        <label className="flex h-7 items-center justify-between">
          {t("slides.aspect")}
          <select
            disabled={locked}
            aria-label={t("slides.aspect")}
            value={wide ? "16:9" : "3:2"}
            onChange={(e) => setWide(e.target.value === "16:9")}
            className="h-6 w-20 rounded-md border border-border bg-background px-1.5"
          >
            <option>3:2</option>
            <option>16:9</option>
          </select>
        </label>
        {applySteps && (
          <button
            type="button"
            data-slide-steps-open=""
            disabled={locked}
            className="mt-2 h-7 w-full rounded-md border border-border text-left px-2 hover:bg-menu-hover disabled:text-disabled"
            onClick={() => setStepsOpen(true)}
          >
            {t("steps.open")}
          </button>
        )}
        <div className="-mx-5 mt-5 grid grid-cols-2 text-ribbon-ink">
          <button
            className="flex flex-col items-center gap-1 rounded-md py-1 hover:bg-menu-hover"
            disabled={busy}
            title={t("slides.manualHint")}
            onClick={() => {
              setError("");
              setCapture(drawing ? null : scene.page.id);
            }}
          >
            <CirclePlus size={22} />
            {t(drawing ? "slides.cancel" : "slides.manual")}
          </button>
          <button
            className="flex flex-col items-center gap-1 rounded-md py-1 hover:bg-menu-hover disabled:text-disabled"
            disabled={locked}
            title={t("slides.autoHint")}
            onClick={() =>
              void write([...rows, ...scene.pages.map((p) => ({ page: p.index, region: null }))])
            }
          >
            <Presentation size={22} />
            {t("slides.auto")}
          </button>
        </div>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto px-4">
        {!rows.length && (
          <div className="mx-auto mt-7 flex w-36 flex-col items-center gap-2 text-center text-menu font-semibold text-tertiary">
            <Icon name="viewFirst" size={50} className="text-disabled" />
            {t("slides.empty")}
          </div>
        )}
        {rows.map(({ page, region }, i) => {
          const item = previews[page];
          if (!item) return null;
          return (
            <div className="mt-3" key={i}>
              <button
                disabled={locked}
                aria-label={t("slides.preview", { number: i + 1, name: item.name })}
                className="flex h-28 w-full items-center justify-center overflow-hidden rounded-sm border border-border bg-secondary hover:border-primary"
                onClick={() => start(i)}
              >
                <PreviewPaper page={item} region={region} />
              </button>
              <div className="mt-1 flex h-6 items-center gap-1 text-muted-foreground">
                <span className="min-w-0 flex-1 truncate">
                  {i + 1} · {item.name}
                </span>
                {(
                  [
                    [ChevronUp, "moveUp", i - 1],
                    [ChevronDown, "moveDown", i + 1],
                    [Trash2, "remove", i],
                  ] as const
                ).map(([Glyph, key, to]) => (
                  <button
                    key={key}
                    className="rounded-sm p-1 hover:bg-menu-hover disabled:text-disabled"
                    aria-label={t(`slides.${key}`)}
                    title={t(`slides.${key}`)}
                    disabled={locked || to < 0 || to >= rows.length}
                    onClick={() =>
                      to === i ? void write(rows.filter((_, j) => j !== i)) : move(i, to)
                    }
                  >
                    <Glyph size={14} />
                  </button>
                ))}
              </div>
            </div>
          );
        })}
      </div>
      {(error || failed) && (
        <p role="alert" className="px-4 py-1 text-destructive">
          {error || t("ribbon.previewError")}
        </p>
      )}
      <div className="grid shrink-0 grid-cols-2 gap-3.5 border-t border-border px-5 py-3">
        <Button
          size="sm"
          className="px-1 disabled:bg-menu-hover disabled:text-tertiary disabled:opacity-100"
          disabled={locked || !rows.length}
          onClick={() => start()}
        >
          {t("slides.play")}
        </Button>
        <Button
          size="sm"
          variant="outline"
          disabled={locked || !rows.length}
          className="px-1"
          title={t("slides.pptHint")}
          onClick={() => {
            if (!plan) return;
            setExporting(true);
            void run(() =>
              exportSlides(plan, wide, scene.doc.title, {
                untitled: label,
                filterName: () => t("slides.pptHint"),
              }),
            );
          }}
        >
          {t("slides.ppt")}
        </Button>
      </div>
      {drawing && (
        <Capture
          wide={wide}
          finish={(region) => {
            setCapture(null);
            if (region) void write([...rows, { page: scene.doc.active_page, region }]);
          }}
        />
      )}
      {stepsOpen && applySteps && (
        <SlideStepsDialog scene={scene} apply={applySteps} onClose={() => setStepsOpen(false)} />
      )}
      {exporting &&
        createPortal(
          <div
            className="fixed inset-0 z-50 flex items-center justify-center bg-foreground/30"
            role="dialog"
            aria-modal="true"
          >
            <span className="rounded-md bg-background p-4">{t("slides.exporting")}</span>
          </div>,
          document.body,
        )}
    </section>
  );
}
