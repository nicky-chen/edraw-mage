import { useState } from "react";
import { useTranslation } from "react-i18next";

import { Icon, type IconName } from "@/components/icons/Icon";
import { cn } from "@/lib/utils";

/** 右侧面板。 */
export type PanelId = "style" | "guide" | "slides" | "properties";

const ITEMS: readonly { id: PanelId; icon: IconName }[] = [
  { id: "style", icon: "stylePanel" },
  { id: "properties", icon: "propertySheet" },
  { id: "slides", icon: "viewFirst" },
  { id: "guide", icon: "guide" },
];

/**
 * 右侧图标条：顶部的收起 / 展开按钮 + 样式 / 幻灯片 / 操作指南三个入口。
 * 再次点击当前面板的入口（或顶部的收起按钮）即收起面板；收起状态下点顶部按钮展开 `resume`
 * （编辑器记住的上次的面板），不固定回到哪一个。
 */
export function RightRail({
  active,
  resume,
  onSelect,
}: {
  active: PanelId | null;
  /** 收起状态下再展开时打开的面板。 */
  resume: PanelId;
  onSelect: (id: PanelId | null) => void;
}) {
  const { t } = useTranslation();
  const [showData, setShowData] = useState(resume === "properties");
  if (active === "properties" && !showData) setShowData(true);
  const toggle = () => onSelect(active === null ? resume : null);
  return (
    <nav className="flex w-right-strip shrink-0 flex-col items-center border-l border-border bg-background">
      <button
        type="button"
        title={active === null ? t("panel.expand") : t("panel.collapse")}
        aria-label={active === null ? t("panel.expand") : t("panel.collapse")}
        aria-expanded={active !== null}
        onClick={toggle}
        className="flex h-8 w-full items-center justify-center text-foreground hover:text-primary"
      >
        <Icon
          name={active === null ? "chevronsLeft" : "chevronsRight"}
          size={18}
          strokeWidth={2.5}
        />
      </button>
      <div className="flex w-full flex-col gap-2.5 pt-1.5">
        {ITEMS.map(({ id, icon }) => {
          if (id === "properties" && !showData) return null;
          const selected = id === active;
          return (
            <button
              key={id}
              type="button"
              title={t(`panel.${id}`)}
              aria-label={t(`panel.${id}`)}
              aria-pressed={selected}
              onClick={() => onSelect(selected ? null : id)}
              className={cn(
                "flex h-strip-item w-full items-center justify-center",
                selected
                  ? "bg-primary text-primary-foreground"
                  : "text-foreground hover:text-primary",
              )}
            >
              <Icon
                name={icon}
                size={20}
                strokeWidth={2}
                className={selected ? "text-primary-foreground" : undefined}
              />
            </button>
          );
        })}
      </div>
    </nav>
  );
}
