import { useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { Check } from "lucide-react";
import { ColorPickerDialog } from "@/components/ColorPickerDialog";
import { Button } from "@/components/ui/button";
import { Modal } from "@/components/ui/Modal";
import documentColors from "@/lib/documentColors.json";
import { styleChange, useEditorActions } from "@/lib/editorActions";
import type { SceneDto } from "@/lib/types/bindings/SceneDto";
import { cn } from "@/lib/utils";

// 列出可编辑的颜色。透明度属于原对象，同色不同透明度共用一个色块。
export function replacementPalette(scene: SceneDto, selectionOnly: boolean) {
  const ids = new Set(scene.selection?.ids);
  const scope = scene.items.filter((item) => !item.locked && (!selectionOnly || ids.has(item.id)));
  const many = scope.length > 1;
  const fills = new Set<string>(),
    strokes = new Set<string>();
  const add = (group: Set<string>, color?: string | null) => {
    if (color) group.add("#" + color.slice(-6).toLowerCase());
  };
  for (const item of scope) {
    const p = item.protection;
    if (p?.style || (many && p?.group_style)) continue;
    if (
      (item.kind === "shape" || item.kind === "text") &&
      !item.data_rule &&
      !(many && p?.group_fill)
    ) {
      add(fills, item.fill);
      add(fills, item.gradient?.to);
      add(fills, item.pattern?.foreground);
      add(fills, item.pattern?.background);
    }
    if (item.stroke_width > 0) {
      add(strokes, item.stroke);
      add(strokes, item.stroke_gradient?.to);
    }
  }
  return { fills: [...fills], strokes: [...strokes] };
}

function Swatch({
  color,
  selected,
  linked,
  pick,
}: {
  color: string;
  selected: boolean;
  linked?: boolean;
  pick: () => void;
}) {
  return (
    <button
      type="button"
      title={color}
      aria-label={color}
      aria-pressed={selected}
      disabled={linked}
      className={cn(
        "flex size-7 items-center justify-center rounded-md border border-border hover:ring-2 hover:ring-ring focus-visible:ring-2 focus-visible:ring-ring",
        selected && "ring-2 ring-primary ring-offset-1",
      )}
      style={{ backgroundColor: color }}
      onClick={pick}
    >
      {selected && (
        <Check aria-hidden size={16} className="rounded-full bg-background text-foreground" />
      )}
    </button>
  );
}

export function ReplaceColorsDialog({ scene, close }: { scene: SceneDto; close: () => void }) {
  const { t } = useTranslation();
  const { setStyle } = useEditorActions();
  const hasSelection = !!scene.selection?.ids.length;
  const [only, setOnly] = useState(hasSelection);
  const [linked, setLinked] = useState(false);
  const [picker, setPicker] = useState(false);
  const [target, setTarget] = useState(documentColors.palette[8]);
  const [chosen, setChosen] = useState<{ fills: string[]; strokes: string[] }>({
    fills: [],
    strokes: [],
  });
  const palette = useMemo(() => replacementPalette(scene, only), [scene, only]);
  const chosenFills = new Set(chosen.fills);
  const chosenStrokes = new Set(chosen.strokes);
  const fills = palette.fills.filter((color) => chosenFills.has(color));
  const automatic = new Set(linked ? fills : []);
  const strokes = palette.strokes.filter(
    (color) => chosenStrokes.has(color) || automatic.has(color),
  );
  const selected = new Set([...fills, ...strokes]);
  const targets = new Set([
    ...palette.fills,
    ...palette.strokes,
    ...documentColors.palette,
    target,
  ]);
  const apply = () => {
    setStyle(
      styleChange({
        replace_colors: { page_id: scene.page.id, selection_only: only, fills, strokes, target },
      }),
    );
    close();
  };
  return (
    <>
      <Modal
        title={t("replaceColors.title")}
        onClose={close}
        className="w-dialog-w max-w-full max-h-full"
      >
        <div className="min-h-0 space-y-4 overflow-y-auto p-4 text-sm">
          <div className="flex gap-2">
            {([true, false] as const).map((value) => (
              <Button
                key={String(value)}
                size="sm"
                variant={only === value ? "default" : "outline"}
                disabled={value && !hasSelection}
                aria-pressed={only === value}
                onClick={() => {
                  if (only !== value) {
                    setOnly(value);
                    setChosen({ fills: [], strokes: [] });
                  }
                }}
              >
                {t(value ? "replaceColors.selection" : "replaceColors.page")}
              </Button>
            ))}
          </div>
          {(["fills", "strokes"] as const).map((channel) => {
            const label = t(`replaceColors.${channel}`);
            const active = new Set(channel === "fills" ? fills : strokes);
            const colors = palette[channel];
            const manual =
              channel === "fills" ? colors : colors.filter((color) => !automatic.has(color));
            const all = manual.every((color) => active.has(color));
            const choose = (values: string[]) => setChosen({ ...chosen, [channel]: values });
            return (
              <div key={channel} role="group" aria-label={label}>
                <div className="mb-2 flex items-center justify-between">
                  <span className="font-medium">
                    {label} · {active.size}/{colors.length}
                  </span>
                  <Button
                    variant="ghost"
                    size="sm"
                    disabled={!manual.length}
                    onClick={() => choose(all ? [] : manual)}
                  >
                    {t(all && manual.length ? "replaceColors.none" : "replaceColors.all")}
                  </Button>
                </div>
                <div className="flex max-h-32 flex-wrap gap-2 overflow-y-auto p-1">
                  {colors.map((color) => (
                    <Swatch
                      key={color}
                      color={color}
                      selected={active.has(color)}
                      linked={channel === "strokes" && automatic.has(color)}
                      pick={() =>
                        choose(
                          chosen[channel].includes(color)
                            ? chosen[channel].filter((v) => v !== color)
                            : [...chosen[channel], color],
                        )
                      }
                    />
                  ))}
                  {!colors.length && (
                    <span className="text-xs text-muted-foreground">
                      {t("replaceColors.empty")}
                    </span>
                  )}
                </div>
              </div>
            );
          })}
          <label className="flex items-center gap-2">
            <input type="checkbox" checked={linked} onChange={(e) => setLinked(e.target.checked)} />
            {t("replaceColors.linked")}
          </label>
          <div
            role="group"
            aria-label={t("replaceColors.target")}
            className="border-t border-border pt-3"
          >
            <div className="mb-2 flex flex-wrap items-center gap-2">
              <span className="font-medium">{t("replaceColors.target")}</span>
              <span
                className="size-5 rounded border border-border"
                style={{ backgroundColor: target }}
              />
              <span className="flex-1 font-mono text-xs">{target}</span>
              <Button variant="outline" size="sm" onClick={() => setPicker(true)}>
                {t("replaceColors.more")}
              </Button>
            </div>
            <div className="flex max-h-32 flex-wrap gap-2 overflow-y-auto p-1">
              {[...targets].map((color) => (
                <Swatch
                  key={color}
                  color={color}
                  selected={color === target}
                  pick={() => setTarget(color)}
                />
              ))}
            </div>
          </div>
          <p className="text-xs text-muted-foreground">{t("replaceColors.note")}</p>
        </div>
        <div className="flex shrink-0 items-center gap-2 border-t border-border p-4">
          <span role="status" className="flex-1 text-xs">
            {t("replaceColors.count", { count: selected.size })}
          </span>
          <Button variant="outline" onClick={close}>
            {t("common.cancel")}
          </Button>
          <Button disabled={![...selected].some((color) => color !== target)} onClick={apply}>
            {t("common.apply")}
          </Button>
        </div>
      </Modal>
      {picker && (
        <ColorPickerDialog
          title={t("replaceColors.more")}
          value={target}
          onConfirm={(color) => {
            setTarget(color);
            setPicker(false);
          }}
          onClose={() => setPicker(false)}
        />
      )}
    </>
  );
}
