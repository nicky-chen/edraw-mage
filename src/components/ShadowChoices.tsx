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

/** 两个阴影是否一样（数值留一点浮点余量；种类也要一样——预置都是向外投影）。 */
function sameShadow(a: Shadow, b: Shadow): boolean {
  const near = (x: number, y: number) => Math.abs(x - y) < 1e-6;
  return (
    a.color.toLowerCase() === b.color.toLowerCase() &&
    (a.shadow_kind ?? "outer") === (b.shadow_kind ?? "outer") &&
    near(a.opacity, b.opacity) &&
    near(a.blur, b.blur) &&
    near(a.offset_x, b.offset_x) &&
    near(a.offset_y, b.offset_y)
  );
}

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
}: {
  /** 当前元素的阴影（没有阴影给 null）。 */
  value: Shadow | null | undefined;
  onPick: (patch: ShadowPatch) => void;
  disabled?: boolean;
  /** 多选且阴影不一致：不高亮任何预置。 */
  mixed?: boolean;
  className?: string;
}) {
  const { t } = useTranslation();
  const after = useAfterPick();
  // 高亮的是「整套都对得上」的预置：偏移与模糊一样、颜色或不透明度改过的是自定义阴影，不高亮
  const preset = mixed ? null : shadowPresetIdOf(value);
  const whole = preset && preset !== "none" ? shadowPresetPatch(preset) : null;
  const matches =
    preset === "none" ||
    (whole?.kind === "set" &&
      value != null &&
      sameShadow(whole, value as typeof whole));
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
              "flex h-7 w-9 items-center justify-center rounded-sm border",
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
