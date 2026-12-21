import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Copy, ImagePlus, Maximize, Minus, Plus, Trash2 } from "lucide-react";
import { copyPlainText } from "@/lib/systemClipboard";
import { Button } from "./ui/button";

export function AiImageReview({
  source,
  disabled,
  pick,
  remove,
}: {
  source?: string;
  disabled: boolean;
  pick: () => void;
  remove: () => void;
}) {
  const { t } = useTranslation();
  const [percent, setPercent] = useState(100);
  if (!source)
    return (
      <button
        type="button"
        className="flex min-h-32 shrink-0 flex-col items-center justify-center gap-2 rounded-lg border border-dashed border-primary/50 bg-background text-primary hover:border-primary"
        disabled={disabled}
        onClick={pick}
      >
        <ImagePlus size={26} />
        {t("aiReview.pick")}
      </button>
    );
  return (
    <div className="shrink-0 overflow-hidden rounded-lg border border-border bg-background">
      <div className="h-48 overflow-auto bg-secondary">
        <img
          alt={t("aiReview.source")}
          src={source}
          draggable={false}
          className="mx-auto max-w-none object-contain"
          style={{ width: percent + "%", height: percent + "%" }}
        />
      </div>
      <div className="flex items-center justify-center gap-1 p-1 text-xs">
        <Button
          size="icon"
          variant="ghost"
          aria-label={t("aiReview.minus")}
          disabled={percent <= 50}
          onClick={() => setPercent(percent - 25)}
        >
          <Minus size={15} />
        </Button>
        <output className="w-12 text-center">{percent}%</output>
        <Button
          size="icon"
          variant="ghost"
          aria-label={t("aiReview.plus")}
          disabled={percent >= 400}
          onClick={() => setPercent(percent + 25)}
        >
          <Plus size={15} />
        </Button>
        <Button
          size="icon"
          variant="ghost"
          aria-label={t("aiReview.fit")}
          title={t("aiReview.fit")}
          onClick={() => setPercent(100)}
        >
          <Maximize size={15} />
        </Button>
        <Button size="sm" variant="ghost" disabled={disabled} onClick={pick}>
          {t("aiReview.replace")}
        </Button>
        <Button
          size="icon"
          variant="ghost"
          disabled={disabled}
          aria-label={t("ai.remove")}
          title={t("ai.remove")}
          onClick={remove}
        >
          <Trash2 size={15} />
        </Button>
      </div>
    </div>
  );
}

export function AiCopyText({ text }: { text: string }) {
  const { t } = useTranslation();
  const [feedback, setFeedback] = useState<{ text: string; ok: boolean }>();
  return (
    <div className="flex items-center gap-2 text-xs">
      <Button
        size="sm"
        variant="outline"
        disabled={!text.trim()}
        onClick={async () => setFeedback({ text, ok: await copyPlainText(text) })}
      >
        <Copy size={14} />
        {t("aiReview.copy")}
      </Button>
      {feedback?.text === text && (
        <span role="status">{t(feedback.ok ? "aiReview.copied" : "aiReview.failed")}</span>
      )}
    </div>
  );
}
