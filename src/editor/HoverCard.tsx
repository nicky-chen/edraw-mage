import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from "react";
import { useTranslation } from "react-i18next";

import { hoverTipOf } from "@/lib/hoverTip";
import type { RenderItem } from "@/lib/types/bindings/RenderItem";

/** 指针停在图形上这么久才出卡片（随手划过不弹）。 */
export const HOVER_CARD_MS = 600;
/** 卡片离指针的距离与离视口边缘的最小留白（px）。 */
const GAP = 14;
const MARGIN = 8;

interface Spot {
  id: string;
  /** 指针相对视口左上角的位置。 */
  x: number;
  y: number;
}

/**
 * 悬停卡片：指针在同一个图形上停住一会儿，就在旁边显示它的提示（自定义文字，没有就列属性）。
 * 只在画布空闲时工作——按着键、手势中、编辑文字中都收起；停在角标上也让路（角标自带原生提示）。
 * 自己挂在视口上听指针移动，不改画布的手势处理。
 */
export function HoverCard({
  viewportRef,
  items,
  enabled,
}: {
  viewportRef: RefObject<HTMLDivElement | null>;
  items: RenderItem[] | undefined;
  enabled: boolean;
}) {
  const { t } = useTranslation();
  // 指针监听只在挂载时挂一次，期间场景每帧都在换：监听里读最新的一份
  const latest = useRef(items);
  useEffect(() => {
    latest.current = items;
  }, [items]);
  const [spot, setSpot] = useState<Spot | null>(null);
  const card = useRef<HTMLDivElement>(null);
  /** 卡片与视口（去掉留白）的尺寸：卡片贴边不出视口。 */
  const [layout, setLayout] = useState({ width: 0, height: 0, roomWidth: 0, roomHeight: 0 });

  useEffect(() => {
    const viewport = viewportRef.current;
    if (!viewport || !enabled) {
      setSpot(null);
      return;
    }
    let timer = 0;
    /** 正在计时的元素与卡片正显示的元素。 */
    let armed: string | null = null;
    let shown: string | null = null;
    const hide = () => {
      window.clearTimeout(timer);
      armed = null;
      if (shown) {
        shown = null;
        setSpot(null);
      }
    };
    const onMove = (event: PointerEvent) => {
      if (event.buttons !== 0) return hide();
      const target = event.target instanceof Element ? event.target : null;
      const id = target?.closest("[data-element-id]")?.getAttribute("data-element-id");
      if (!id || target?.closest("[data-badge]")) return hide();
      const item = latest.current?.find((candidate) => candidate.id === id);
      if (!item || !hoverTipOf(item)) return hide();
      const rect = viewport.getBoundingClientRect();
      const at: Spot = { id, x: event.clientX - rect.left, y: event.clientY - rect.top };
      // 卡片已经出来了：同一个图形上挪动，卡片跟着指针走
      if (shown === id) {
        setSpot(at);
        return;
      }
      if (armed !== id) {
        window.clearTimeout(timer);
        armed = id;
        timer = window.setTimeout(() => {
          shown = id;
          armed = null;
          setSpot(at);
        }, HOVER_CARD_MS);
      }
    };
    viewport.addEventListener("pointermove", onMove);
    viewport.addEventListener("pointerleave", hide);
    viewport.addEventListener("pointerdown", hide);
    return () => {
      window.clearTimeout(timer);
      viewport.removeEventListener("pointermove", onMove);
      viewport.removeEventListener("pointerleave", hide);
      viewport.removeEventListener("pointerdown", hide);
    };
  }, [viewportRef, enabled]);

  const item = spot && items?.find((candidate) => candidate.id === spot.id);
  const tip = item && hoverTipOf(item);
  const rows = tip?.rows.length ?? 0;
  // 量卡片与视口的尺寸（没变就不重排），卡片才好贴边不出视口
  useLayoutEffect(() => {
    const element = card.current;
    if (!element) return;
    const viewport = viewportRef.current;
    const next = {
      width: element.offsetWidth,
      height: element.offsetHeight,
      roomWidth: (viewport?.clientWidth ?? 0) - MARGIN,
      roomHeight: (viewport?.clientHeight ?? 0) - MARGIN,
    };
    setLayout((current) =>
      current.width === next.width &&
      current.height === next.height &&
      current.roomWidth === next.roomWidth &&
      current.roomHeight === next.roomHeight
        ? current
        : next,
    );
  }, [spot, tip?.text, rows, viewportRef]);
  if (!spot || !tip) return null;
  const left = Math.max(MARGIN, Math.min(spot.x + GAP, layout.roomWidth - layout.width));
  const top = Math.max(MARGIN, Math.min(spot.y + GAP, layout.roomHeight - layout.height));
  return (
    <div
      ref={card}
      role="tooltip"
      data-hover-card=""
      className="pointer-events-none absolute z-30 max-w-xs break-words rounded-md border border-border bg-background px-2.5 py-1.5 text-xs text-foreground shadow-lg"
      style={{ left, top }}
    >
      {tip.text && <div className="whitespace-pre-wrap">{tip.text}</div>}
      {tip.rows.length > 0 && (
        <dl
          className={tip.text ? "mt-1 border-t border-border pt-1" : undefined}
          aria-label={t("hoverCard.properties")}
        >
          {tip.rows.map(([name, value]) => (
            <div key={name} className="flex gap-2">
              <dt className="shrink-0 text-muted-foreground">{name}</dt>
              <dd className="min-w-0">{value}</dd>
            </div>
          ))}
        </dl>
      )}
    </div>
  );
}
