import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";

import type { IconName } from "@/components/icons/Icon";
import { cn } from "@/lib/utils";

import { BigButton, SmallButton } from "./RibbonControls";

/**
 * 还没开放的入口：功能区上一律是「禁用 + 统一提示」，不留看着能点、点了没反应的控件。
 * 外面套一层带 `title` 的 `span`——禁用按钮上的 `title` 在 WebKit 里不一定显示。
 * 不带下拉箭头（也没有 `aria-haspopup`）：箭头承诺了下拉，就没有点开却什么都没有的事。
 */
export function PlannedButton({
  icon,
  label,
  variant = "big",
  iconSize,
  className,
}: {
  icon: IconName;
  label: string;
  /** 形态：大按钮 / 顶部标签贴底的大按钮 / 两行堆叠用的紧凑大按钮 / 小按钮。 */
  variant?: "big" | "tall" | "compact" | "small";
  /** 大按钮的图标边长（紧凑形态常用 16 或 18）。 */
  iconSize?: number;
  className?: string;
}) {
  const { t } = useTranslation();
  const button =
    variant === "small" ? (
      <SmallButton icon={icon} label={label} disabled />
    ) : (
      <BigButton
        icon={icon}
        label={label}
        disabled
        iconSize={iconSize}
        tall={variant === "tall"}
        compact={variant === "compact"}
      />
    );
  return (
    <span title={t("ribbon.comingSoon")} className={cn("flex", className)}>
      {button}
    </span>
  );
}

/**
 * 右上入口这类纯图标按钮的禁用态：与 [`PlannedButton`] 同一个约定（禁用 + 外层提示）。
 * `children` 是已经 `disabled` 的按钮。
 */
export function PlannedControl({ children }: { children: ReactNode }) {
  const { t } = useTranslation();
  return (
    <span title={t("ribbon.comingSoon")} className="flex">
      {children}
    </span>
  );
}
