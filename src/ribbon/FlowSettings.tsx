import { useState } from "react";
import { useTranslation } from "react-i18next";
import { ChevronDown, SlidersHorizontal } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Modal } from "@/components/ui/Modal";
import { PaletteGrid } from "@/components/PaletteGrid";
import { ColorPickerDialog } from "@/components/ColorPickerDialog";
import { FlowPulse } from "@/components/FlowPulse";
import { useEditorActions } from "@/lib/editorActions";
import { defaultFlow, flowChoices } from "@/lib/flowOptions";

export function FlowSettingsButton({ inline = false }: { inline?: boolean }) {
  const { t } = useTranslation();
  const { openFlowSettings } = useEditorActions();
  const Icon = inline ? ChevronDown : SlidersHorizontal;
  const label = t("flowSettings.title");
  return (
    <Button
      data-flow-settings=""
      size="sm"
      variant="ghost"
      className="px-1"
      title={label}
      aria-label={label}
      aria-haspopup="dialog"
      onClick={openFlowSettings}
    >
      <Icon size={14} />
    </Button>
  );
}

export function FlowSettingsDialog({ onClose }: { onClose: () => void }) {
  const { t } = useTranslation();
  const { view, setView, themeColors } = useEditorActions();
  const [options, set] = useState<typeof defaultFlow>({
    startup: !!view.animateFlow,
    ...(view.flowOptions ?? defaultFlow),
  });
  const [enabled, enable] = useState(!!view.animateFlow);
  const [picker, showPicker] = useState(false);
  const [palette, showPalette] = useState(false);
  const choose = (color?: string) => {
    set({ ...options, color });
    showPicker(false);
    showPalette(false);
  };
  const apply = () => {
    setView({
      flowOptions: options,
      ...(enabled !== !!view.animateFlow
        ? { animateFlow: enabled, highlightFlow: enabled || !!view.fullFlow }
        : {}),
    });
    onClose();
  };
  const path = "M8 16 H304";
  return (
    <Modal title={t("flowSettings.title")} onClose={onClose} className="w-96 max-w-full max-h-full">
      <div data-flow-config="" className="flex flex-col gap-3 overflow-auto px-5 py-3 text-xs">
        <div className="flex flex-wrap justify-between gap-2">
          <label className="flex items-center gap-2">
            <input type="checkbox" checked={enabled} onChange={(e) => enable(e.target.checked)} />
            {t("flowSettings.enable")}
          </label>
          <label className="flex items-center gap-2">
            <input
              type="checkbox"
              checked={options.startup ?? enabled}
              onChange={(e) => set({ ...options, startup: e.target.checked })}
            />
            {t("flowSettings.startup")}
          </label>
        </div>
        <div className="rounded-md border bg-muted px-3">
          <svg aria-hidden="true" viewBox="0 0 312 32" className="w-full">
            <path d={path} className="stroke-muted-foreground" />
            <FlowPulse path={path} options={options} unit={1.25} reverse={false} width={1} />
          </svg>
          <p className="hidden pb-2 text-muted-foreground motion-reduce:block">
            {t("interaction.reducedFlow")}
          </p>
        </div>
        {(Object.keys(flowChoices) as (keyof typeof flowChoices)[]).map((key) => (
          <div
            key={key}
            role="group"
            aria-label={t(`flowSettings.${key}`)}
            className="flex items-center justify-between gap-2"
          >
            <span>{t(`flowSettings.${key}`)}</span>
            <div className="flex flex-wrap justify-end gap-1">
              {flowChoices[key].map((value) => (
                <Button
                  key={value}
                  data-flow-choice={value}
                  variant="outline"
                  size="sm"
                  className="px-2 aria-pressed:border-primary aria-pressed:bg-accent aria-pressed:text-primary"
                  aria-pressed={options[key] === value}
                  onClick={() => set({ ...options, [key]: value })}
                >
                  {t(`flowSettings.${value}`)}
                </Button>
              ))}
            </div>
          </div>
        ))}
        <div className="flex items-center justify-between">
          <span>{t("flowSettings.color")}</span>
          <div className="flex items-center gap-1">
            {options.color && (
              <Button size="sm" variant="ghost" onClick={() => choose()}>
                {t("flowSettings.auto")}
              </Button>
            )}
            <Button
              size="sm"
              variant="outline"
              aria-expanded={palette}
              data-flow-color=""
              onClick={() => showPalette(!palette)}
            >
              <span
                className="h-3 w-5 rounded-sm border bg-primary"
                style={{ backgroundColor: options.color }}
              />
              {options.color ?? t("flowSettings.auto")}
              <ChevronDown size={12} />
            </Button>
          </div>
        </div>
        {palette && (
          <div className="mx-auto">
            <PaletteGrid
              themeColors={themeColors ?? []}
              current={options.color ?? null}
              onColor={choose}
              onMore={() => showPicker(true)}
            />
          </div>
        )}
      </div>
      <div className="flex justify-end gap-2 border-t p-3">
        <Button
          variant="ghost"
          className="mr-auto"
          onClick={() => {
            set({ ...defaultFlow, startup: false });
            enable(false);
            showPalette(false);
          }}
        >
          {t("settings.reset")}
        </Button>
        <Button variant="outline" onClick={onClose}>
          {t("common.cancel")}
        </Button>
        <Button onClick={apply}>{t("common.confirm")}</Button>
      </div>
      {picker && (
        <ColorPickerDialog
          title={t("color.pickerTitle")}
          value={options.color ?? null}
          onConfirm={choose}
          onClose={() => showPicker(false)}
        />
      )}
    </Modal>
  );
}
