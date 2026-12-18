import { useTranslation } from "react-i18next";

import { Modal } from "@/components/ui/Modal";
import { LANGUAGES, changeLanguage, type Language } from "@/i18n";
import { cn } from "@/lib/utils";

const LANGUAGE_NAME_KEY: Record<Language, string> = {
  zh: "languageZh",
  "zh-TW": "languageZhTW",
  en: "languageEn",
};

/** 「选项」对话框。目前只有语言设置：切换立即生效并记住偏好。 */
export function SettingsDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { t, i18n } = useTranslation();
  if (!open) return null;
  const current = i18n.language as Language;

  return (
    <Modal title={t("settings.title")} onClose={onClose} className="w-80">
      <div className="p-4">
        <h3 className="text-xs font-medium text-muted-foreground">{t("settings.language")}</h3>
        <div
          role="radiogroup"
          aria-label={t("settings.language")}
          className="mt-2 flex flex-col gap-1"
        >
          {LANGUAGES.map((language) => {
            const selected = language === current;
            return (
              <button
                key={language}
                type="button"
                role="radio"
                aria-checked={selected}
                lang={language === "zh" ? "zh-CN" : language}
                onClick={() => void changeLanguage(language)}
                className={cn(
                  "flex h-8 items-center gap-2 rounded-md border px-3 text-left text-xs",
                  selected
                    ? "border-primary bg-accent text-primary"
                    : "border-border text-foreground hover:bg-secondary",
                )}
              >
                <span
                  className={cn(
                    "h-3 w-3 shrink-0 rounded-full border",
                    selected
                      ? "border-primary bg-primary"
                      : "border-muted-foreground/50 bg-background",
                  )}
                />
                {t(`settings.${LANGUAGE_NAME_KEY[language]}`)}
              </button>
            );
          })}
        </div>
      </div>
    </Modal>
  );
}
