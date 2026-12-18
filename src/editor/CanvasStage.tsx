import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import { Icon } from "@/components/icons/Icon";
import { PAGE, RULER, fitZoom, pageOrigin, rulerTicks } from "./layout";

/** 取色色带：色块 8×16，间距 1。色值是内容数据（调色板），不走界面令牌。 */
const HUES = [0, 15, 30, 45, 60, 90, 120, 150, 180, 210, 240, 270, 300, 330];
const SHADES = [72, 55, 40, 27, 15];
const GRAYS = [100, 92, 82, 70, 58, 45, 32, 18, 8, 0];
const PALETTE = [
  ...HUES.flatMap((hue) => SHADES.map((light) => `hsl(${hue} 78% ${light}%)`)),
  ...GRAYS.map((light) => `hsl(0 0% ${light}%)`),
];

function ColorStrip() {
  const { t } = useTranslation();
  return (
    <div className="flex h-colorstrip shrink-0 items-center border-t border-border bg-background">
      <button
        type="button"
        aria-label={t("library.colorStrip")}
        title={t("library.colorStrip")}
        className="flex h-full w-ruler items-center justify-center text-tertiary hover:text-foreground"
      >
        <Icon name="chevronRight" size={10} />
      </button>
      <div className="flex min-w-0 flex-1 items-center gap-px overflow-hidden px-0.5">
        {PALETTE.map((color) => (
          <button
            key={color}
            type="button"
            aria-label={color}
            title={color}
            className="h-4 w-2 shrink-0"
            style={{ backgroundColor: color }}
          />
        ))}
      </div>
      <button
        type="button"
        aria-label={t("library.colorStripSettings")}
        title={t("library.colorStripSettings")}
        className="flex h-full w-6 items-center justify-center text-foreground hover:text-primary"
      >
        <Icon name="settings" size={14} />
      </button>
    </div>
  );
}

/** 标尺刻度：页面原点为 0，向左 / 上为负。 */
function useRuler(length: number, origin: number, zoom: number) {
  return {
    minor: rulerTicks(length, origin, zoom, RULER.minor),
    major: rulerTicks(length, origin, zoom, RULER.major),
    labels: rulerTicks(length, origin, zoom, RULER.label),
  };
}

function HRuler({ width, origin, zoom }: { width: number; origin: number; zoom: number }) {
  const { minor, major, labels } = useRuler(width, origin, zoom);
  return (
    <svg width={width} height={21} className="shrink-0 block" aria-hidden="true">
      <rect width={width} height={21} className="fill-background" />
      {minor.map((v) => {
        const x = origin + v * zoom;
        return (
          <line
            key={`m${v}`}
            x1={x}
            x2={x}
            y1={12}
            y2={21}
            className="stroke-icon-gray"
            strokeWidth={0.5}
          />
        );
      })}
      {major.map((v) => {
        const x = origin + v * zoom;
        return (
          <line
            key={`M${v}`}
            x1={x}
            x2={x}
            y1={8}
            y2={21}
            className="stroke-icon-gray"
            strokeWidth={0.5}
          />
        );
      })}
      {labels.map((v) => (
        <text key={`l${v}`} x={origin + v * zoom + 3} y={10} fontSize={9} className="fill-tertiary">
          {v}
        </text>
      ))}
    </svg>
  );
}

function VRuler({ height, origin, zoom }: { height: number; origin: number; zoom: number }) {
  const { minor, major, labels } = useRuler(height, origin, zoom);
  return (
    <svg width={21} height={height} className="block shrink-0" aria-hidden="true">
      <rect width={21} height={height} className="fill-background" />
      {minor.map((v) => {
        const y = origin + v * zoom;
        return (
          <line
            key={`m${v}`}
            x1={12}
            x2={21}
            y1={y}
            y2={y}
            className="stroke-icon-gray"
            strokeWidth={0.5}
          />
        );
      })}
      {major.map((v) => {
        const y = origin + v * zoom;
        return (
          <line
            key={`M${v}`}
            x1={8}
            x2={21}
            y1={y}
            y2={y}
            className="stroke-icon-gray"
            strokeWidth={0.5}
          />
        );
      })}
      {labels.map((v) => (
        <text key={`l${v}`} x={2} y={origin + v * zoom + 9} fontSize={9} className="fill-tertiary">
          {v}
        </text>
      ))}
    </svg>
  );
}

/** 模拟滚动条滑块（静态外壳阶段不滚动）。 */
function ScrollThumb({ vertical }: { vertical?: boolean }) {
  return (
    <div className={vertical ? "absolute inset-y-0 right-0 w-scrollbar" : "h-scrollbar w-full"}>
      <div
        className={
          vertical
            ? "absolute left-1/2 top-8 h-1/3 w-1.5 -translate-x-1/2 rounded-full bg-scrollbar-thumb"
            : "absolute left-1/2 top-1/2 h-1.5 w-1/4 -translate-x-1/2 -translate-y-1/2 rounded-full bg-scrollbar-thumb"
        }
      />
    </div>
  );
}

export interface CanvasStageProps {
  zoom: number;
  onZoomChange: (zoom: number) => void;
}

/** 画布：标尺 + 工作区 + 居中的空白页 + 滚动条 + 取色色带。静态外壳阶段不响应指针。 */
export function CanvasStage({ zoom, onZoomChange }: CanvasStageProps) {
  const [size, setSize] = useState({ width: 0, height: 0 });
  const viewportRef = useRef<HTMLDivElement>(null);

  useLayoutEffect(() => {
    const el = viewportRef.current;
    if (!el) return;
    const update = () => setSize({ width: el.clientWidth, height: el.clientHeight });
    update();
    const observer = new ResizeObserver(update);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  // 首次拿到视口尺寸时按整页适配；用户之后调整缩放不再被覆盖。
  const fitted = useRef(false);
  useEffect(() => {
    if (fitted.current || size.width === 0) return;
    fitted.current = true;
    onZoomChange(fitZoom(size.width, size.height));
  }, [size, onZoomChange]);

  const origin = pageOrigin(size.width, size.height, zoom);
  return (
    <div className="flex min-w-0 flex-1 flex-col border-l border-border bg-background">
      <div className="flex min-h-0 flex-1">
        <div className="flex w-ruler shrink-0 flex-col border-r border-border">
          <div className="h-ruler shrink-0 border-b border-border" />
          <VRuler height={size.height} origin={origin.y} zoom={zoom} />
        </div>
        <div className="flex min-w-0 flex-1 flex-col">
          <div className="shrink-0 overflow-hidden border-b border-border">
            <HRuler width={size.width} origin={origin.x} zoom={zoom} />
          </div>
          <div
            ref={viewportRef}
            className="relative min-h-0 flex-1 overflow-hidden bg-canvas-workspace"
          >
            <div
              className="absolute bg-canvas-paper shadow-md"
              style={{
                left: origin.x,
                top: origin.y,
                width: PAGE.width * zoom,
                height: PAGE.height * zoom,
              }}
            />
            <ScrollThumb vertical />
          </div>
        </div>
      </div>
      <div className="relative shrink-0 border-t border-border bg-background">
        <ScrollThumb />
      </div>
      <ColorStrip />
    </div>
  );
}
