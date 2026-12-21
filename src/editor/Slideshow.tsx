import type { SlideRegion } from "@/lib/types/bindings/SlideRegion";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import { isTauri } from "@tauri-apps/api/core";

import { Icon } from "@/components/icons/Icon";
import { pagesRender } from "@/lib/ipc";
import type { PagePreview } from "@/lib/types/bindings/PagePreview";
import { cn } from "@/lib/utils";

import { ItemDefs, ItemNode } from "@/rendering/SvgScene";
import { PageDecorations } from "./Decorations";
import { PageBackground } from "./PageBackground";

/** 演示时页面四周留出的屏幕像素。 */
const SLIDE_PADDING = 48;

/** 往后翻的按键 / 往前翻的按键。 */
const FORWARD_KEYS = ["ArrowRight", "ArrowDown", "PageDown", " ", "Enter"];
const BACK_KEYS = ["ArrowLeft", "ArrowUp", "PageUp", "Backspace"];

/** 鼠标与按键静止这么久之后，浮动工具条与鼠标指针一起隐藏（毫秒）。 */
const IDLE_HIDE_MS = 3000;
/** 进入演示时「按 Esc 退出」的提示停留的时间（毫秒）。 */
const ESC_HINT_MS = 3000;
/** 自动播放的间隔档位（秒）与默认档。 */
const AUTOPLAY_INTERVALS = [1, 2, 3, 5, 10] as const;
const DEFAULT_INTERVAL = 3;

/** 一次演示：`pages` 是要播放的页面下标（按给出的顺序）。 */
export interface SlideshowState {
  pages: number[];
  regions?: (SlideRegion | null)[];
}

/**
 * 进入全屏，返回「退出全屏」的函数。
 *
 * - 桌面端：整个窗口进全屏（Tauri 的窗口 API）；进演示前窗口就已经是全屏的，退出时不替用户退出。
 * - 普通浏览器（联调桥）：退回让演示层这一块元素全屏；不支持就保持覆盖层。
 *
 * 任何一步失败（权限没给、用户手势已过期、API 不存在）都返回 null：进不了全屏不影响放映。
 */
async function enterFullscreen(root: HTMLElement | null): Promise<(() => void) | null> {
  try {
    if (isTauri()) {
      const { getCurrentWindow } = await import("@tauri-apps/api/window");
      const appWindow = getCurrentWindow();
      if (await appWindow.isFullscreen()) return null;
      await appWindow.setFullscreen(true);
      return () => void appWindow.setFullscreen(false).catch(() => undefined);
    }
    if (root && typeof root.requestFullscreen === "function" && !document.fullscreenElement) {
      await root.requestFullscreen();
      return () => void document.exitFullscreen().catch(() => undefined);
    }
  } catch {
    // 进不了全屏：照常放映
  }
  return null;
}

/**
 * 幻灯片演示：盖住整个窗口（含标题栏），一页一页放，页面缩放到刚好放进屏幕。
 * 每一页由 Rust 只读地渲染（不切页、不进历史）；点一下、方向键、PageUp / PageDown 翻页，Esc 退出。
 *
 * 工具条是浮动的：鼠标移动或按键时浮现，静止一会儿连同鼠标指针一起隐藏；进入时短暂提示
 * 「按 Esc 退出」。可以开自动播放（到最后一页停下）。最后一页再往后翻出现「结束」提示，
 * 再按一次退出。
 */
