import { useTranslation } from "react-i18next";

import { Icon } from "@/components/icons/Icon";

export interface ErrorBannerProps {
  /** 后端已本地化的错误消息。 */
  message: string;
  onClose: () => void;
}

/** 命令出错提示（toast）：悬浮在画布上方；下一次命令成功即收起，也可手动关。 */
export function ErrorBanner({ message, onClose }: ErrorBannerProps) {
  const { t } = useTranslation();
  return (
    <div
      role="alert"
      className="absolute bottom-10 left-1/2 z-10 flex w-max max-w-lg -translate-x-1/2 items-start gap-2 rounded-md border border-destructive/40 bg-background px-3 py-2 text-xs text-foreground shadow-lg"
    >
      <span className="min-w-0 flex-1 break-all">{message}</span>
      <button
        type="button"
        title={t("common.close")}
        aria-label={t("common.close")}
        className="shrink-0 text-tertiary hover:text-foreground"
        onClick={onClose}
      >
        <Icon name="close" size={14} />
      </button>
    </div>
  );
}
