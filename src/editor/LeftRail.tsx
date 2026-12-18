import { useTranslation } from "react-i18next";

import { Icon, type IconName } from "@/components/icons/Icon";
import { cn } from "@/lib/utils";

export type RailItemId =
  "template" | "symbols" | "text" | "image" | "icon" | "sticker" | "chart" | "component";

const RAIL_ITEMS: readonly { id: RailItemId; icon: IconName }[] = [
  { id: "template", icon: "railTemplate" },
  { id: "symbols", icon: "railSymbols" },
  { id: "text", icon: "railText" },
  { id: "image", icon: "railImage" },
  { id: "icon", icon: "railIcon" },
  { id: "sticker", icon: "railSticker" },
  { id: "chart", icon: "railChart" },
  { id: "component", icon: "railComponent" },
];

/** 左侧竖排图标栏：收起按钮 + 八个内容入口 + 底部设置。 */
export function LeftRail({
  active,
  collapsed,
  onSelect,
  onToggleCollapse,
}: {
  active: RailItemId;
  collapsed?: boolean;
  onSelect: (id: RailItemId) => void;
  onToggleCollapse: () => void;
}) {
  const { t } = useTranslation();
  return (
    <nav
      className="flex w-rail shrink-0 flex-col items-center border-r border-border bg-background"
      aria-label={t("rail.template")}
    >
      <button
        type="button"
        title={collapsed ? t("rail.expand") : t("rail.collapse")}
        aria-label={collapsed ? t("rail.expand") : t("rail.collapse")}
        aria-expanded={!collapsed}
        onClick={onToggleCollapse}
        className="flex h-ruler w-full items-center justify-center text-foreground hover:text-primary"
      >
        <Icon name={collapsed ? "chevronsRight" : "chevronsLeft"} size={14} />
      </button>
      <div className="mt-2 flex flex-col gap-4">
        {RAIL_ITEMS.map(({ id, icon }) => {
          const selected = id === active;
          return (
            <button
              key={id}
              type="button"
              title={t(`rail.${id}`)}
              aria-label={t(`rail.${id}`)}
              aria-pressed={selected}
              onClick={() => onSelect(id)}
              className={cn(
                "flex h-rail-item w-8 flex-col items-center justify-center gap-0.5 rounded-md text-xs leading-4",
                selected ? "bg-accent text-primary" : "text-foreground hover:bg-secondary",
              )}
            >
              <Icon name={icon} size={20} className={cn(selected && "text-primary")} />
              <span>{t(`rail.${id}`)}</span>
            </button>
          );
        })}
      </div>
      <button
        type="button"
        title={t("qat.settings")}
        aria-label={t("qat.settings")}
        className="mb-2 mt-auto flex h-8 w-8 items-center justify-center rounded-md text-foreground hover:bg-secondary"
      >
        <Icon name="settings" size={16} />
      </button>
    </nav>
  );
}
