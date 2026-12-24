import { useState } from "react";
import { useTranslation } from "react-i18next";

import { Button } from "@/components/ui/button";
import { Modal } from "@/components/ui/Modal";
import type { ElementKind } from "@/lib/editorActions";

import type { LayerSummary } from "@/lib/types/bindings/LayerSummary";

const KINDS: readonly ElementKind[] = ["shape", "image", "text", "connector"];
const toggle = <T,>(values: T[], key: T) =>
  values.includes(key) ? values.filter((v) => v !== key) : [...values, key];

export function SelectByKindDialog({
  layers,
  onConfirm,
  onManageGuides,
  onClose,
}: {
  layers: readonly LayerSummary[];
  onConfirm: (kinds: ElementKind[], layerIds?: (string | null)[]) => void;
  onClose: () => void;
  onManageGuides: () => void;
}) {
  const { t } = useTranslation();
  const [byLayer, setByLayer] = useState(false);
  const [kinds, setKinds] = useState<ElementKind[]>([]);
  const [ids, setIds] = useState<(string | null)[]>([]);
  const label = (name: string) => t("ribbon.selectByKind." + name);
  const radio = (layer: boolean) => (
    <label className="flex h-9 items-center gap-2">
      <input
        type="radio"
        className="size-3.5 accent-primary"
        name="select-mode"
        checked={byLayer === layer}
        onChange={() => setByLayer(layer)}
      />
      {label(layer ? "layer" : "shape")}
    </label>
  );
  return (
    <Modal
      centeredTitle
      title={label("title")}
      onClose={onClose}
      className="w-selection-dialog max-w-full max-h-full"
    >
      <form
        className="flex min-h-0 flex-col text-menu"
        onSubmit={(e) => {
          e.preventDefault();
          if (byLayer && ids.length) onConfirm([], ids);
          else if (!byLayer && kinds.length) onConfirm(KINDS.filter((k) => kinds.includes(k)));
          else onClose();
        }}
      >
        <div className="min-h-0 overflow-y-auto px-6">
          {radio(false)}
          <fieldset
            disabled={byLayer}
            className="grid h-16 grid-cols-3 pl-6 disabled:text-disabled"
          >
            {KINDS.map((kind) => (
              <label key={kind} className="flex items-center gap-2">
                <input
                  type="checkbox"
                  className="size-3.5 accent-primary"
                  checked={kinds.includes(kind)}
                  onChange={() => setKinds(toggle(kinds, kind))}
                />
                {label(kind)}
              </label>
            ))}
            <Button type="button" size="sm" variant="link" className="col-span-2 justify-start px-0" onClick={onManageGuides}>
              {t("ruler.manage")}
            </Button>
          </fieldset>
          <div className="py-1.5">{radio(true)}</div>
          <fieldset
            disabled={!byLayer}
            className="h-36 overflow-auto rounded-md border border-border px-4 py-2 disabled:text-disabled"
          >
            {layers.map((layer) => (
              <label key={layer.id ?? ""} className="flex h-8 items-center gap-2">
                <input
                  type="checkbox"
                  className="size-3.5 shrink-0 accent-primary"
                  checked={ids.includes(layer.id)}
                  onChange={() => setIds(toggle(ids, layer.id))}
                />
                <span className="truncate">
                  {layer.id === null ? t("layer.defaultName") : layer.name}
                </span>
              </label>
            ))}
          </fieldset>
        </div>
        <div className="flex shrink-0 justify-end gap-4 p-6">
          <Button
            type="button"
            variant="secondary"
            size="sm"
            className="w-selection-action"
            onClick={onClose}
          >
            {t("ribbon.dialog.cancel")}
          </Button>
          <Button type="submit" size="sm" className="w-selection-action">
            {t("ribbon.dialog.ok")}
          </Button>
        </div>
      </form>
    </Modal>
  );
}
