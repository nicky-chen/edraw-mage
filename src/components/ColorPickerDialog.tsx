import { useEffect, useRef, useState, type KeyboardEvent, type PointerEvent } from "react";
import { createPortal } from "react-dom";
import { useTranslation } from "react-i18next";

import documentColors from "@/lib/documentColors.json";
import { pushRecentColor } from "@/lib/recentColors";
import { cn } from "@/lib/utils";

import { Button } from "./ui/button";
import { Modal } from "./ui/Modal";

export interface ColorPickerDialogProps {
  /** 对话框标题。 */
  title: string;
  /** 打开时的初始颜色（十六进制）；`null` 从黑色开始。 */
  value: string | null;
  /** 预设色板；默认文档色板。 */
  presets?: readonly string[];
  /** 确定：给出规范化的 `#rrggbb`（小写），并已记进最近使用颜色。 */
  onConfirm: (color: string) => void;
  /** 取消、Esc 或点遮罩关闭。 */
  onClose: () => void;
}

interface Rgb {
  r: number;
  g: number;
  b: number;
}

/** 色相 0–360°，饱和度 / 明度 0–1。 */
interface Hsv {
  h: number;
  s: number;
  v: number;
}

const clamp01 = (value: number) => Math.min(1, Math.max(0, value));

function hsvToRgb({ h, s, v }: Hsv): Rgb {
  const chroma = v * s;
  const sector = ((((h % 360) + 360) % 360) / 60) % 6;
  const secondary = chroma * (1 - Math.abs((sector % 2) - 1));
  const [r, g, b] =
    sector < 1
      ? [chroma, secondary, 0]
      : sector < 2
        ? [secondary, chroma, 0]
        : sector < 3
          ? [0, chroma, secondary]
          : sector < 4
            ? [0, secondary, chroma]
            : sector < 5
              ? [secondary, 0, chroma]
              : [chroma, 0, secondary];
  const lift = v - chroma;
  return {
    r: Math.round((r + lift) * 255),
    g: Math.round((g + lift) * 255),
    b: Math.round((b + lift) * 255),
  };
}

function rgbToHsv({ r, g, b }: Rgb): Hsv {
  const max = Math.max(r, g, b) / 255;
  const min = Math.min(r, g, b) / 255;
  const delta = max - min;
  let h = 0;
  if (delta > 0) {
    if (max === r / 255) h = ((g - b) / 255 / delta) % 6;
    else if (max === g / 255) h = (b - r) / 255 / delta + 2;
    else h = (r - g) / 255 / delta + 4;
    h *= 60;
    if (h < 0) h += 360;
  }
  return { h, s: max === 0 ? 0 : delta / max, v: max };
}

const toHex = ({ r, g, b }: Rgb) =>
  `#${[r, g, b].map((channel) => channel.toString(16).padStart(2, "0")).join("")}`;

/** 解析十六进制颜色：`rgb` / `rrggbb`，`#` 可省，字母不分大小写。 */
function parseHex(text: string): Rgb | null {
  const match = /^#?([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(text.trim());
  if (!match) return null;
  const digits =
    match[1].length === 3 ? [...match[1]].map((digit) => digit + digit).join("") : match[1];
  const value = Number.parseInt(digits, 16);
  return { r: (value >> 16) & 255, g: (value >> 8) & 255, b: value & 255 };
}

/** 方向键一步调多少：普通 2%，按住 Shift 10%。 */
const KEY_STEP = 0.02;
const KEY_BIG_STEP = 0.1;
/** 色相方向键一步（度）。 */
const HUE_STEP = 1;
const HUE_BIG_STEP = 10;

/**
 * 取色器对话框：色域（饱和度 × 明度）+ 色相条 + 十六进制输入 + 预设色板，确定 / 取消。
 * 确定时把颜色记进最近使用颜色再回调。色域与色相条都能用键盘：方向键微调，按住 Shift 走大步。
 * 整个对话框挂到 body 下（铺满窗口），从功能区的下拉里打开也不会被分组框住。
 */
