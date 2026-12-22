import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import { PropertyColor } from "@/components/PropertyFields";
import { useEditorActions } from "@/lib/editorActions";
import type { TableFormat } from "@/lib/types/bindings/TableFormat";

const outside = "M2 2H16V16H2Z",
  horizontal = "M2 9H16",
  vertical = "M9 2V16";
const borders = [
  ["all", outside + horizontal + vertical],
  ["none", ""],
  ["outside", outside],
  ["inside", horizontal + vertical],
  ["horizontal", horizontal],
  ["vertical", vertical],
  ["top", "M2 2H16"],
  ["bottom", "M2 16H16"],
  ["left", "M2 2V16"],
  ["right", "M16 2V16"],
  ["diagonal_down", "M2 2L16 16"],
  ["diagonal_up", "M2 16L16 2"],
] as const;

export function TableStyles({
  color,
  pick,
  padding,
  apply,
}: {
  color: string;
  pick: (color: string) => void;
  padding?: number;
  apply: (mode: TableFormat) => void;
}) {
  const { t } = useTranslation();
  const { themeColors } = useEditorActions();
  return (
    <div className="flex flex-col gap-2">
      <div className="grid grid-cols-4 gap-1">
        {borders.map(([mode, path]) => (
          <Button
            key={mode}
            variant="outline"
            size="sm"
            className="justify-start"
            onClick={() => apply(mode)}
          >
            <svg
              width="18"
              height="18"
              viewBox="0 0 18 18"
              fill="none"
              stroke="currentColor"
              aria-hidden="true"
            >
              <path d={outside + horizontal + vertical} strokeDasharray="2 2" opacity=".35" />
              {path && <path d={path} strokeWidth="1.5" />}
            </svg>
            {t(`table.format.${mode}`)}
          </Button>
        ))}
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <span className="mr-2 text-tertiary">{t("table.padding")}</span>
        {(["pad_none", "pad_narrow", "pad_normal", "pad_wide"] as const).map((mode, index) => (
          <Button
            size="sm"
            key={mode}
            variant="outline"
            aria-pressed={padding === [0, 2, 4, 8][index]}
            className="aria-pressed:border-primary aria-pressed:text-primary"
            onClick={() => apply(mode)}
          >
            {t(`table.format.${mode}`)}
          </Button>
        ))}
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <div className="w-40">
          <PropertyColor
            label={t("table.shade")}
            color={color}
            themeColors={themeColors}
            onPick={pick}
          />
        </div>
        {(["band_rows", "band_columns", "header"] as const).map((mode) => (
          <Button size="sm" key={mode} variant="outline" onClick={() => apply(mode)}>
            {t(`table.format.${mode}`)}
          </Button>
        ))}
      </div>
    </div>
  );
}
