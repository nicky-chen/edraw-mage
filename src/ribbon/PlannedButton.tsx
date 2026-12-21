import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";

/** 暂不可用的图标按钮把提示挂在外层，避免禁用按钮收不到悬停。 */
export function PlannedControl({ children }: { children: ReactNode }) {
  const { t } = useTranslation();
  return (
    <span title={t("ribbon.comingSoon")} className="flex">
      {children}
    </span>
  );
}