export function Slideshow({ pages, regions, onClose }: SlideshowState & { onClose: () => void }) {
  const { t } = useTranslation();
  const [previews, setPreviews] = useState<PagePreview[] | null>(null);
  const [step, setStep] = useState(0);
  const [size, setSize] = useState({ width: 0, height: 0 });
  /** 浮动工具条是否显示。 */
  const [chrome, setChrome] = useState(true);
  /** 进入时的「按 Esc 退出」提示是否还在。 */
  const [escHint, setEscHint] = useState(true);
  /** 最后一页又往后翻了：显示「结束」提示，再按一次退出。 */
  const [ended, setEnded] = useState(false);
  const [autoplay, setAutoplay] = useState(false);
  const [interval, setIntervalSeconds] = useState<number>(DEFAULT_INTERVAL);
  const rootRef = useRef<HTMLDivElement>(null);
  const stageRef = useRef<HTMLDivElement>(null);
  const idleTimer = useRef<number | null>(null);
  const restoreFullscreen = useRef<(() => void) | null>(null);
  /** 指针正停在工具条上：这时不计静止时间，工具条不会从指针底下消失。 */
  const hoveringToolbar = useRef(false);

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

  // 全屏：进入时进，退出时还原。调用都在 try/catch 里，失败不影响放映。
  useEffect(() => {
    let alive = true;
    void enterFullscreen(rootRef.current).then((restore) => {
      if (!alive) {
        // 演示在进全屏的路上就退出了：现在还原
        restore?.();
        return;
      }
      restoreFullscreen.current = restore;
    });
    return () => {
      alive = false;
      restoreFullscreen.current?.();
      restoreFullscreen.current = null;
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

  /** 有动静（鼠标移动、按键、点击）：工具条显示出来，并重新开始计静止时间。 */
  const wake = useCallback(() => {
    setChrome(true);
    if (idleTimer.current !== null) window.clearTimeout(idleTimer.current);
    // 指针停在工具条上时不排隐藏：用户正要用它
    idleTimer.current = hoveringToolbar.current
      ? null
      : window.setTimeout(() => setChrome(false), IDLE_HIDE_MS);
  }, []);

  // 进入时工具条与「按 Esc 退出」提示一起显示（初值就是显示），各停一会儿再收
  useEffect(() => {
    idleTimer.current = window.setTimeout(() => setChrome(false), IDLE_HIDE_MS);
    const hintTimer = window.setTimeout(() => setEscHint(false), ESC_HINT_MS);
    return () => {
      window.clearTimeout(hintTimer);
      if (idleTimer.current !== null) window.clearTimeout(idleTimer.current);
    };
  }, []);

  const deck = previews
    ? pages.flatMap((index, i) => {
        const page = previews[index];
        return page ? [{ page, region: regions?.[i] }] : [];
      })
    : [];
  const last = deck.length - 1;

  /** 往后翻：最后一页再往后是「结束」，「结束」再按一次就退出。 */
  const next = useCallback(() => {
    wake();
    if (ended) {
      setAutoplay(false);
      onClose();
      return;
    }
    if (step >= last) {
      setAutoplay(false);
      setEnded(true);
      return;
    }
    setStep(step + 1);
  }, [wake, ended, step, last, onClose]);

  /** 往前翻：「结束」提示里往前翻回到最后一页。 */
  const prev = useCallback(() => {
    wake();
    if (ended) {
      setEnded(false);
      return;
    }
    setStep(Math.max(0, step - 1));
  }, [wake, ended, step]);

  /** 跳到某一页（Home / End）。 */
  const goTo = useCallback(
    (index: number) => {
      wake();
      setEnded(false);
      setStep(Math.max(0, Math.min(last, index)));
    },
    [wake, last],
  );

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      // Esc 在哪儿按都退出
      if (event.key === "Escape") {
        event.preventDefault();
        setAutoplay(false);
        onClose();
        return;
      }
      // 焦点在工具条的控件上（间隔下拉、各个按钮）时按键归那个控件：方向键选间隔、
      // 回车 / 空格点按钮，不拿来翻页
      const target = event.target;
      if (target instanceof Element && target.closest("[data-slideshow-toolbar]")) return;
      if (FORWARD_KEYS.includes(event.key)) {
        event.preventDefault();
        next();
      } else if (BACK_KEYS.includes(event.key)) {
        event.preventDefault();
        prev();
      } else if (event.key === "Home") {
        event.preventDefault();
        goTo(0);
      } else if (event.key === "End") {
        event.preventDefault();
        goTo(last);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [next, prev, goTo, last, onClose]);

  // 自动播放：每隔 `interval` 秒往后翻一页；翻到最后一页就停（开关自己关掉）。
  useEffect(() => {
    if (!autoplay || ended) return;
    const timer = window.setTimeout(() => {
      if (step >= last) {
        setAutoplay(false);
        return;
      }
      setStep(step + 1);
      // 这一翻就到最后一页了：停
      if (step + 1 >= last) setAutoplay(false);
    }, interval * 1000);
    return () => window.clearTimeout(timer);
  }, [autoplay, interval, step, last, ended]);

  const slide = ended ? undefined : deck[Math.min(step, Math.max(0, deck.length - 1))];
  const current = slide?.page;
  const box = slide?.region ?? {
    x: 0,
    y: 0,
    width: current?.width ?? 1,
    height: current?.height ?? 1,
  };
  const viewBox = [box.x, box.y, box.width, box.height].join(" ");
  const previous = useRef<{ id: string; box: string } | null>(null);
  const transition = useRef<SVGAnimateElement>(null);
  useLayoutEffect(() => {
    const old = previous.current;
    const animation = transition.current;
    previous.current = current ? { id: current.id, box: viewBox } : null;
    if (
      !animation ||
      !current ||
      old?.id !== current.id ||
      old.box === viewBox ||
      window.matchMedia?.("(prefers-reduced-motion: reduce)").matches
    )
      return;
    animation.setAttribute("from", old.box);
    animation.setAttribute("to", viewBox);
    animation.beginElement?.();
  }, [current, viewBox]);
  const zoom = current
    ? Math.max(
        0.01,
        Math.min(
          (size.width - 2 * SLIDE_PADDING) / box.width,
          (size.height - 2 * SLIDE_PADDING) / box.height,
        ),
      )
    : 1;

  return (
    <div
      ref={rootRef}
      role="dialog"
      aria-modal="true"
      aria-label={t("editor.slideshow.title")}
      data-slideshow
      onClick={next}
      onPointerMove={wake}
      className={cn(
        "fixed inset-0 z-50 flex flex-col bg-foreground text-background",
        !chrome && "cursor-none",
      )}
    >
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
            width={box.width * zoom}
            height={box.height * zoom}
            viewBox={viewBox}
            className="absolute left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2 bg-canvas-paper shadow-md"
            style={{ backgroundColor: current.background ?? undefined }}
          >
            <animate
              key={step}
              ref={transition}
              attributeName="viewBox"
              begin="indefinite"
              dur="0.32s"
            />
            <defs>
              {current.items.map((item) => (
                <ItemDefs key={item.id} item={item} />
              ))}
            </defs>
            {/* 背景图 → 页面装饰（水印 → 边框与标题）→ 元素 */}
            <PageBackground
              image={current.background_image}
              width={current.width}
              height={current.height}
            />
            <PageDecorations decorations={current.decorations ?? []} />
            {current.items.map((item) => (
              <ItemNode key={item.id} item={item} zoom={zoom} hideText={false} />
            ))}
          </svg>
        )}
        {ended && (
          <div
            data-slideshow-end
            className="absolute inset-0 flex flex-col items-center justify-center gap-2"
          >
            <p className="text-2xl font-semibold">{t("editor.slideshow.endTitle")}</p>
            <p className="text-sm text-background/70">{t("editor.slideshow.endHint")}</p>
          </div>
        )}
        {escHint && !ended && (
          <p className="pointer-events-none absolute inset-x-16 top-4 text-center text-sm text-background/70">
            {t("editor.slideshow.escHint")}
          </p>
        )}
      </div>
      {chrome && (
        <div
          data-slideshow-toolbar
          className="absolute bottom-4 left-1/2 flex -translate-x-1/2 items-center gap-3 whitespace-nowrap rounded-md border border-background/20 bg-background/10 px-3 py-1.5 text-sm"
          onClick={(event) => event.stopPropagation()}
          onPointerEnter={() => {
            hoveringToolbar.current = true;
            wake();
          }}
          onPointerLeave={() => {
            hoveringToolbar.current = false;
            wake();
          }}
        >
          <span data-slideshow-counter>
            {deck.length > 0 && !ended ? `${step + 1} / ${deck.length}` : ""}
          </span>
          {current && <span className="text-background/70">{current.name}</span>}
          <button
            type="button"
            aria-pressed={autoplay}
            aria-label={t("editor.slideshow.autoplay")}
            title={t("editor.slideshow.autoplay")}
            disabled={deck.length <= 1}
            onClick={() => setAutoplay(!autoplay)}
            className={cn(
              "flex items-center gap-1 rounded-sm border px-2 py-0.5 hover:bg-secondary hover:text-foreground disabled:opacity-40",
              autoplay && "border-primary bg-primary text-primary-foreground",
            )}
          >
            <Icon name="slideshow" size={14} />
            {t("editor.slideshow.autoplay")}
          </button>
          <label className="flex items-center gap-1 text-xs">
            <span>{t("editor.slideshow.interval")}</span>
            <select
              aria-label={t("editor.slideshow.interval")}
              value={interval}
              disabled={deck.length <= 1}
              onChange={(event) => setIntervalSeconds(Number(event.target.value))}
              className="h-6 rounded-sm border border-background/40 bg-foreground px-1 text-xs text-background outline-none focus:border-primary"
            >
              {AUTOPLAY_INTERVALS.map((seconds) => (
                <option key={seconds} value={seconds}>
                  {t("editor.slideshow.intervalSeconds", { seconds })}
                </option>
              ))}
            </select>
          </label>
          <button
            type="button"
            onClick={prev}
            disabled={step === 0 && !ended}
            className="rounded-sm px-2 py-0.5 hover:bg-secondary hover:text-foreground disabled:opacity-40"
          >
            {t("editor.slideshow.prev")}
          </button>
          {/* 「结束」提示里它就是「退出」：再按一次退出演示 */}
          <button
            type="button"
            onClick={next}
            disabled={deck.length === 0}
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
      )}
    </div>
  );
}
