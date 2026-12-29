import { useState } from "react";
import { useTranslation } from "react-i18next";

import { Button } from "@/components/ui/button";
import { Modal } from "@/components/ui/Modal";
import type { DocumentSection } from "@/lib/types/bindings/DocumentSection";
import type { PageAction } from "@/lib/types/bindings/PageAction";
import { cn } from "@/lib/utils";

/** 分节对话框要办的事：新建（默认名字在对话框里按已有节数起）、改名（带旧名）、把某页移进另一节。 */
export type SectionDialogState =
  | { kind: "new"; index: number }
  | { kind: "rename"; section: string; name: string }
  | { kind: "move"; index: number; current: string | null };

/** 分节对话框：新建 / 改名填名字，移到分节从列表里挑一节；确定后发一条页面命令。 */
export function SectionDialog({
  state,
  sections,
  onClose,
  onSubmit,
}: {
  state: SectionDialogState;
  sections: DocumentSection[];
  onClose: () => void;
  onSubmit: (action: PageAction) => void;
}) {
  const { t } = useTranslation();
  const [name, setName] = useState(() =>
    state.kind === "rename" ? state.name : t("section.defaultName", { n: sections.length + 1 }),
  );
  const [target, setTarget] = useState<string | null>(() => {
    if (state.kind !== "move") return null;
    if (state.current !== null) return state.current;
    return sections[0]?.id ?? null;
  });
  const title =
    state.kind === "new"
      ? t("section.newTitle")
      : state.kind === "rename"
        ? t("section.renameTitle")
        : t("section.moveTitle");
  const trimmed = name.trim();
  const submitDisabled =
    state.kind === "move" ? target === null || target === state.current : trimmed.length === 0;
  const submit = () => {
    if (submitDisabled) return;
    if (state.kind === "new") onSubmit({ kind: "new_section", index: state.index, name: trimmed });
    else if (state.kind === "rename")
      onSubmit({ kind: "rename_section", section: state.section, name: trimmed });
    else if (state.kind === "move" && target !== null)
      onSubmit({ kind: "move_to_section", index: state.index, section: target });
  };
  return (
    <Modal title={title} onClose={onClose} className="w-96 max-w-full">
      <div className="flex flex-col gap-3 p-5 text-xs text-foreground">
        {state.kind === "move" ? (
          <div
            role="radiogroup"
            aria-label={t("section.moveTitle")}
            className="flex max-h-64 flex-col gap-1 overflow-y-auto"
          >
            {sections.length === 0 ? (
              <p className="text-muted-foreground">{t("section.none")}</p>
            ) : (
              sections.map((section) => {
                const checked = section.id === target;
                const current = section.id === state.current;
                return (
                  <button
                    key={section.id}
                    type="button"
                    role="radio"
                    aria-checked={checked}
                    disabled={current}
                    onClick={() => setTarget(section.id)}
                    className={cn(
                      "flex h-8 items-center gap-2 rounded-md border px-3 text-left text-xs disabled:opacity-50",
                      checked
                        ? "border-primary bg-accent text-primary"
                        : "border-border text-foreground hover:bg-secondary",
                    )}
                  >
                    <span
                      className={cn(
                        "h-3 w-3 shrink-0 rounded-full border",
                        checked
                          ? "border-primary bg-primary"
                          : "border-muted-foreground/50 bg-background",
                      )}
                    />
                    <span className="truncate">{section.name}</span>
                  </button>
                );
              })
            )}
          </div>
        ) : (
          <label className="flex flex-col gap-1">
            <span>{t("section.name")}</span>
            <input
              autoFocus
              type="text"
              aria-label={t("section.name")}
              value={name}
              maxLength={60}
              placeholder={t("section.namePlaceholder")}
              onChange={(event) => setName(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Enter") {
                  event.preventDefault();
                  submit();
                }
              }}
              className="h-8 rounded-sm border border-border bg-background px-2 text-xs text-foreground outline-none focus:border-primary"
            />
          </label>
        )}
      </div>
      <div className="flex justify-end gap-2 border-t border-border p-3">
        <Button variant="outline" onClick={onClose}>
          {t("section.cancel")}
        </Button>
        <Button disabled={submitDisabled} onClick={submit}>
          {t("section.confirm")}
        </Button>
      </div>
    </Modal>
  );
}