export function ColorPickerDialog({
  title,
  value,
  presets = documentColors.palette,
  onConfirm,
  onClose,
}: ColorPickerDialogProps) {
  const { t } = useTranslation();
  const [hsv, setHsv] = useState<Hsv>(() => {
    const rgb = parseHex(value ?? "") ?? { r: 0, g: 0, b: 0 };
    return rgbToHsv(rgb);
  });
  const [dragging, setDragging] = useState(false);
  const [hueDragging, setHueDragging] = useState(false);
  const [hexError, setHexError] = useState(false);
  const areaRef = useRef<HTMLDivElement>(null);
  const hueRef = useRef<HTMLDivElement>(null);
  const hexRef = useRef<HTMLInputElement>(null);
  const hex = toHex(hsvToRgb(hsv));
  const hexErrorId = "color-picker-hex-error";

  // 色域 / 色相 / 预设改了颜色：十六进制输入框跟着显示（它不靠 React 刷新值，见下方输入框的说明）。
  // 正在输入的时候不打断
  useEffect(() => {
    const input = hexRef.current;
    if (input && document.activeElement !== input) input.value = hex;
  }, [hex]);

  /** 指针在色域里的位置 → 饱和度 / 明度。 */
  const pickArea = (clientX: number, clientY: number) => {
    const rect = areaRef.current?.getBoundingClientRect();
    // 没有布局（测试环境）时不动颜色
    if (!rect || rect.width === 0 || rect.height === 0) return;
    setHsv((prev) => ({
      ...prev,
      s: clamp01((clientX - rect.left) / rect.width),
      v: 1 - clamp01((clientY - rect.top) / rect.height),
    }));
  };
  /** 指针在色相条上的位置 → 色相。 */
  const pickHue = (clientY: number) => {
    const rect = hueRef.current?.getBoundingClientRect();
    if (!rect || rect.height === 0) return;
    setHsv((prev) => ({ ...prev, h: clamp01((clientY - rect.top) / rect.height) * 360 }));
  };

  const onAreaPointerDown = (event: PointerEvent<HTMLDivElement>) => {
    event.currentTarget.setPointerCapture(event.pointerId);
    setDragging(true);
    pickArea(event.clientX, event.clientY);
  };
  const onAreaPointerMove = (event: PointerEvent<HTMLDivElement>) => {
    if (dragging) pickArea(event.clientX, event.clientY);
  };
  const onHuePointerDown = (event: PointerEvent<HTMLDivElement>) => {
    event.currentTarget.setPointerCapture(event.pointerId);
    setHueDragging(true);
    pickHue(event.clientY);
  };
  const onHuePointerMove = (event: PointerEvent<HTMLDivElement>) => {
    if (hueDragging) pickHue(event.clientY);
  };

  /** 应用十六进制输入框里的文字：合法就换色并把写法规范成小写，非法留着并提示。 */
  const applyHex = () => {
    const input = hexRef.current;
    if (!input) return;
    const rgb = parseHex(input.value);
    if (!rgb) {
      // 空输入不算错：退回当前颜色
      if (input.value.trim() === "") {
        input.value = hex;
        setHexError(false);
      } else {
        setHexError(true);
      }
      return;
    }
    setHsv(rgbToHsv(rgb));
    input.value = toHex(rgb);
    setHexError(false);
  };
  // 回车换色后把焦点还给输入框：对话框每次渲染都会把焦点收回到自己身上（见 Modal）
  const applyHexAndRefocus = () => {
    applyHex();
    window.setTimeout(() => hexRef.current?.focus(), 0);
  };

  const onAreaKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const step = event.shiftKey ? KEY_BIG_STEP : KEY_STEP;
    const next: Partial<Hsv> = {};
    if (event.key === "ArrowLeft") next.s = clamp01(hsv.s - step);
    else if (event.key === "ArrowRight") next.s = clamp01(hsv.s + step);
    else if (event.key === "ArrowUp") next.v = clamp01(hsv.v + step);
    else if (event.key === "ArrowDown") next.v = clamp01(hsv.v - step);
    else return;
    event.preventDefault();
    setHsv((prev) => ({ ...prev, ...next }));
  };
  const onHueKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const step = event.shiftKey ? HUE_BIG_STEP : HUE_STEP;
    let h = hsv.h;
    if (event.key === "ArrowLeft" || event.key === "ArrowDown") h -= step;
    else if (event.key === "ArrowRight" || event.key === "ArrowUp") h += step;
    else if (event.key === "Home") h = 0;
    else if (event.key === "End") h = 360;
    else return;
    event.preventDefault();
    setHsv((prev) => ({ ...prev, h: Math.min(360, Math.max(0, h)) }));
  };

  // 对话框要铺满整个窗口。它通常从功能区里的按钮打开，而功能区的分组是定位元素：
  // 直接渲染在调用处，遮罩和对话框会被框在那一小块分组里，还要被面板的横向滚动裁掉。
  // 所以挂到 body 下——Modal 的 inset-0 在这里才是整个窗口
  return createPortal(
    <Modal title={title} onClose={onClose}>
      <div className="flex gap-4 p-4">
        {/* 色域：横向白 → 纯色相，再叠一层从下往上的黑 */}
        <div
          ref={areaRef}
          role="group"
          tabIndex={0}
          aria-label={`${t("color.area")}：${t("color.saturation")} ${Math.round(hsv.s * 100)}%，${t("color.brightness")} ${Math.round(hsv.v * 100)}%，${hex}`}
          onPointerDown={onAreaPointerDown}
          onPointerMove={onAreaPointerMove}
          onPointerUp={() => setDragging(false)}
          onPointerCancel={() => setDragging(false)}
          onKeyDown={onAreaKeyDown}
          className="relative h-40 w-56 cursor-crosshair touch-none rounded-sm border border-border outline-none focus-visible:ring-2 focus-visible:ring-ring"
          style={{
            background: `linear-gradient(to top, hsl(0 0% 0%), transparent), linear-gradient(to right, hsl(0 0% 100%), hsl(${hsv.h} 100% 50%))`,
          }}
        >
          <span
            aria-hidden="true"
            className={cn(
              "pointer-events-none absolute h-3 w-3 -translate-x-1/2 -translate-y-1/2 rounded-full border border-background ring-1 ring-foreground",
            )}
            style={{
              left: `${hsv.s * 100}%`,
              top: `${(1 - hsv.v) * 100}%`,
              backgroundColor: hex,
            }}
          />
        </div>
        {/* 色相条 */}
        <div
          ref={hueRef}
          role="slider"
          tabIndex={0}
          aria-label={t("color.hue")}
          aria-orientation="vertical"
          aria-valuemin={0}
          aria-valuemax={360}
          aria-valuenow={Math.round(hsv.h)}
          aria-valuetext={`${Math.round(hsv.h)}°`}
          onPointerDown={onHuePointerDown}
          onPointerMove={onHuePointerMove}
          onPointerUp={() => setHueDragging(false)}
          onPointerCancel={() => setHueDragging(false)}
          onKeyDown={onHueKeyDown}
          className="relative h-40 w-3 cursor-pointer touch-none rounded-sm border border-border outline-none focus-visible:ring-2 focus-visible:ring-ring"
          style={{
            background:
              "linear-gradient(to bottom, hsl(0 100% 50%), hsl(60 100% 50%), hsl(120 100% 50%), hsl(180 100% 50%), hsl(240 100% 50%), hsl(300 100% 50%), hsl(360 100% 50%))",
          }}
        >
          <span
            aria-hidden="true"
            className="pointer-events-none absolute left-0 h-2 w-full -translate-y-1/2 rounded-sm border border-background ring-1 ring-foreground"
            style={{ top: `${(hsv.h / 360) * 100}%`, backgroundColor: `hsl(${hsv.h} 100% 50%)` }}
          />
        </div>
        <div className="flex w-32 flex-col gap-3">
          <div
            role="img"
            aria-label={t("color.preview")}
            className="h-10 w-full rounded-sm border border-border"
            style={{ backgroundColor: hex }}
          />
          <div className="flex items-center gap-1 text-xs text-foreground">
            <span className="shrink-0">{t("color.hex")}</span>
            {/* 输入框不走 React 刷新值：对话框每次渲染都会把焦点收回自己身上（见 Modal 的 ref），
                受控输入打一个字焦点就丢。回车 / 失焦时才解析，改完由上面的 effect 同步显示 */}
            <input
              ref={hexRef}
              type="text"
              defaultValue={hex}
              aria-label={t("color.hex")}
              aria-invalid={hexError || undefined}
              aria-describedby={hexError ? hexErrorId : undefined}
              spellCheck={false}
              onBlur={applyHex}
              onKeyDown={(event) => {
                if (event.key === "Enter") applyHexAndRefocus();
              }}
              className="h-6 w-full min-w-0 rounded-sm border border-border bg-background px-1.5 font-mono text-xs uppercase text-foreground outline-none focus:border-primary"
            />
          </div>
          {hexError && (
            <p id={hexErrorId} role="alert" className="-mt-2 text-xs text-destructive">
              {t("color.hexInvalid")}
            </p>
          )}
          <div>
            <div className="pb-1 text-xs text-tertiary">{t("color.presets")}</div>
            <div role="group" aria-label={t("color.presets")} className="grid grid-cols-5 gap-1">
              {presets.map((preset) => (
                <button
                  key={preset}
                  type="button"
                  title={preset}
                  aria-label={preset}
                  aria-pressed={preset.toLowerCase() === hex}
                  onClick={() => {
                    const rgb = parseHex(preset);
                    if (rgb) setHsv(rgbToHsv(rgb));
                  }}
                  className={cn(
                    "h-4 w-4 rounded-sm border border-border hover:ring-1 hover:ring-primary",
                    preset.toLowerCase() === hex && "ring-1 ring-primary hover:ring-primary",
                  )}
                >
                  <span
                    className="block h-full w-full rounded-sm"
                    style={{ backgroundColor: preset }}
                  />
                </button>
              ))}
            </div>
          </div>
        </div>
      </div>
      <div className="flex justify-end gap-2 border-t border-border px-4 py-3">
        <Button variant="outline" size="sm" onClick={onClose}>
          {t("color.cancel")}
        </Button>
        <Button
          size="sm"
          onClick={() => {
            pushRecentColor(hex);
            onConfirm(hex);
          }}
        >
          {t("color.ok")}
        </Button>
      </div>
    </Modal>,
    document.body,
  );
}
