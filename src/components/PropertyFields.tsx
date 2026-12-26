import type { FillTone } from "@/lib/types/bindings/FillTone";
import { useCallback, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useTranslation } from "react-i18next";
import { ColorPickerDialog } from "./ColorPickerDialog";
import { ColorMenu } from "./ColorMenu";
import { PaletteGrid } from "./PaletteGrid";
import { NumberField } from "./ui/NumberField";

export function PropertyColor({
  compact,
  label: customLabel,
  color,
  mixed,
  themeColors,
  onPick,
}: {
  compact?: "auto" | "color";
  label?: string;
  color: string;
  mixed?: boolean;
  themeColors: readonly string[];
  onPick: (color: string, tone?: FillTone) => void;
}) {
  const { t } = useTranslation();
  const [open, setOpen] = useState<"grid" | "dialog" | null>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const label = customLabel ?? t("ribbon.style.color");
  const close = useCallback(() => {
    setOpen(null);
    trigger.current?.focus({ preventScroll: true });
  }, []);
  const pick = (value: string, tone?: FillTone) => {
    close();
    if (tone) onPick(value, tone);
    else onPick(value);
  };
  useLayoutEffect(() => {
    const anchor = trigger.current,
      panel = menu.current;
    if (!anchor || !panel || open !== "grid") return;
    const place = () => {
      const box = anchor.getBoundingClientRect();
      panel.style.maxHeight = Math.max(0, window.innerHeight - 16) + "px";
      const below = window.innerHeight - panel.offsetHeight - 8;
      panel.style.left =
        Math.max(8, Math.min(box.right, window.innerWidth - 8) - panel.offsetWidth) + "px";
      panel.style.top =
        Math.max(
          8,
          box.bottom + 4 <= below
            ? box.bottom + 4
            : Math.min(below, box.top - panel.offsetHeight - 4),
        ) + "px";
    };
    place();
    const buttons = () => Array.from(panel.querySelectorAll("button"));
    (panel.querySelector<HTMLButtonElement>('[aria-pressed="true"]') ?? buttons()[0])?.focus({
      preventScroll: true,
    });
    const dismiss = (event: Event) => {
      if (!panel.contains(event.target as Node) && !anchor.contains(event.target as Node))
        setOpen(null);
    };
    const key = (event: KeyboardEvent) => {
      const steps: Record<string, number> = {
        ArrowLeft: -1,
        ArrowRight: 1,
        ArrowUp: -10,
        ArrowDown: 10,
      };
      if (event.key !== "Escape" && !Object.hasOwn(steps, event.key)) return;
      event.preventDefault();
      event.stopPropagation();
      if (event.key === "Escape") return close();
      const items = buttons();
      const index = items.indexOf(document.activeElement as HTMLButtonElement);
      const next = index + steps[event.key]!;
      items[Math.min(items.length - 1, Math.max(0, next))]?.focus();
    };
    window.addEventListener("resize", place);
    window.addEventListener("scroll", place, true);
    document.addEventListener("pointerdown", dismiss, true);
    document.addEventListener("focusin", dismiss, true);
    document.addEventListener("keydown", key, true);
    return () => {
      window.removeEventListener("resize", place);
      window.removeEventListener("scroll", place, true);
      document.removeEventListener("pointerdown", dismiss, true);
      document.removeEventListener("focusin", dismiss, true);
      document.removeEventListener("keydown", key, true);
    };
  }, [open, close]);
  return (
    <div className={compact ? "shrink-0" : "flex h-6 items-center justify-between text-menu"}>
      {!compact && <span>{label}</span>}
      <button
        ref={trigger}
        type="button"
        aria-label={label}
        title={compact === "auto" ? label : mixed ? t("ribbon.style.mixedValues") : color}
        aria-expanded={open === "grid"}
        aria-haspopup="menu"
        className={
          compact
            ? "flex size-7 items-center justify-center rounded-sm border border-border hover:border-primary aria-expanded:border-primary"
            : "h-6 w-16 rounded-md border border-border p-0.5 hover:border-primary"
        }
        onClick={() => setOpen(open ? null : "grid")}
      >
        {compact ? (
          <span
            aria-hidden
            className="size-4 rounded-full border border-border"
            style={
              compact === "auto"
                ? {
                    background:
                      "conic-gradient(" + themeColors.join(",") + "," + themeColors[0] + ")",
                  }
                : { backgroundColor: color }
            }
          />
        ) : mixed ? (
          "—"
        ) : (
          <span
            className="block h-full rounded-sm border border-border"
            style={{ backgroundColor: color }}
          />
        )}
      </button>
      {open === "grid" &&
        createPortal(
          <div
            ref={menu}
            role="menu"
            aria-label={label}
            className="fixed z-50 w-gallery overflow-auto rounded-md bg-background pb-2 text-menu shadow-md ring-1 ring-border/50"
          >
            {compact ? (
              <ColorMenu
                value={compact === "auto" ? null : color}
                onChange={(value) => {
                  if (value) pick(value);
                }}
                onMore={() => setOpen("dialog")}
              />
            ) : (
              <PaletteGrid
                current={mixed ? null : color}
                themeColors={themeColors}
                onColor={pick}
                onMore={() => setOpen("dialog")}
              />
            )}
          </div>,
          document.body,
        )}
      {open === "dialog" && (
        <ColorPickerDialog
          title={t("color.pickerTitle")}
          value={color}
          onConfirm={pick}
          onClose={close}
        />
      )}
    </div>
  );
}

