import { useTranslation } from "react-i18next";

import {
  SHADOW_PRESET_IDS,
  SHADOW_PRESETS,
  shadowPresetIdOf,
  shadowPresetPatch,
} from "@/lib/shadowPresets";
import type { Shadow } from "@/lib/types/bindings/Shadow";
import type { ShadowPatch } from "@/lib/types/bindings/ShadowPatch";
import { cn } from "@/lib/utils";

/** 一个阴影预置的小预览：线框方块 + 往对应方向错开的投影（偏移画成 1.5 倍，封顶 4.5 不出小图）。 */
function ShadowGlyph({ presetId }: { presetId: string }) {
  const preset = SHADOW_PRESETS.find((candidate) => candidate.id === presetId);
  const scale = (offset: number) => Math.sign(offset) * Math.min(Math.abs(offset) * 1.5, 4.5);
  return (
    <svg viewBox="0 0 24 16" width={24} height={16} aria-hidden="true">
      {preset && (
        <rect
          x={5 + scale(preset.x)}
          y={3 + scale(preset.y)}
          width={14}
          height={9}
          rx={1}
          className="fill-current opacity-25"
        />
      )}
      <rect
        x={5}
        y={3}
        width={14}
        height={9}
        rx={1}
        className="fill-background stroke-current"
        strokeWidth={1}
      />
    </svg>
  );
}

/** 阴影样式选择：一排小预览，当前值高亮。功能区菜单与样式面板共用。 */
export function ShadowChoices({
  value,
  onPick,
  className,
}: {
  /** 当前元素的阴影（没有阴影给 null）。 */
  value: Shadow | null | undefined;
  onPick: (patch: ShadowPatch) => void;
  className?: string;
}) {
  const { t } = useTranslation();
  const current = shadowPresetIdOf(value) ?? "";
  return (
    <div role="group" className={cn("flex flex-wrap gap-1 px-2 py-1", className)}>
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
            onClick={() => onPick(shadowPresetPatch(id))}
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
