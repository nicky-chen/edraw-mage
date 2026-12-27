import { sameShadow, shadowKindOf, withShadowKind } from "@/lib/shadowKinds";
import { useId } from "react";
import type { ShadowKind } from "@/lib/types/bindings/ShadowKind";
import { useTranslation } from "react-i18next";

import { useAfterPick } from "@/components/StyleControls";
import {
  SHADOW_PRESET_IDS,
  SHADOW_PRESETS,
  shadowPresetIdOf,
  shadowPresetPatch,
} from "@/lib/shadowPresets";
import type { Shadow } from "@/lib/types/bindings/Shadow";
import type { ShadowPatch } from "@/lib/types/bindings/ShadowPatch";
import { cn } from "@/lib/utils";

/**
 * 一个阴影预置的小预览：线框方块 + 往对应方向错开的投影。偏移画成 1.2 倍（不封顶），
 * 模糊越大投影越淡、越散——「右下阴影」和「大阴影」方向相同，靠这个才分得出来。
 */
function ShadowGlyph({ presetId }: { presetId: string }) {
  const preset = SHADOW_PRESETS.find((candidate) => candidate.id === presetId);
  // 模糊 6pt 的预置散开 0.33，大阴影（模糊 18pt）散到 1
  const softness = preset ? preset.blur / 18 : 0;
  const spread = softness * 3;
  const opacity = Math.round((0.3 - softness * 0.2) * 100) / 100;
  return (
    <svg viewBox="0 0 36 24" width={24} height={16} aria-hidden="true">
      {preset && (
        <rect
          data-shadow-glyph="cast"
          x={8 + preset.x * 1.2 - spread}
          y={4 + preset.y * 1.2 - spread}
          width={14 + spread * 2}
          height={9 + spread * 2}
          rx={1}
          opacity={opacity}
          className="fill-current"
        />
      )}
      <rect
        x={8}
        y={4}
        width={14}
        height={9}
        rx={1}
        className="fill-background stroke-current"
        strokeWidth={1.5}
      />
    </svg>
  );
}

/** 阴影样式选择：一排小预览，当前值高亮。功能区菜单与样式面板共用。 */
export function ShadowChoices({
  value,
  onPick,
  disabled = false,
  mixed = false,
  className,
  compact = false,
}: {
  /** 当前元素的阴影（没有阴影给 null）。 */
  value: Shadow | null | undefined;
  onPick: (patch: ShadowPatch) => void;
  disabled?: boolean;
  /** 多选且阴影不一致：不高亮任何预置。 */
  mixed?: boolean;
  className?: string;
  compact?: boolean;
}) {
  const { t } = useTranslation();
  const after = useAfterPick();
  // 高亮的是「整套都对得上」的预置：偏移与模糊一样、颜色或不透明度改过的是自定义阴影，不高亮
  const preset = mixed ? null : shadowPresetIdOf(value);
  const whole = preset && preset !== "none" ? shadowPresetPatch(preset) : null;
  const matches =
    preset === "none" || (whole?.kind === "set" && value != null && sameShadow(whole, value));
  const current = matches && preset ? preset : "";
  return (
    <div
      role="group"
      aria-label={t("ribbon.shadow")}
      className={cn(
        "flex flex-wrap gap-1 px-2 py-1",
        disabled && "pointer-events-none opacity-60",
        className,
      )}
    >
      {SHADOW_PRESET_IDS.map((id) => {
        const label = t(`shadow.${id}`);
        const active = id === current;
        return (
          <button
            key={id}
            type="button"
            title={label}
            aria-label={label}
            aria-pressed={active}
            disabled={disabled}
            onClick={() => {
              onPick(shadowPresetPatch(id));
              after();
            }}
            className={cn(
              "flex h-7 items-center justify-center rounded-sm border",
              compact ? "w-7" : "w-9",
              active
                ? "border-primary bg-accent text-primary"
                : "border-border text-foreground hover:border-primary",
            )}
          >
            <ShadowGlyph presetId={id} />
          </button>
        );
      })}
    </div>
  );
}

