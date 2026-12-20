import { useTranslation } from "react-i18next";

import { Icon, type IconName } from "@/components/icons/Icon";
import { cn } from "@/lib/utils";

export type RailItemId =
  "template" | "symbols" | "text" | "image" | "icon" | "sticker" | "chart" | "component";

/**
 * 左栏的八个分栏。`available` 为假的是还没做的：按钮禁用、提示「暂未提供」，高亮不移动——
 * 界面上不留「看着可点、点了没反应」的东西。等对应的面板做出来再把这里改成真，
 * 并在 `EditorView` 里接上它的面板。
 */
const RAIL_ITEMS: readonly { id: RailItemId; icon: IconName; available: boolean }[] = [
  { id: "template", icon: "railTemplate", available: false },
  { id: "symbols", icon: "railSymbols", available: true },
  { id: "text", icon: "railText", available: true },
  { id: "image", icon: "railImage", available: false },
  { id: "icon", icon: "railIcon", available: false },
  { id: "sticker", icon: "railSticker", available: false },
  { id: "chart", icon: "railChart", available: false },
  { id: "component", icon: "railComponent", available: false },
];

/** 已经做出来的分栏（`EditorView` 只接受在这些里面切换）。 */
export const AVAILABLE_RAILS: readonly RailItemId[] = RAIL_ITEMS.filter(
  (item) => item.available,
).map((item) => item.id);

/** 左侧竖排图标栏：收起按钮 + 八个内容入口（没做的禁用）+ 底部的「选项」。 */
export function LeftRail({
  active,
  collapsed,
  onSelect,
  onToggleCollapse,
  onOpenSettings,
}: {
  active: RailItemId;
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
        className="flex h-ruler w-full items-center justify-center text-foreground hover:text-primary"
      >
        <Icon name={collapsed ? "chevronsRight" : "chevronsLeft"} size={14} />
      </button>
      <div className="mt-2 flex flex-col gap-4">
        {RAIL_ITEMS.map(({ id, icon, available }) => {
          const selected = available && id === active;
          const label = t(`rail.${id}`);
          return (
            <button
              key={id}
              type="button"
              disabled={!available}
              title={available ? label : t("rail.notAvailable")}
              aria-label={label}
              aria-pressed={selected}
              onClick={() => onSelect(id)}
              className={cn(
                "flex h-rail-item w-8 flex-col items-center justify-center gap-0.5 rounded-md text-xs leading-4",
                selected ? "bg-accent text-primary" : "text-foreground hover:bg-secondary",
                !available && "text-disabled hover:bg-transparent",
              )}
            >
              <Icon
                name={icon}
                size={20}
                className={cn(!available && "text-disabled", selected && "text-primary")}
              />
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
        className="mb-2 mt-auto flex h-8 w-8 items-center justify-center rounded-md text-foreground hover:bg-secondary"
      >
        <Icon name="settings" size={16} />
      </button>
    </nav>
  );
}
