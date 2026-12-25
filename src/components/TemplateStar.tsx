import { Star } from "lucide-react";
import { useTranslation } from "react-i18next";

export function TemplateStar({
  name,
  saved,
  toggle,
}: {
  name: string;
  saved: boolean;
  toggle: () => void;
}) {
  const { t } = useTranslation();
  const label = saved ? t("studio.remove", { name }) : t("studio.save", { name });
  return (
    <button
      data-star
      aria-pressed={saved}
      type="button"
      aria-label={label}
      title={label}
      className="flex h-8 w-8 shrink-0 items-center justify-center rounded-md border border-border bg-background text-foreground transition-colors hover:bg-accent hover:text-primary"
      onClick={toggle}
    >
      <Star size={16} className={saved ? "fill-primary text-primary" : ""} aria-hidden />
    </button>
  );
}