/** 指针拖动仅更新读数。松手提交一次，取消和失焦丢弃草稿。 */
export function PropertyPercent({
  label,
  value,
  mixed,
  min = 0,
  max = 100,
  suffix = "%",
  onCommit,
}: {
  label: string;
  value: number;
  mixed?: boolean;
  min?: number;
  max?: number;
  suffix?: string;
  onCommit: (value: number) => void;
}) {
  const [draft, setDraft] = useState<number | null>(null);
  // 原生滑块自己跟踪鼠标。显式捕获会让 WebKit 仅发送按下时的 input。
  const slider = useRef<HTMLInputElement>(null);
  useLayoutEffect(() => {
    if (draft === null) return;
    const cancel = () => setDraft(null);
    const releaseOutside = (event: PointerEvent) => {
      if (event.target === slider.current) return;
      if (draft !== value) onCommit(draft);
      cancel();
    };
    window.addEventListener("pointerup", releaseOutside);
    window.addEventListener("blur", cancel);
    return () => {
      window.removeEventListener("pointerup", releaseOutside);
      window.removeEventListener("blur", cancel);
    };
  }, [draft, onCommit, value]);
  const shown = draft ?? value;
  const progress = ((shown - min) / (max - min)) * 100 + "%";
  return (
    <div className="mt-4 flex flex-col gap-2.5 text-menu">
      <span>{label}</span>
      <div className="flex items-center justify-between gap-2">
        <input
          ref={slider}
          type="range"
          aria-label={label}
          aria-valuetext={shown + " " + suffix}
          className="property-slider h-1.5 w-property-slider min-w-0 cursor-pointer appearance-none rounded-full"
          min={min}
          max={max}
          value={shown}
          style={{
            backgroundImage:
              "linear-gradient(to right,hsl(var(--primary)) " +
              progress +
              ",hsl(var(--border)) " +
              progress +
              ")",
          }}
          onPointerDown={(e) => {
            if (e.button !== 0) return;
            setDraft(value);
          }}
          onChange={(e) => {
            const next = Number(e.target.value);
            if (draft === null) onCommit(next);
            else setDraft(next);
          }}
          onPointerUp={() => {
            if (draft !== null && draft !== value) onCommit(draft);
            setDraft(null);
          }}
          onPointerCancel={() => setDraft(null)}
          onLostPointerCapture={() => setDraft(null)}
          onBlur={() => setDraft(null)}
        />
        <NumberField
          percent={suffix === "%"}
          inlineUnit={suffix !== "%"}
          suffix={suffix === "%" ? undefined : suffix}
          mixed={mixed && draft === null}
          label={label}
          hideLabel
          value={shown}
          min={min}
          max={max}
          precision={suffix === "%" ? 0 : 2}
          onCommit={onCommit}
        />
      </div>
    </div>
  );
}
