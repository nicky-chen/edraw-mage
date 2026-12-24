import {
  useCallback,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
  type RefObject,
} from "react";
import { useTranslation } from "react-i18next";
import type { PageSummary } from "@/lib/types/bindings/PageSummary";
import type { Axis } from "@/lib/types/bindings/SnapAxis";
import type { PageAction } from "@/lib/types/bindings/PageAction";
import type { RulerUnit } from "@/lib/rulerUnits";
import { rulerLabel, toRulerUnit } from "./layout";
import { guideDrop, guideKey, guideLimit } from "./rulerGuide";

type Drag = {
  pointer: number;
  axis: Axis;
  from: number | null;
  offset: number;
  pageId: string;
};
type Pointer = ReactPointerEvent<Element>;

export function useRulerGuides(
  page: PageSummary | undefined,
  viewport: RefObject<HTMLDivElement | null>,
  toDoc: (event: Pointer) => { x: number; y: number },
  commit: (action: PageAction) => void,
  reveal: () => void,
  visible: boolean,
  interactive: boolean,
  zoom: number,
  unit: RulerUnit,
) {
  const { t } = useTranslation();
  const current = useRef<Drag | null>(null);
  const scope = useMemo(
    () => ({ id: page?.id, zoom, visible, interactive }),
    [page?.id, zoom, visible, interactive],
  );
  const [draft, setPreview] = useState<{
    scope: typeof scope;
    axis: Axis;
    at: number;
    from: number | null;
    returned: boolean;
  } | null>(null);
  const cancel = useCallback(() => {
    current.current = null;
    setPreview(null);
  }, []);
  const preview = draft?.scope === scope ? draft : null;
  useLayoutEffect(() => {
    // 拖动只属于当前页面、视图与工具。
    return () => {
      if (current.current?.pageId === scope.id) current.current = null;
    };
  }, [scope]);
  useLayoutEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (current.current && e.key === "Escape") {
        e.stopImmediatePropagation();
        e.preventDefault();
        cancel();
      }
    };
    window.addEventListener("keydown", key, true);
    window.addEventListener("blur", cancel);
    return () => {
      window.removeEventListener("keydown", key, true);
      window.removeEventListener("blur", cancel);
    };
  }, [cancel]);

  const start = (e: Pointer, axis: Axis, from: number | null) => {
    if (!page || e.button !== 0 || current.current || !viewport.current) return;
    const at = toDoc(e)[axis];
    current.current = {
      pointer: e.pointerId,
      axis,
      from,
      offset: from === null ? 0 : at - from,
      pageId: page.id,
    };
    if (from === null) {
      e.preventDefault();
      viewport.current.setPointerCapture(e.pointerId);
      viewport.current.focus({ preventScroll: true });
    }
  };
  const press = (e: Pointer) => {
    if (!interactive || !visible || !page) return false;
    const target = (e.target as Element).closest<SVGGElement>("[data-ruler-guide]");
    if (!target) return false;
    const guide = page.ruler_guides?.[Number(target.dataset.rulerGuide)];
    if (!guide) return false;
    target.focus({ preventScroll: true });
    start(e, guide.axis, guide.at);
    return true;
  };
  const track = (e: Pointer, finish = false) => {
    const drag = current.current;
    if (!drag || e.pointerId !== drag.pointer) return false;
    if (!page || page.id !== drag.pageId || e.type === "pointercancel") {
      cancel();
      return true;
    }
    const { axis, from, offset } = drag;
    const at = toDoc(e)[axis] - offset;
    const target = document.elementFromPoint(e.clientX, e.clientY);
    const returned = !!target?.closest(
      axis === "x" ? '[data-canvas="ruler-v"] svg' : '[data-canvas="ruler-h"] svg',
    );
    if (!finish) {
      setPreview({ axis, at, from, returned, scope });
      return true;
    }
    cancel();
    const action = guideDrop(page, axis, from, at, returned);
    if (action && (returned || (target && viewport.current?.contains(target)))) {
      if (!visible) reveal();
      commit(action);
    }
    return true;
  };

  const label = (axis: Axis, at: number) =>
    t(axis === "x" ? "ruler.vertical" : "ruler.horizontal") +
    " " +
    rulerLabel(toRulerUnit(at * (page?.setup?.scale ?? 1), unit)) +
    " " +
    unit;
  const coords = (axis: Axis, at: number) =>
    axis === "x"
      ? { x1: at, x2: at, y1: 0, y2: page?.height }
      : { y1: at, y2: at, x1: 0, x2: page?.width };
  const enabled = interactive && visible;
  const lines =
    page &&
    visible &&
    page.ruler_guides?.map(({ axis, at }, index) => {
      if (at < 0 || at > guideLimit(page, axis)) return null;
      const moving = preview?.axis === axis && preview.from === at;
      return (
        <g
          key={index}
          data-ruler-guide={index}
          data-axis={axis}
          role="slider"
          tabIndex={enabled ? 0 : -1}
          aria-orientation={axis === "x" ? "horizontal" : "vertical"}
          aria-label={t(axis === "x" ? "ruler.vertical" : "ruler.horizontal")}
          aria-valuemin={0}
          aria-valuemax={guideLimit(page, axis)}
          aria-valuenow={at}
          aria-valuetext={label(axis, at)}
          className="group outline-none"
          opacity={moving ? 0 : 1}
          onKeyDown={(e) => {
            if (!enabled || e.metaKey || e.ctrlKey || e.altKey || e.nativeEvent.isComposing) return;
            if (
              ![
                "ArrowUp",
                "ArrowDown",
                "ArrowLeft",
                "ArrowRight",
                "Delete",
                "Backspace",
                "Escape",
              ].includes(e.key)
            )
              return;
            e.preventDefault();
            e.stopPropagation();
            const action = guideKey(page, { axis, at }, e.key, e.shiftKey);
            if (e.key === "Escape" || (action?.kind === "edit_guide" && action.to === null))
              viewport.current?.focus({ preventScroll: true });
            if (action) commit(action);
          }}
        >
          <title>{label(axis, at) + " · " + t("ruler.guideKeys")}</title>
          <line
            {...coords(axis, at)}
            strokeWidth={1 / zoom}
            pointerEvents="none"
            className="stroke-canvas-alignment opacity-70 group-focus:opacity-100 group-hover:opacity-100"
            strokeDasharray={`${5 / zoom} ${3 / zoom}`}
          />
          <line
            {...coords(axis, at)}
            strokeWidth={8 / zoom}
            pointerEvents={enabled ? "stroke" : "none"}
            className={`stroke-transparent group-focus:stroke-canvas-selection group-focus:opacity-20 ${axis === "x" ? "cursor-ew-resize" : "cursor-ns-resize"}`}
          />
        </g>
      );
    });
  return {
    start,
    press,
    track,
    lines,
    ghost: preview && !preview.returned && (
      <line
        data-guide-preview=""
        {...coords(preview.axis, preview.at)}
        strokeWidth={1 / zoom}
        pointerEvents="none"
        className="stroke-canvas-alignment"
      />
    ),
    hint: preview && (
      <div className="pointer-events-none absolute bottom-6 left-1/2 -translate-x-1/2 rounded-md bg-background px-3 py-1 text-xs text-foreground shadow">
        {preview.returned && preview.from !== null
          ? t("ruler.removeGuide")
          : label(preview.axis, preview.at)}
      </div>
    ),
  };
}
