import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import { Modal } from "@/components/ui/Modal";
import { pagesRender } from "@/lib/ipc";
import type { PagePreview } from "@/lib/types/bindings/PagePreview";
import type { PageSummary } from "@/lib/types/bindings/PageSummary";

import { ItemNode, ShadowFilter } from "./CanvasStage";

/** 演示时页面四周留出的屏幕像素。 */
const SLIDE_PADDING = 48;

/** 往后翻的按键 / 往前翻的按键。 */
const FORWARD_KEYS = ["ArrowRight", "ArrowDown", "PageDown", " ", "Enter"];
const BACK_KEYS = ["ArrowLeft", "ArrowUp", "PageUp", "Backspace"];

/** 一次演示：`pages` 是要播放的页面下标（按给出的顺序）。 */
export interface SlideshowState {
  pages: number[];
}

/**
 * 幻灯片演示：盖住编辑器，一页一页放，页面缩放到刚好放进窗口。
 * 每一页由 Rust 只读地渲染（不切页、不进历史）；点一下、方向键、PageUp / PageDown 翻页，Esc 退出。
 */
export function Slideshow({ pages, onClose }: { pages: number[]; onClose: () => void }) {
  const { t } = useTranslation();
  const [previews, setPreviews] = useState<PagePreview[] | null>(null);
  const [step, setStep] = useState(0);
  const [size, setSize] = useState({ width: 0, height: 0 });
  const stageRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    let alive = true;
    pagesRender()
      .then((all) => {
        if (alive) setPreviews(all);
      })
      .catch(() => {
        if (alive) setPreviews([]);
      });
    return () => {
      alive = false;
    };
  }, []);

  useLayoutEffect(() => {
    const el = stageRef.current;
    if (!el) return;
    const update = () => setSize({ width: el.clientWidth, height: el.clientHeight });
    update();
    const observer = new ResizeObserver(update);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  const deck = previews ? pages.flatMap((index) => previews[index] ?? []) : [];
  const last = deck.length - 1;
  const next = useCallback(() => setStep((current) => Math.min(last, current + 1)), [last]);
  const prev = useCallback(() => setStep((current) => Math.max(0, current - 1)), []);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (FORWARD_KEYS.includes(event.key)) {
        event.preventDefault();
        next();
      } else if (BACK_KEYS.includes(event.key)) {
        event.preventDefault();
        prev();
      } else if (event.key === "Home") {
        event.preventDefault();
        setStep(0);
      } else if (event.key === "End") {
        event.preventDefault();
        setStep(Math.max(0, last));
      } else if (event.key === "Escape") {
        event.preventDefault();
        onClose();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [next, prev, last, onClose]);

  const current = deck[Math.min(step, deck.length - 1)];
  const zoom = current
    ? Math.max(
        0.01,
        Math.min(
          (size.width - 2 * SLIDE_PADDING) / current.width,
          (size.height - 2 * SLIDE_PADDING) / current.height,
        ),
      )
    : 1;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={t("editor.slideshow.title")}
      data-slideshow
      className="absolute inset-0 z-50 flex flex-col bg-foreground text-background"
      onClick={next}
    >
      <div
        className="flex h-12 shrink-0 items-center justify-center gap-3 text-sm"
        onClick={(event) => event.stopPropagation()}
      >
        <span data-slideshow-counter>{deck.length > 0 ? `${step + 1} / ${deck.length}` : ""}</span>
        {current && <span className="text-background/70">{current.name}</span>}
        <button
          type="button"
          onClick={prev}
          disabled={step === 0}
          className="rounded-sm px-2 py-0.5 hover:bg-secondary hover:text-foreground disabled:opacity-40"
        >
          {t("editor.slideshow.prev")}
        </button>
        <button
          type="button"
          onClick={next}
          disabled={step >= deck.length - 1}
          className="rounded-sm px-2 py-0.5 hover:bg-secondary hover:text-foreground disabled:opacity-40"
        >
          {t("editor.slideshow.next")}
        </button>
        <button
          type="button"
          onClick={onClose}
          className="rounded-sm px-2 py-0.5 hover:bg-secondary hover:text-foreground"
        >
          {t("editor.slideshow.exit")}
        </button>
      </div>
      <div ref={stageRef} className="relative min-h-0 flex-1 overflow-hidden">
        {!previews && (
          <p className="absolute inset-x-0 top-1/2 text-center text-background/70">
            {t("editor.slideshow.loading")}
          </p>
        )}
        {previews && deck.length === 0 && (
          <p className="absolute inset-x-0 top-1/2 text-center text-background/70">
            {t("editor.slideshow.empty")}
          </p>
        )}
        {current && (
          <svg
            data-canvas="slide"
            width={current.width * zoom}
            height={current.height * zoom}
            viewBox={`0 0 ${current.width} ${current.height}`}
            className="absolute left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2 bg-canvas-paper shadow-md"
            style={{ backgroundColor: current.background ?? undefined }}
          >
            <defs>
              {current.items.map((item) => (
                <ShadowFilter key={item.id} item={item} />
              ))}
            </defs>
            {current.items.map((item) => (
              <ItemNode key={item.id} item={item} zoom={zoom} hideText={false} />
            ))}
          </svg>
        )}
      </div>
    </div>
  );
}

/** 自定义幻灯片：勾选要演示的页面，按页面顺序播放（默认全选）。 */
export function CustomSlideshow({
  pages,
  onStart,
  onClose,
}: {
  pages: PageSummary[];
  onStart: (pages: number[]) => void;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const [picked, setPicked] = useState<number[]>(() => pages.map((page) => page.index));
  const toggle = (index: number) =>
    setPicked((current) =>
      current.includes(index)
        ? current.filter((value) => value !== index)
        : [...current, index].sort((a, b) => a - b),
    );
  return (
    <Modal title={t("editor.slideshow.customTitle")} onClose={onClose} className="w-80">
      <p className="px-4 pt-3 text-xs text-tertiary">{t("editor.slideshow.customHint")}</p>
      <ul className="flex max-h-64 flex-col gap-1 overflow-y-auto px-4 py-3">
        {pages.map((page) => (
          <li key={page.id}>
            <label className="flex cursor-pointer items-center gap-2 text-sm text-foreground">
              <input
                type="checkbox"
                checked={picked.includes(page.index)}
                onChange={() => toggle(page.index)}
              />
              {page.name}
            </label>
          </li>
        ))}
      </ul>
      <div className="flex justify-end gap-2 border-t border-border px-4 py-3">
        <button
          type="button"
          onClick={onClose}
          className="rounded-sm border border-border px-3 py-1 text-xs text-foreground hover:border-primary"
        >
          {t("editor.slideshow.cancel")}
        </button>
        <button
          type="button"
          disabled={picked.length === 0}
          onClick={() => onStart(picked)}
          className="rounded-sm bg-primary px-3 py-1 text-xs text-primary-foreground disabled:opacity-40"
        >
          {t("editor.slideshow.start")}
        </button>
      </div>
    </Modal>
  );
}
