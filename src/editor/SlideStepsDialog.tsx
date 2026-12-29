import { useState } from "react";
import { useTranslation } from "react-i18next";
import { ChevronDown, ChevronUp, Trash2 } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Modal } from "@/components/ui/Modal";
import type { PageStep } from "@/lib/types/bindings/PageStep";
import type { SceneDto } from "@/lib/types/bindings/SceneDto";
import { cn } from "@/lib/utils";

/** 动画分步对话框：点选当前页的元素加入某一步，放映时按步逐步显示。 */
export function SlideStepsDialog({
  scene,
  apply,
  onClose,
}: {
  scene: SceneDto;
  apply: (steps: PageStep[]) => Promise<unknown>;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const [steps, setSteps] = useState<PageStep[]>(() =>
    (scene.page.steps ?? []).map((step) => ({ ids: [...step.ids] })),
  );
  const [active, setActive] = useState(() => (steps.length ? 0 : -1));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const used = new Set(steps.flatMap((step) => step.ids));
  const nameOf = (item: SceneDto["items"][number]) =>
    item.raw_text?.trim().split("\n")[0] ||
    (item.shape ? t(`shape.${item.shape}`) : t(`ribbon.${item.kind}`));

  const addStep = () => {
    setSteps((current) => {
      const next = [...current, { ids: [] }];
      setActive(next.length - 1);
      return next;
    });
  };
  const addElement = (id: string) => {
    if (used.has(id)) return;
    setSteps((current) => {
      if (!current.length) {
        setActive(0);
        return [{ ids: [id] }];
      }
      const at = active < 0 ? current.length - 1 : active;
      return current.map((step, i) => (i === at ? { ids: [...step.ids, id] } : step));
    });
  };
  const removeElement = (stepIndex: number, id: string) => {
    setSteps((current) =>
      current.map((step, i) =>
        i === stepIndex ? { ids: step.ids.filter((entry) => entry !== id) } : step,
      ),
    );
  };
  const moveStep = (index: number, to: number) => {
    if (to < 0 || to >= steps.length) return;
    setSteps((current) => {
      const next = current.slice();
      next.splice(to, 0, ...next.splice(index, 1));
      return next;
    });
    setActive((old) => (old === index ? to : old === to ? index : old));
  };
  const removeStep = (index: number) => {
    setSteps((current) => current.filter((_, i) => i !== index));
    setActive((old) =>
      old === index ? Math.min(index, steps.length - 2) : old > index ? old - 1 : old,
    );
  };
  const save = async () => {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      await apply(steps.filter((step) => step.ids.length > 0));
      onClose();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal title={t("steps.title")} onClose={onClose} className="h-timeline-height w-link-width">
      <div className="flex min-h-0 flex-1 flex-col gap-3 px-6 pb-6 text-xs">
        <p className="text-muted-foreground">{t("steps.hint")}</p>
        <div className="flex min-h-0 flex-1 gap-4">
          <section className="flex min-h-0 flex-1 flex-col">
            <h3 className="mb-1 font-medium">{t("steps.elements")}</h3>
            <div className="min-h-0 flex-1 overflow-y-auto rounded-md border border-border p-1">
              {scene.items.map((item, i) => (
                <button
                  key={item.id}
                  type="button"
                  data-step-element={item.id}
                  disabled={used.has(item.id) || busy}
                  className="flex h-7 w-full items-center gap-2 rounded-sm px-2 text-left hover:bg-menu-hover disabled:text-disabled"
                  onClick={() => addElement(item.id)}
                >
                  <span className="w-5 shrink-0 text-tertiary">{i + 1}</span>
                  <span className="truncate">{nameOf(item)}</span>
                </button>
              ))}
            </div>
          </section>
          <section className="flex min-h-0 flex-1 flex-col">
            <div className="mb-1 flex items-center justify-between">
              <h3 className="font-medium">{t("steps.steps")}</h3>
              <button
                type="button"
                className="rounded-sm px-1.5 py-0.5 text-primary hover:bg-menu-hover"
                disabled={busy}
                onClick={addStep}
              >
                {t("steps.addStep")}
              </button>
            </div>
            <div className="min-h-0 flex-1 overflow-y-auto rounded-md border border-border p-1">
              {steps.length === 0 && (
                <p className="py-3 text-center text-tertiary">{t("steps.empty")}</p>
              )}
              {steps.map((step, i) => (
                <div
                  key={i}
                  data-step-row={i}
                  className={cn(
                    "mb-1 rounded-sm border border-transparent px-1 py-1",
                    active === i && "border-primary bg-accent",
                  )}
                >
                  <div className="flex items-center gap-1">
                    <button
                      type="button"
                      className="flex-1 text-left font-medium"
                      onClick={() => setActive(i)}
                    >
                      {t("steps.step", { n: i + 1 })}
                    </button>
                    <button
                      type="button"
                      aria-label={t("steps.moveUp")}
                      title={t("steps.moveUp")}
                      disabled={i === 0 || busy}
                      className="rounded-sm p-0.5 hover:bg-menu-hover disabled:text-disabled"
                      onClick={() => moveStep(i, i - 1)}
                    >
                      <ChevronUp size={14} />
                    </button>
                    <button
                      type="button"
                      aria-label={t("steps.moveDown")}
                      title={t("steps.moveDown")}
                      disabled={i === steps.length - 1 || busy}
                      className="rounded-sm p-0.5 hover:bg-menu-hover disabled:text-disabled"
                      onClick={() => moveStep(i, i + 1)}
                    >
                      <ChevronDown size={14} />
                    </button>
                    <button
                      type="button"
                      aria-label={t("steps.removeStep")}
                      title={t("steps.removeStep")}
                      disabled={busy}
                      className="rounded-sm p-0.5 hover:bg-menu-hover"
                      onClick={() => removeStep(i)}
                    >
                      <Trash2 size={14} />
                    </button>
                  </div>
                  <div className="mt-1 flex flex-wrap gap-1">
                    {step.ids.map((id) => {
                      const item = scene.items.find((entry) => entry.id === id);
                      return (
                        <button
                          key={id}
                          type="button"
                          className="max-w-full truncate rounded-sm bg-secondary px-1.5 py-0.5 hover:bg-menu-hover"
                          title={t("steps.removeElement")}
                          onClick={() => removeElement(i, id)}
                        >
                          {item ? nameOf(item) : id}
                        </button>
                      );
                    })}
                  </div>
                </div>
              ))}
            </div>
          </section>
        </div>
        {error && (
          <p role="alert" className="text-destructive">
            {error}
          </p>
        )}
        <div className="flex justify-end gap-4">
          <Button
            variant="secondary"
            size="sm"
            className="w-selection-action"
            disabled={busy}
            onClick={onClose}
          >
            {t("common.cancel")}
          </Button>
          <Button
            size="sm"
            className="w-selection-action"
            disabled={busy}
            onClick={() => void save()}
          >
            {t("common.confirm")}
          </Button>
        </div>
      </div>
    </Modal>
  );
}
