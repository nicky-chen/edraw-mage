import { selectionToolbarPosition } from "./layout";
import { useEditorActions } from "@/lib/editorActions";
import {
  createContext,
  useContext,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
  type PointerEvent,
} from "react";
import { useTranslation } from "react-i18next";
import { ChevronsDownUp, ChevronsUpDown, GripVertical, Pin, PinOff } from "lucide-react";
import { Button } from "@/components/ui/button";

type Position = { x: number; y: number };
export const ToolbarViewport = createContext<{ origin: Position; zoom: number } | undefined>(
  undefined,
);
export type ToolbarPlacement = { compact: boolean; position?: Position };
export type ToolbarProps = {
  bar: ToolbarPlacement;
  updateBar: (value: ToolbarPlacement) => void;
  dockBelow: boolean;
};

export function ToolbarFrame({
  bar,
  updateBar,
  dockBelow,
  label,
  children,
  format,
  floating,
}: ToolbarProps & {
  label: string;
  children: ReactNode;
  format?: boolean;
  floating?: "focus" | "zoom";
}) {
  const { t } = useTranslation();
  const { scene } = useEditorActions();
  const { origin, zoom = 1 } = useContext(ToolbarViewport) ?? {};
  const bounds = scene?.selection?.geometry.bounds;
  const items = scene?.items;
  const pinned = !!bar.position;
  const pinLabel = t(pinned ? "interaction.unpinTools" : "interaction.pinTools");
  const sizeLabel = t(bar.compact ? "interaction.expandTools" : "interaction.minimizeTools");
  const PinIcon = pinned ? PinOff : Pin;
  const SizeIcon = bar.compact ? ChevronsUpDown : ChevronsDownUp;
  const root = useRef<HTMLDivElement>(null);
  const drag = useRef<{ pointer: number; offset: Position } | null>(null);
  const [preview, setPreview] = useState<Position>();
  const placeRef = useRef<() => void>(() => {});
  // 使用实际视口，跟随标尺、侧栏、滚动条和色带的收展，不改变用户指定的位置。
  useLayoutEffect(() => {
    const node = root.current!;
    const requested = preview ?? bar.position;
    const stage = node.parentElement!;
    const viewport = stage.querySelector("[data-canvas-viewport]") ?? stage;
    placeRef.current = () => {
      const area = viewport.getBoundingClientRect();
      const parent = stage.getBoundingClientRect();
      if (!area.width || !area.height) return;
      const gap = 4;
      const left = area.left - parent.left + gap;
      const top = area.top - parent.top + gap;
      node.style.maxWidth = Math.max(0, area.width - gap * 2) + "px";
      node.style.maxHeight = Math.max(0, area.height - gap * 2) + "px";
      const box = node.getBoundingClientRect();
      const right = area.right - parent.left - gap - box.width;
      const bottom = area.bottom - parent.top - gap - box.height;
      const auto =
        !requested && origin && bounds && items
          ? selectionToolbarPosition(bounds, origin, zoom, area, box, items)
          : undefined;
      const x =
        requested?.x ??
        (floating === "focus"
          ? left + Math.min(72, area.width * 0.05)
          : floating === "zoom"
            ? right
            : auto
              ? area.left - parent.left + auto.x
              : (left + right) / 2);
      const y =
        requested?.y ??
        (floating === "focus"
          ? top + Math.min(72, area.height * 0.1)
          : auto
            ? area.top - parent.top + auto.y
            : dockBelow
              ? bottom
              : top);
      node.style.left = Math.max(left, Math.min(right, x)) + "px";
      node.style.top = Math.max(top, Math.min(bottom, y)) + "px";
      node.toggleAttribute("data-low", y > bottom - 48);
    };
    placeRef.current();
  }, [preview, bar, dockBelow, floating, bounds, origin, zoom, items]);
  useLayoutEffect(() => {
    const node = root.current!;
    const viewport =
      node.parentElement!.querySelector("[data-canvas-viewport]") ?? node.parentElement!;
    // WebKit 不允许在尺寸通知中再次改变被观察节点的换行宽度。
    let frame = 0;
    const observer = new ResizeObserver(() => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => placeRef.current());
    });
    observer.observe(viewport);
    observer.observe(node);
    return () => {
      observer.disconnect();
      cancelAnimationFrame(frame);
    };
  }, []);

  const position = (event: PointerEvent, offset: Position) => {
    const stage = root.current!.parentElement!.getBoundingClientRect();
    return { x: event.clientX - stage.left - offset.x, y: event.clientY - stage.top - offset.y };
  };
  const cancel = () => {
    drag.current = null;
    setPreview(undefined);
  };
  return (
    <div
      ref={root}
      role="toolbar"
      data-selection-tools={floating ? undefined : ""}
      data-focus-tools={floating === "focus" ? "" : undefined}
      data-focus-zoom={floating === "zoom" ? "" : undefined}
      aria-orientation={floating === "focus" ? "vertical" : "horizontal"}
      data-format-tools={format ? "" : undefined}
      data-compact={bar.compact}
      data-pinned={pinned}
      aria-label={label}
      className={
        floating === "focus"
          ? "absolute z-10 flex w-max flex-col items-center gap-2 rounded-lg border bg-background p-1 text-xs shadow-md"
          : floating === "zoom"
            ? "absolute z-10 flex w-max items-center rounded-lg border bg-background p-1 text-xs shadow-md"
            : "absolute z-10 flex w-max flex-wrap justify-center overflow-auto rounded-lg border bg-background p-1 text-xs"
      }
    >
      {(floating || pinned) && (
        <Button
          variant="ghost"
          size="sm"
          data-toolbar-grip=""
          title={t("interaction.dragTools")}
          aria-label={t("interaction.dragTools")}
          className="cursor-grab touch-none select-none px-1 text-muted-foreground active:cursor-grabbing"
          onPointerDown={(e) => {
            if (e.button !== 0 || drag.current) return;
            e.preventDefault();
            const box = root.current!.getBoundingClientRect();
            e.currentTarget.focus({ preventScroll: true });
            e.currentTarget.setPointerCapture(e.pointerId);
            drag.current = {
              pointer: e.pointerId,
              offset: { x: e.clientX - box.left, y: e.clientY - box.top },
            };
          }}
          onPointerMove={(e) => {
            if (drag.current?.pointer === e.pointerId) setPreview(position(e, drag.current.offset));
          }}
          onPointerUp={(e) => {
            if (drag.current?.pointer !== e.pointerId) return;
            updateBar({ ...bar, position: position(e, drag.current.offset) });
            cancel();
          }}
          onLostPointerCapture={cancel}
          onPointerCancel={cancel}
          onKeyDown={(e) => {
            const step = e.shiftKey ? 10 : 1;
            const dx = e.key === "ArrowLeft" ? -step : e.key === "ArrowRight" ? step : 0;
            const dy = e.key === "ArrowUp" ? -step : e.key === "ArrowDown" ? step : 0;
            if (!dx && !dy && !drag.current) return;
            e.preventDefault();
            e.stopPropagation();
            if (drag.current) {
              if (e.key === "Escape") {
                e.currentTarget.releasePointerCapture(drag.current.pointer);
                cancel();
              }
              return;
            }
            const node = root.current!;
            updateBar({ ...bar, position: { x: node.offsetLeft + dx, y: node.offsetTop + dy } });
          }}
        >
          <GripVertical className={floating === "focus" ? "rotate-90" : undefined} size={16} />
        </Button>
      )}
      {children}
      {!floating && (
        <div data-selection-controls="" className="flex flex-col border-l">
          <Button
            title={pinLabel}
            aria-label={pinLabel}
            aria-pressed={pinned}
            variant="ghost"
            size="sm"
            className="px-2 aria-pressed:text-primary"
            onClick={() => {
              const node = root.current!;
              updateBar({
                compact: bar.compact,
                position: pinned ? undefined : { x: node.offsetLeft, y: node.offsetTop },
              });
            }}
          >
            <PinIcon size={14} />
          </Button>
          <Button
            title={sizeLabel}
            aria-label={sizeLabel}
            aria-expanded={!bar.compact}
            variant="ghost"
            size="sm"
            className="px-2"
            onClick={() => updateBar({ ...bar, compact: !bar.compact })}
          >
            <SizeIcon size={14} />
          </Button>
        </div>
      )}
    </div>
  );
}