function CastPreview({
  kind,
  preset,
}: {
  kind: ShadowKind;
  preset: (typeof SHADOW_PRESETS)[number];
}) {
  const id = useId();
  const x = Math.sign(preset.x) * Math.min(6, Math.abs(preset.x));
  const y = Math.sign(preset.y) * Math.min(6, Math.abs(preset.y));
  const inner = kind === "inner";
  return (
    <svg viewBox="0 0 40 40" width={38} height={38} aria-hidden="true">
      <defs>
        <filter id={id} x="-100%" y="-100%" width="300%" height="300%">
          <feGaussianBlur stdDeviation={preset.blur / 5} />
        </filter>
        <clipPath id={id + "clip"}>
          <rect x="9" y="9" width="22" height="22" rx="1" />
        </clipPath>
      </defs>
      {inner && <rect x="9" y="9" width="22" height="22" className="fill-background" />}
      <g clipPath={inner ? "url(#" + id + "clip)" : undefined}>
        <g filter={"url(#" + id + ")"} opacity={inner ? 0.52 : 0.36} className="fill-foreground">
          {kind === "perspective" ? (
            <path
              d={"M9 31H31L" + (31 + x * 2) + " " + (y < 0 ? 18 : 37) + "H" + (9 + x * 2) + "Z"}
            />
          ) : (
            <rect
              x={9 + x}
              y={9 + y}
              width="22"
              height="22"
              rx="1"
              strokeWidth={inner ? 4 : 0}
              className={inner ? "fill-none stroke-foreground" : "fill-foreground"}
            />
          )}
        </g>
      </g>
      <rect
        x="9"
        y="9"
        width="22"
        height="22"
        rx="1"
        className={cn("stroke-tertiary", inner ? "fill-none" : "fill-background")}
      />
    </svg>
  );
}

export function ShadowGallery({
  value,
  mixed,
  kindMixed,
  onPosition,
  onPick,
  disabled,
}: {
  value: Shadow | null;
  mixed: boolean;
  kindMixed: boolean;
  onPosition: (kind: ShadowKind) => void;
  disabled: boolean;
  onPick: (patch: ShadowPatch) => void;
}) {
  const { t } = useTranslation();
  const after = useAfterPick();
  const apply = (patch: ShadowPatch) => {
    onPick(patch);
    after();
  };
  const kinds = [
    ["outer", t("ribbon.style.shadowOn")],
    ["inner", t("ribbon.style.shadowInner")],
    ["perspective", t("ribbon.style.shadowPerspective")],
  ] as const;
  return (
    <fieldset disabled={disabled} className="space-y-1 disabled:opacity-50">
      <button
        type="button"
        aria-label={t("shadow.none")}
        aria-pressed={!value && !mixed}
        className="flex h-7 w-full items-center gap-2 rounded-sm px-1 hover:bg-menu-hover aria-pressed:bg-accent"
        onClick={() => apply({ kind: "none" })}
      >
        <svg
          width="18"
          height="16"
          aria-hidden="true"
          className="border border-border bg-background"
        >
          <path d="M0 14L16 0" className="stroke-destructive" />
        </svg>
        {t("shadow.none")}
      </button>
      {kinds.map(([kind, label]) => (
        <div key={kind} role="group" aria-label={label}>
          <button
            type="button"
            className="flex h-7 w-full items-center rounded-sm px-1 hover:bg-menu-hover aria-pressed:text-primary"
            aria-label={label}
            aria-pressed={!kindMixed && !!value && shadowKindOf(value) === kind}
            onClick={() => {
              if (!mixed) return apply(withShadowKind(value, kind));
              onPosition(kind);
              after();
            }}
          >
            {label}
          </button>
          <div
            className="grid grid-cols-5 gap-1"
            onKeyDown={(event) => {
              if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
              event.preventDefault();
              event.stopPropagation();
              const items = Array.from(event.currentTarget.querySelectorAll("button"));
              const index = items.indexOf(event.target as HTMLButtonElement);
              items[
                (index + (event.key === "ArrowLeft" ? -1 : 1) + items.length) % items.length
              ]?.focus();
            }}
          >
            {SHADOW_PRESETS.map((preset) => {
              const patch = shadowPresetPatch(preset.id);
              if (patch.kind !== "set") return null;
              const next = kind === "outer" ? patch : { ...patch, shadow_kind: kind };
              const selected = !mixed && sameShadow(value, next);
              const name = (kind === "outer" ? "" : label + " · ") + t("shadow." + preset.id);
              return (
                <button
                  type="button"
                  key={preset.id}
                  aria-label={name}
                  aria-pressed={selected}
                  title={name}
                  data-autofocus={selected ? "" : undefined}
                  className="flex h-10 items-center justify-center rounded-sm hover:bg-menu-hover aria-pressed:bg-accent aria-pressed:ring-1 aria-pressed:ring-primary"
                  onClick={() => apply(next)}
                >
                  <CastPreview kind={kind} preset={preset} />
                </button>
              );
            })}
          </div>
        </div>
      ))}
    </fieldset>
  );
}
