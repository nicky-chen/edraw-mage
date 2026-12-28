import { recommendedLayout } from "@/lib/recommendedLayout";
import { useState, useEffect } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import { Modal } from "@/components/ui/Modal";
import { useEditorActions } from "@/lib/editorActions";
import { layoutPreview } from "@/lib/ipc";
import type { LayoutPlan } from "@/lib/types/bindings/LayoutPlan";
import type { LayoutPreview } from "@/lib/types/bindings/LayoutPreview";
import { MermaidPreview } from "./MermaidDialog";

export function LayoutDialog({ close }: { close: () => void }) {
  const { t } = useTranslation();
  const { scene, arrange } = useEditorActions();
  const [plan, setPlan] = useState<LayoutPlan>(() => recommendedLayout(scene?.doc.workspace));
  const [response, setResponse] = useState<{
    plan: LayoutPlan;
    scene: typeof scene;
    result: LayoutPreview | null;
  }>();
  const current = response?.plan === plan && response.scene === scene ? response.result : undefined;
  useEffect(() => {
    let live = true;
    const timer = setTimeout(() => {
      void layoutPreview(plan)
        .then((result) => {
          if (live) setResponse({ plan, scene, result });
        })
        .catch(() => {
          if (live) setResponse({ plan, scene, result: null });
        });
    }, 110);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [plan, scene]);
  return (
    <Modal title={t("autoLayout.title")} onClose={close} className="w-dialog-w h-dialog-h">
      <div className="flex min-h-0 flex-1">
        <div className="flex w-48 shrink-0 flex-col gap-2 p-4 text-xs">
          {(["auto", "tree_down", "tree_right", "layered", "circle", "grid"] as const).map((mode) => (
            <Button
              key={mode}
              variant={mode === plan.mode ? "default" : "ghost"}
              aria-pressed={mode === plan.mode}
              onClick={() => setPlan({ ...plan, mode })}
            >
              {t(`autoLayout.mode.${mode}`)}
            </Button>
          ))}
          <label className="mt-4 flex flex-col gap-2">
            {t("autoLayout.gap")} · {plan.gap}
            <input
              type="range"
              min={4}
              max={160}
              value={plan.gap}
              onChange={(e) => setPlan({ ...plan, gap: Number(e.target.value) })}
            />
          </label>
          <p className="text-muted-foreground leading-5">{t("autoLayout.scope")}</p>
        </div>
        <div className="min-w-0 flex-1 bg-secondary p-4">
          {current && <MermaidPreview preview={current.page} label={t("autoLayout.title")} />}
        </div>
      </div>
      <div className="flex h-14 items-center gap-2 border-t border-border px-4">
        <p role="status" className="flex-1 text-xs">
          {current === undefined
            ? ""
            : current === null
              ? t("autoLayout.error")
              : current.count
                ? t("autoLayout.count", { count: current.count }) +
                  // 「自动」是试算后择优的：把选中的排法告诉用户
                  (plan.mode === "auto" && current.resolved
                    ? " · " +
                      t("autoLayout.autoChosen", { mode: t(`autoLayout.mode.${current.resolved}`) })
                    : "")
                : t("autoLayout.none")}
        </p>
        <Button
          variant="outline"
          title={t("autoLayout.spreadHint")}
          disabled={!scene?.items.length}
          onClick={() => {
            // 不重排：只把互相压着的图形推开，间距用同一把滑杆的值
            arrange({ kind: "spread", gap: plan.gap });
            close();
          }}
        >
          {t("autoLayout.spread")}
        </Button>
        <Button variant="outline" onClick={close}>
          {t("common.cancel")}
        </Button>
        <Button
          disabled={!current?.count}
          onClick={() => {
            arrange({ kind: "auto_layout", plan });
            close();
          }}
        >
          {t("common.apply")}
        </Button>
      </div>
    </Modal>
  );
}
