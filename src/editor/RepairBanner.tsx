import { useTranslation } from "react-i18next";

import { Icon } from "@/components/icons/Icon";

export interface RepairBannerProps {
  /** 打开文档时页面里个别元素坏了、已经跳过或修好的记录（后端给的一句话）。 */
  notes: string[];
  onClose: () => void;
}

/** 宽松恢复提示：悬浮在画布上方；改过一下后端就不再带，也可手动关。明细放在悬停里。 */
export function RepairBanner({ notes, onClose }: RepairBannerProps) {
  const { t } = useTranslation();
  return (
    <div
      role="status"
      className="absolute bottom-24 left-1/2 z-10 flex w-max max-w-lg -translate-x-1/2 items-start gap-2 rounded-md border border-border bg-background px-3 py-2 text-xs text-foreground shadow-lg"
      title={notes.join("\n")}
    >
      <span className="min-w-0 flex-1">{t("repair.banner", { count: notes.length })}</span>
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
