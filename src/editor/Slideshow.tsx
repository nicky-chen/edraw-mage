import { Maximize, Minus, Plus, Repeat, Download } from "lucide-react";
import { exportSlides } from "@/lib/exportSlides";
import { exportErrorMessage } from "@/lib/export";
import type { SlideRegion } from "@/lib/types/bindings/SlideRegion";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import { isTauri } from "@tauri-apps/api/core";

import { Icon } from "@/components/icons/Icon";
import { pagesRender } from "@/lib/ipc";
import {
  LASER_FADE_MS,
  appendLaserPoint,
  laserBands,
  type LaserChunk,
  type LaserPoint,
} from "@/lib/laserStroke";
import type { PagePreview } from "@/lib/types/bindings/PagePreview";
import { cn } from "@/lib/utils";

import { ItemDefs, ItemNode } from "@/rendering/SvgScene";
import { PageDecorations } from "@/rendering/Decorations";
import { PageBackground } from "@/rendering/PageBackground";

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
const MAGNIFICATIONS = [0.5, 0.75, 1, 1.25, 1.5, 2, 3, 4];
const FIT = MAGNIFICATIONS.indexOf(1);
const TOOL_BUTTON =
  "flex size-7 shrink-0 items-center justify-center rounded-sm hover:bg-secondary hover:text-foreground disabled:opacity-40 aria-pressed:bg-primary aria-pressed:text-primary-foreground";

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
  const [step, changeStep] = useState(0);
  /** 当前页已经显示到第几步（0 = 还没开始演示动画；见页面 `steps`）。 */
  const [reveal, setReveal] = useState(0);
  const [size, setSize] = useState({ width: 0, height: 0 });
  /** 浮动工具条是否显示。 */
  const [chrome, setChrome] = useState(true);
  /** 进入时的「按 Esc 退出」提示是否还在。 */
  const [escHint, setEscHint] = useState(true);
  /** 最后一页又往后翻了：显示「结束」提示，再按一次退出。 */
  const [ended, setEnded] = useState(false);
  const [loop, setLoop] = useState(false);
  const [level, setLevel] = useState(FIT);
  const [exporting, setExporting] = useState(false);
  const [error, setError] = useState("");
  const pending = useRef<AbortController | null>(null);
  const drag = useRef<{ id: number; x: number; y: number; left: number; top: number } | null>(null);
  const moved = useRef(false);
  const [autoplay, setAutoplay] = useState(false);
  const [interval, setIntervalSeconds] = useState<number>(DEFAULT_INTERVAL);
  /** 激光笔：开着时按住拖动在屏幕上画红色轨迹（1.2 秒淡出），不动文档。 */
  const [laser, setLaser] = useState(false);
  /** 当前这一帧要画的轨迹片段（动画帧里算好，渲染只照着画）。 */
  const [laserTrail, setLaserTrail] = useState<LaserChunk[]>([]);
  const laserPoints = useRef<LaserPoint[]>([]);
  const laserDrawing = useRef<number | null>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  const stageRef = useRef<HTMLDivElement>(null);
  const idleTimer = useRef<number | null>(null);
  const restoreFullscreen = useRef<(() => void) | null>(null);
  /** 指针正停在工具条上：这时不计静止时间，工具条不会从指针底下消失。 */
  const hoveringToolbar = useRef(false);
  const toolbarFocused = useRef(false);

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
    const before = document.activeElement;
    rootRef.current?.focus({ preventScroll: true });
    return () => {
      pending.current?.abort();
      if (before instanceof HTMLElement && before.isConnected)
        before.focus({ preventScroll: true });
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
    idleTimer.current =
      hoveringToolbar.current || toolbarFocused.current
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
  const setStep = useCallback((index: number) => {
    setLevel(FIT);
    drag.current = null;
    laserPoints.current = [];
    laserDrawing.current = null;
    changeStep(index);
    setReveal(0);
  }, []);
  const toggleLaser = useCallback(() => {
    wake();
    setLaser((on) => {
      if (on) laserDrawing.current = null;
      return !on;
    });
  }, [wake]);
  // 激光笔轨迹的动画帧：有没淡完的点就每帧重画一遍，淡完就停——激光笔开着但没在画时不空转；
  // 指针落点 / 移动追加点了之后再由 wakeLaser 把循环叫起来
  const laserFrame = useRef(0);
  const laserTicking = useRef(false);
  const laserTick = useRef<() => void>(() => undefined);
  const wakeLaser = useCallback(() => {
    if (laserTicking.current) return;
    laserTicking.current = true;
    laserFrame.current = requestAnimationFrame(() => laserTick.current());
  }, []);
  useEffect(() => {
    const same = (a: LaserChunk[], b: LaserChunk[]) =>
      a.length === b.length &&
      a.every((chunk, i) => chunk.d === b[i].d && Math.abs(chunk.opacity - b[i].opacity) < 0.01);
    laserTick.current = () => {
      const now = performance.now();
      laserPoints.current = laserPoints.current.filter((p) => now - p.t < LASER_FADE_MS);
      const next = laserBands(laserPoints.current, now);
      setLaserTrail((current) => (same(current, next) ? current : next));
      if (laserPoints.current.length) {
        laserFrame.current = requestAnimationFrame(() => laserTick.current());
      } else {
        laserTicking.current = false;
      }
    };
    // 挂载时如果还留着没淡完的点（比如切了分步）接着淡
    if (laserPoints.current.length) wakeLaser();
    return () => {
      cancelAnimationFrame(laserFrame.current);
      laserTicking.current = false;
    };
  }, [wakeLaser]);

  // WebKit 可先由浏览器处理 Esc，页面只收到离开全屏的事件。
  useEffect(() => {
    const root = rootRef.current;
    const changed = () => {
      if (!document.fullscreenElement && restoreFullscreen.current && !isTauri()) {
        restoreFullscreen.current = null;
        onClose();
      }
    };
    root?.addEventListener("fullscreenchange", changed);
    return () => root?.removeEventListener("fullscreenchange", changed);
  }, [onClose]);

  const stepCount = deck[Math.min(step, Math.max(0, last))]?.page.steps?.length ?? 0;
  /** 往后翻：先走完本页的动画分步，再翻页；最后一页再往后是「结束」，「结束」再按一次就退出。 */
  const next = useCallback(() => {
    wake();
    if (ended) {
      setAutoplay(false);
      onClose();
      return;
    }
    if (last < 0) return;
    if (reveal < stepCount) {
      setReveal(reveal + 1);
      return;
    }
    if (step >= last && loop) {
      setStep(0);
      return;
    }
    if (step >= last) {
      setAutoplay(false);
      setLevel(FIT);
      setEnded(true);
      return;
    }
    setStep(step + 1);
  }, [wake, ended, reveal, stepCount, step, last, loop, onClose, setStep]);

  /** 往前翻：先退本页的动画分步，再退一页；「结束」提示里往前翻回到最后一页。 */
  const prev = useCallback(() => {
    wake();
    if (ended) {
      setEnded(false);
      return;
    }
    if (reveal > 0 && reveal <= stepCount) {
      setReveal(reveal - 1);
      return;
    }
    setStep(loop && step === 0 ? last : Math.max(0, step - 1));
  }, [wake, ended, reveal, stepCount, step, loop, last, setStep]);

  /** 跳到某一页（Home / End）。 */
  const goTo = useCallback(
    (index: number) => {
      wake();
      setEnded(false);
      setStep(Math.max(0, Math.min(last, index)));
    },
    [wake, last, setStep],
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
      if (event.key === "Tab") {
        event.preventDefault();
        wake();
        const controls = Array.from(
          rootRef.current?.querySelectorAll<HTMLElement>(
            "[data-slideshow-toolbar] :is(button,select):enabled",
          ) ?? [],
        );
        const index = controls.indexOf(document.activeElement as HTMLElement);
        const at = (index + (event.shiftKey ? -1 : 1) + controls.length) % controls.length;
        controls[index < 0 && event.shiftKey ? controls.length - 1 : at]?.focus();
        return;
      }
      // 焦点在工具条的控件上（间隔下拉、各个按钮）时按键归那个控件：方向键选间隔、
      // 回车 / 空格点按钮，不拿来翻页
      const target = event.target;
      if (target instanceof Element && target.closest("[data-slideshow-toolbar]")) return;
      if (
        (event.key === "l" || event.key === "L") &&
        !event.ctrlKey &&
        !event.metaKey &&
        !event.altKey
      ) {
        event.preventDefault();
        toggleLaser();
        return;
      }
      if (["+", "=", "-", "0"].includes(event.key) && !event.ctrlKey && !event.metaKey) {
        event.preventDefault();
        wake();
        setLevel((old) =>
          event.key === "0"
            ? FIT
            : Math.max(0, Math.min(MAGNIFICATIONS.length - 1, old + (event.key === "-" ? -1 : 1))),
        );
      } else if (FORWARD_KEYS.includes(event.key)) {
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
  }, [next, prev, goTo, last, onClose, wake, toggleLaser]);

  // 默认停在末页。开启循环时，末页同样停留一个完整间隔。动画分步也按间隔逐步显示。
  useEffect(() => {
    if (!autoplay || ended) return;
    const timer = window.setTimeout(() => {
      if (reveal < stepCount) {
        setReveal(reveal + 1);
        return;
      }
      if (step >= last) {
        if (loop) setStep(0);
        else setAutoplay(false);
        return;
      }
      setStep(step + 1);
      // 这一翻就到最后一页、且末页没有分步：停
      const nextIndex = pages[step + 1];
      const nextSteps = nextIndex === undefined ? 0 : (previews?.[nextIndex]?.steps?.length ?? 0);
      if (!loop && step + 1 >= last && nextSteps === 0) setAutoplay(false);
    }, interval * 1000);
    return () => window.clearTimeout(timer);
  }, [autoplay, interval, step, last, ended, loop, setStep, reveal, stepCount, pages, previews]);

  const slide = ended ? undefined : deck[Math.min(step, Math.max(0, deck.length - 1))];
  const current = slide?.page;
  const currentSteps = current?.steps ?? [];
  const hiddenIds = (() => {
    const hidden = new Set<string>();
    for (let i = reveal; i < currentSteps.length; i++) {
      for (const id of currentSteps[i]!.ids) hidden.add(id);
    }
    return hidden;
  })();
  const shownItems = current ? current.items.filter((item) => !hiddenIds.has(item.id)) : [];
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
  useLayoutEffect(() => {
    const el = stageRef.current;
    if (!el || !current || !size.width || level <= FIT) return;
    el.scrollLeft = (el.scrollWidth - el.clientWidth) / 2;
    el.scrollTop = (el.scrollHeight - el.clientHeight) / 2;
  }, [level, size, current]);

  async function download() {
    if (pending.current || !deck.length) return;
    const job = new AbortController();
    pending.current = job;
    setExporting(true);
    setAutoplay(false);
    setError("");
    try {
      const title = t("editor.slideshow.title");
      const plan = {
        id: "",
        name: title,
        pages: deck.map((entry) => entry.page.index),
        regions: deck.map((entry) => entry.region ?? null),
      };
      await exportSlides(
        plan,
        deck.find((entry) => entry.region)?.region?.wide ?? true,
        title,
        { untitled: title, filterName: () => t("slides.pptHint") },
        job.signal,
      );
    } catch (cause) {
      if (!job.signal.aborted) setError(exportErrorMessage(cause, (key) => t(key)));
    } finally {
      pending.current = null;
      if (!job.signal.aborted) setExporting(false);
    }
  }

  const zoom = current
    ? MAGNIFICATIONS[level] *
      Math.max(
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
      data-laser={laser ? "on" : "off"}
      tabIndex={-1}
      onClick={(e) => {
        // 激光笔开着时点一下是「用笔点」，不翻页
        if (laser) return;
        if (!moved.current || e.detail === 0) next();
        moved.current = false;
      }}
      onPointerMove={(event) => {
        wake();
        if (laserDrawing.current !== event.pointerId) return;
        // 抬起没送到这里（捕获失败后在窗口外松开）：无按键的移动视同抬起，别接着画
        if (event.buttons === 0) {
          laserDrawing.current = null;
          return;
        }
        laserPoints.current = appendLaserPoint(
          laserPoints.current,
          event.clientX,
          event.clientY,
          performance.now(),
        );
        wakeLaser();
      }}
      onPointerDown={(event) => {
        if (!laser || event.button !== 0) return;
        // 工具条上的点击是用笔点按钮，不画点；捕获会把随后的 click 落到根节点上，按钮就点不动了
        if (event.target instanceof Element && event.target.closest("[data-slideshow-toolbar]")) return;
        laserDrawing.current = event.pointerId;
        laserPoints.current = appendLaserPoint([], event.clientX, event.clientY, performance.now());
        // 捕获指针：拖出窗口再拖回来轨迹不断，窗口外的松开也收得到（捕获不到就靠「无按键的移动」兜底）
        try {
          event.currentTarget.setPointerCapture(event.pointerId);
        } catch {
          // 指针已失效时捕获会抛错，不影响画点
        }
        wakeLaser();
      }}
      onPointerUp={(event) => {
        if (laserDrawing.current === event.pointerId) laserDrawing.current = null;
      }}
      onPointerCancel={(event) => {
        if (laserDrawing.current === event.pointerId) laserDrawing.current = null;
      }}
      onLostPointerCapture={(event) => {
        if (laserDrawing.current === event.pointerId) laserDrawing.current = null;
      }}
      className={cn(
        "fixed inset-0 z-50 flex flex-col bg-foreground text-background",
        !chrome && "cursor-none",
      )}
    >
      {(laser || laserTrail.length > 0) && (
        <svg
          data-slideshow-laser=""
          aria-hidden="true"
          className="pointer-events-none fixed inset-0 z-10 h-full w-full"
        >
          {/* 按不透明度分档合并后的片段：整条轨迹最多十几条路径 */}
          {laserTrail.map((chunk, index) => (
            <path
              key={index}
              d={chunk.d}
              fill="none"
              className="stroke-destructive"
              strokeWidth={4}
              strokeLinecap="round"
              strokeLinejoin="round"
              strokeOpacity={chunk.opacity}
            />
          ))}
        </svg>
      )}
      <div
        ref={stageRef}
        data-slideshow-stage
        className={cn(
          "relative flex min-h-0 flex-1 overflow-auto",
          level > FIT && chrome && "cursor-grab active:cursor-grabbing",
        )}
        onPointerDown={(event) => {
          moved.current = false;
          if (laser || event.button !== 0 || level <= FIT) return;
          const el = event.currentTarget;
          el.setPointerCapture(event.pointerId);
          drag.current = {
            id: event.pointerId,
            x: event.clientX,
            y: event.clientY,
            left: el.scrollLeft,
            top: el.scrollTop,
          };
        }}
        onPointerMove={(event) => {
          const start = drag.current;
          if (!start || start.id !== event.pointerId) return;
          const dx = event.clientX - start.x,
            dy = event.clientY - start.y;
          if (!moved.current && Math.hypot(dx, dy) < 3) return;
          moved.current = true;
          event.currentTarget.scrollLeft = start.left - dx;
          event.currentTarget.scrollTop = start.top - dy;
        }}
        onLostPointerCapture={() => {
          drag.current = null;
        }}
      >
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
            data-slide-step={reveal}
            className="m-auto shrink-0 select-none bg-canvas-paper shadow-md"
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
              {shownItems.map((item) => (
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
            {shownItems.map((item) => (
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
      {(error || exporting) && (
        <p role={error ? "alert" : "status"} className="absolute inset-x-4 top-10 text-center">
          {error || t("slides.exporting")}
        </p>
      )}
      {chrome && (
        <div
          data-slideshow-toolbar
          className="absolute bottom-4 left-1/2 flex w-max max-w-full -translate-x-1/2 flex-wrap items-center justify-center gap-2 whitespace-nowrap rounded-md border border-background/20 bg-background/10 px-3 py-1.5 text-sm"
          onClick={(event) => event.stopPropagation()}
          onFocus={(event) => {
            toolbarFocused.current = event.target.matches(":focus-visible");
            wake();
          }}
          onBlur={() => {
            toolbarFocused.current = false;
            wake();
          }}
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
          {current && (
            <span className="max-w-36 truncate text-background/70" title={current.name}>
              {current.name}
            </span>
          )}
          <button
            type="button"
            className={TOOL_BUTTON}
            disabled={!current || level === 0}
            title={t("status.zoomOut")}
            aria-label={t("status.zoomOut")}
            onClick={() => setLevel(level - 1)}
          >
            <Minus size={16} />
          </button>
          <button
            type="button"
            className={TOOL_BUTTON}
            disabled={!current}
            title={t("editor.slideshow.fit")}
            aria-label={t("editor.slideshow.fit")}
            onClick={() => setLevel(FIT)}
          >
            <Maximize size={16} />
          </button>
          <button
            type="button"
            className={TOOL_BUTTON}
            disabled={!current || level === MAGNIFICATIONS.length - 1}
            title={t("status.zoomIn")}
            aria-label={t("status.zoomIn")}
            onClick={() => setLevel(level + 1)}
          >
            <Plus size={16} />
          </button>
          <button
            type="button"
            className={TOOL_BUTTON}
            disabled={deck.length <= 1 || ended}
            title={t("editor.slideshow.loop")}
            aria-label={t("editor.slideshow.loop")}
            aria-pressed={loop}
            onClick={() => setLoop(!loop)}
          >
            <Repeat size={16} />
          </button>
          <button
            type="button"
            data-slideshow-laser-toggle=""
            className={TOOL_BUTTON}
            title={t("editor.slideshow.laser")}
            aria-label={t("editor.slideshow.laser")}
            aria-pressed={laser}
            onClick={() => toggleLaser()}
          >
            <Icon name="laser" size={16} />
          </button>
          <button
            type="button"
            className={TOOL_BUTTON}
            disabled={!deck.length || exporting}
            aria-label={t("slides.ppt")}
            title={t("slides.pptHint")}
            onClick={() => void download()}
          >
            <Download size={16} />
          </button>
          <button
            type="button"
            aria-pressed={autoplay}
            aria-label={t("editor.slideshow.autoplay")}
            title={t("editor.slideshow.autoplay")}
            disabled={deck.length <= 1 || ended || exporting}
            onClick={() => {
              if (!autoplay && !loop && step === last) setStep(0);
              setAutoplay(!autoplay);
            }}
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
            disabled={step === 0 && !ended && !loop}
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
