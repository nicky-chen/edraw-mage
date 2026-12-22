import { useTranslation } from "react-i18next";

import { Icon, type IconName } from "@/components/icons/Icon";
import { cn } from "@/lib/utils";

export type RailItemId =
  "outline" | "template" | "symbols" | "text" | "image" | "icon" | "sticker" | "chart" | "component";

const RAIL_ITEMS: readonly { id: RailItemId; icon: IconName }[] = [
  { id: "template", icon: "railTemplate" },
  { id: "symbols", icon: "railSymbols" },
  { id: "outline", icon: "numbering" },
  { id: "text", icon: "railText" },
  { id: "image", icon: "railImage" },
  { id: "icon", icon: "railIcon" },
  { id: "sticker", icon: "railSticker" },
  { id: "chart", icon: "railChart" },
  { id: "component", icon: "railComponent" },
];

export function LeftRail({
  active,
  outline,
  collapsed,
  onSelect,
  onToggleCollapse,
  onOpenSettings,
}: {
  active: RailItemId;
  outline?: boolean;
  collapsed?: boolean;
  onSelect: (id: RailItemId) => void;
  onToggleCollapse: () => void;
  /** 打开「选项」对话框（底部齿轮）。 */
  onOpenSettings: () => void;
}) {
  const { t } = useTranslation();
  return (
    <nav
      className="flex w-rail shrink-0 flex-col items-center border-r border-border bg-background"
      aria-label={t("rail.nav")}
    >
      <button
        type="button"
        title={collapsed ? t("rail.expand") : t("rail.collapse")}
        aria-label={collapsed ? t("rail.expand") : t("rail.collapse")}
        aria-expanded={!collapsed}
        onClick={onToggleCollapse}
        className="flex h-10 shrink-0 w-full items-center justify-center text-foreground hover:text-primary"
      >
        <Icon name={collapsed ? "chevronsRight" : "chevronsLeft"} size={20} strokeWidth={2.5} />
      </button>
      <div className="flex min-h-0 max-h-rail-list w-full flex-1 flex-col items-center justify-between gap-1 overflow-y-auto">
        {RAIL_ITEMS.map(({ id, icon }) => {
          if (id === "outline" && !outline) return null;
          const selected = id === active;
          const label = t(`rail.${id}`);
          return (
            <button
              key={id}
              type="button"
              title={label}
              aria-label={label}
              aria-pressed={selected}
              onClick={() => onSelect(id)}
              className={cn(
                "group flex h-rail-item w-full shrink-0 flex-col items-center text-xs leading-4",
                selected ? "text-primary" : "text-foreground",
              )}
            >
              <span
                className={cn(
                  "flex h-8 w-8 shrink-0 items-center justify-center rounded-md",
                  selected ? "bg-accent" : "group-hover:bg-secondary",
                )}
              >
                <Icon name={icon} size={20} className="text-current" />
              </span>
              <span>{label}</span>
            </button>
          );
        })}
      </div>
      <button
        type="button"
        title={t("tabs.options")}
        aria-label={t("tabs.options")}
        onClick={onOpenSettings}
        className="mb-2 mt-auto flex shrink-0 h-8 w-8 items-center justify-center rounded-md text-foreground hover:bg-secondary"
      >
        <Icon name="settings" size={20} strokeWidth={2.4} className="text-current" />
      </button>
    </nav>
  );
}
