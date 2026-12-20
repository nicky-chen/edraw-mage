import { useTranslation } from "react-i18next";

import { Icon, type IconName } from "@/components/icons/Icon";
import { cn } from "@/lib/utils";

/** 右侧面板的两种内容。 */
export type PanelId = "style" | "guide";

const ITEMS: readonly { id: PanelId; icon: IconName }[] = [
  { id: "style", icon: "stylePanel" },
  { id: "guide", icon: "guide" },
];

/**
 * 右侧图标条：顶部的收起 / 展开按钮 + 样式 / 操作指南两个入口。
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
  const toggle = () => onSelect(active === null ? resume : null);
  return (
    <nav className="flex w-right-strip shrink-0 flex-col items-center border-l border-border bg-background">
      <button
        type="button"
        title={active === null ? t("panel.expand") : t("panel.collapse")}
        aria-label={active === null ? t("panel.expand") : t("panel.collapse")}
        aria-expanded={active !== null}
        onClick={toggle}
        className="flex h-ruler w-full items-center justify-center text-foreground hover:text-primary"
      >
        <Icon name={active === null ? "chevronsLeft" : "chevronsRight"} size={14} />
      </button>
      <div className="mt-0.5 flex flex-col">
        {ITEMS.map(({ id, icon }) => {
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
                selected ? "text-primary" : "text-foreground hover:text-primary",
              )}
            >
              <span
                className={cn(
                  "flex h-6 w-6 items-center justify-center rounded-md",
                  selected && id === "guide" && "bg-primary text-primary-foreground",
                )}
              >
                <Icon name={icon} size={18} />
              </span>
            </button>
          );
        })}
      </div>
    </nav>
  );
}
