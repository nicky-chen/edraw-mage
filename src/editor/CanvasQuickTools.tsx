import { useContext, useEffect, useId, useRef } from "react";
import { X } from "lucide-react";
import { useTranslation } from "react-i18next";
import { AiContext, canOpenAiTask } from "@/components/LocalAi";
import { useEditorActions } from "@/lib/editorActions";
import type { RenderItem } from "@/lib/types/bindings/RenderItem";
import { nextThemeId } from "@/ribbon/commandSearch";

/** 空格按下仍交给画布平移。只认两次完整轻按，拖动或其他输入会中断序列。 */
function useDoubleSpace(enabled: boolean, wake: () => void) {
  const callback = useRef(wake);
  useEffect(() => {
    callback.current = wake;
  }, [wake]);
  useEffect(() => {
    if (!enabled) return;
    let downAt: number | undefined;
    let lastTap: number | undefined;
    const reset = () => {
      downAt = lastTap = undefined;
    };
    const eligible = (e: KeyboardEvent) =>
      e.key === " " &&
      !e.defaultPrevented &&
      !e.isComposing &&
      !e.repeat &&
      !e.altKey &&
      !e.ctrlKey &&
      !e.shiftKey &&
      !e.metaKey &&
      (e.target === window ||
        e.target === document.body ||
        (e.target instanceof Element && e.target.matches("[data-canvas-viewport]"))) &&
      !document.querySelector('[aria-modal="true"], [role="menu"], [data-context-menu]');
    const down = (e: KeyboardEvent) => {
      if (!eligible(e) || downAt !== undefined) return reset();
      downAt = e.timeStamp;
    };
    const up = (e: KeyboardEvent) => {
      if (!eligible(e) || downAt === undefined || e.timeStamp - downAt > 250) return reset();
      downAt = undefined;
      if (lastTap !== undefined && e.timeStamp - lastTap <= 350) {
        reset();
        callback.current();
      } else lastTap = e.timeStamp;
    };
    // 视口会阻止空格滚动页面，在捕获阶段登记按下，松开后才尝试唤醒。
    window.addEventListener("keydown", down, true);
    window.addEventListener("keyup", up);
    window.addEventListener("pointerdown", reset, true);
    window.addEventListener("blur", reset);
    return () => {
      window.removeEventListener("keydown", down, true);
      window.removeEventListener("keyup", up);
      window.removeEventListener("pointerdown", reset, true);
      window.removeEventListener("blur", reset);
    };
  }, [enabled]);
}

function QuickIcon({ wand = false }: { wand?: boolean }) {
  const id = useId();
  const ink = "url(#" + id + ")";
  return (
    <svg aria-hidden="true" width="20" height="20" viewBox="0 0 20 20" fill="none">
      <defs>
        <linearGradient id={id} gradientUnits="userSpaceOnUse" x1="2" y1="12" x2="18" y2="8">
          <stop stopColor={wand ? "hsl(var(--icon-purple))" : "hsl(var(--hero-from))"} />
          <stop
            offset=".45"
            stopColor={wand ? "hsl(var(--icon-purple))" : "hsl(var(--icon-blue))"}
          />
          <stop
            offset="1"
            stopColor={wand ? "hsl(var(--icon-blue))" : "hsl(var(--icon-magenta))"}
          />
        </linearGradient>
      </defs>
      {wand ? (
        <g stroke={ink} strokeWidth="1.8" strokeLinejoin="round">
          <path d="M3.5 4.5a2 2 0 0 1 3-2.6l11 12.7a2 2 0 1 1-3 2.6zM6 7.4l3-2.6" />
          <path
            fill={ink}
            stroke="none"
            d="m15 3 1 2.5 2.5 1L16 7.5 15 10l-1-2.5-2.5-1 2.5-1zM4 9l.9 2.1L7 12l-2.1.9L4 15l-.9-2.1L1 12l2.1-.9zM11 0l.6 1.4L13 2l-1.4.6L11 4l-.6-1.4L9 2l1.4-.6z"
          />
        </g>
      ) : (
        <g fill={ink}>
          <path d="M.5 17 5 4q.4-1 1.5-1h4L6 15q-.7 2-2.7 2Z" />
          <path fill="hsl(var(--icon-purple))" d="M6.5 3H11l5.8 14h-4.6Z" />
          <path d="M9.2 17 14 4q.4-1 1.5-1h4L15 15q-.7 2-2.7 2Z" />
        </g>
      )}
    </svg>
  );
}

export function CanvasQuickTools({ inactive, item }: { inactive: boolean; item?: RenderItem }) {
  const { t } = useTranslation();
  const ai = useContext(AiContext);
  const { themes, theme, applyTheme, view, setView, tool, focusMode, pagePreview, pageNav } =
    useEditorActions();
  const lastTask = useRef<NonNullable<typeof ai.task>>("agent");
  const focusPrompt = useRef(false);
  useEffect(() => {
    if (!ai.task) return;
    lastTask.current = ai.task;
    if (focusPrompt.current) {
      focusPrompt.current = false;
      document
        .querySelector<HTMLTextAreaElement>("[data-local-ai] textarea")
        ?.focus({ preventScroll: true });
    }
  }, [ai.task]);
  const open = (task: typeof lastTask.current) => {
    focusPrompt.current = true;
    ai.open(task);
  };
  const ready =
    !inactive && !focusMode && !pagePreview && !ai.task && !view.background && tool === "select";
  useDoubleSpace(ready, () =>
    open(canOpenAiTask(lastTask.current, item) ? lastTask.current : "agent"),
  );
  if (!ready || pageNav || !view.canvasQuickTools) return null;
  const next = nextThemeId(themes, theme);
  return (
    <div
      data-canvas-quick-tools=""
      role="group"
      aria-label={t("ribbon.canvasQuickTools")}
      className="group absolute bottom-12 right-8 flex h-10 items-center rounded-full bg-background shadow-md"
    >
      <button
        type="button"
        className="canvas-quick-action"
        disabled={!next}
        aria-label={t("ribbon.oneClickBeautify")}
        onClick={() => next && applyTheme(next)}
      >
        <QuickIcon wand />
        <span>{t("ribbon.oneClickBeautify")}</span>
      </button>
      <span aria-hidden="true" className="h-6 w-px bg-border" />
      <button
        type="button"
        className="canvas-quick-action"
        aria-label={t("ribbon.openAssistant")}
        onClick={() => open("agent")}
      >
        <QuickIcon />
        <span>{t("ribbon.openAssistant")}</span>
      </button>
      <button
        type="button"
        aria-label={t("ribbon.hideQuickTools")}
        title={t("ribbon.hideQuickTools")}
        className="pointer-events-none absolute -right-2 -top-2 flex h-5 w-5 items-center justify-center rounded-full bg-background text-muted-foreground opacity-0 shadow hover:text-foreground focus-visible:opacity-100 group-hover:pointer-events-auto group-hover:opacity-100 group-focus-within:pointer-events-auto group-focus-within:opacity-100"
        onClick={() => setView({ canvasQuickTools: false })}
      >
        <X size={13} />
      </button>
    </div>
  );
}
