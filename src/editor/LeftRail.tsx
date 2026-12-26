import { SlidersHorizontal } from "lucide-react";
import { useTranslation } from "react-i18next";

import { Icon, type IconName } from "@/components/icons/Icon";
import { cn } from "@/lib/utils";

export type RailItemId =
  | "outline"
  | "template"
  | "symbols"
  | "text"
  | "image"
  | "icon"
  | "sticker"
  | "chart"
  | "component";

export const RAIL_ITEMS: readonly { id: RailItemId; icon: IconName }[] = [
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
  visible,
  onManage,
}: {
  active: RailItemId;
  outline?: boolean;
  collapsed?: boolean;
  onSelect: (id: RailItemId) => void;
  onToggleCollapse: () => void;
  /** 打开「选项」对话框（底部齿轮）。 */
  onOpenSettings: () => void;
  visible?: readonly RailItemId[];
  onManage: () => void;
}) {
  const { t } = useTranslation();
  return (
    <nav
      className="flex w-rail shrink-0 flex-col items-center border-r border-panel-line bg-background"
      aria-label={t("rail.nav")}
      onKeyDown={(event) => {
        if (event.nativeEvent.isComposing || event.ctrlKey || event.metaKey || event.altKey) return;
        const target = event.target;
        if (!(target instanceof HTMLButtonElement)) return;
        if (["Enter", " ", "Delete", "Backspace"].includes(event.key)) {
          event.stopPropagation();
          return;
        }
        if (!["ArrowDown", "ArrowUp", "Home", "End", "ArrowLeft", "ArrowRight"].includes(event.key))
          return;
        event.preventDefault();
        event.stopPropagation();
        const buttons = Array.from(
          event.currentTarget.querySelectorAll<HTMLButtonElement>("button[aria-pressed]"),
        );
        const index = buttons.indexOf(target);
        if (event.key === "ArrowRight") {
          if (index >= 0 && target.getAttribute("aria-pressed") === "true" && !collapsed) {
            event.currentTarget.nextElementSibling
              ?.querySelector<HTMLElement>('input[type="search"], [role="treeitem"]')
              ?.focus();
          }
          return;
        }
        if (event.key === "ArrowLeft") return;
        const last = buttons.length - 1;
        const next =
          event.key === "Home"
            ? 0
            : event.key === "End"
              ? last
              : index < 0
                ? event.key === "ArrowDown"
                  ? 0
                  : last
                : (index + (event.key === "ArrowDown" ? 1 : last)) % buttons.length;
        buttons[next]?.focus();
      }}
    >
      <button
        type="button"
        title={collapsed ? t("rail.expand") : t("rail.collapse")}
        aria-label={collapsed ? t("rail.expand") : t("rail.collapse")}
        aria-expanded={!collapsed}
        onClick={onToggleCollapse}
        className="flex h-10 shrink-0 w-full items-center justify-center text-ribbon-ink hover:text-primary"
      >
        <Icon name={collapsed ? "chevronsRight" : "chevronsLeft"} size={22} strokeWidth={2.5} className="text-current" />
      </button>
      <div className="flex min-h-0 max-h-rail-list w-full flex-1 flex-col items-center justify-between gap-1 overflow-y-auto">
        {RAIL_ITEMS.map(({ id, icon }) => {
          if (id === "outline" ? !outline : visible && !visible.includes(id) && id !== active)
            return null;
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
                "group flex h-rail-item w-full shrink-0 flex-col items-center text-xs font-medium leading-4",
                selected ? "text-primary" : "text-foreground",
              )}
            >
              <span
                className={cn(
                  "flex h-8 w-8 shrink-0 items-center justify-center rounded-md",
                  selected ? "bg-rail-active" : "text-ribbon-ink group-hover:bg-secondary group-hover:text-primary",
                )}
              >
                <Icon name={icon} size={id === "sticker" ? 22 : 20} className="text-current" />
              </span>
              <span>{label}</span>
            </button>
          );
        })}
      </div>
      <div className="mb-2 mt-auto flex h-8 w-full shrink-0 items-center justify-center">
        <button
          type="button"
          onClick={onManage}
          title={t("rail.manageLeft")}
          aria-label={t("rail.manageLeft")}
          className="flex h-7 w-7 items-center justify-center rounded-md hover:bg-secondary"
        >
          <SlidersHorizontal size={16} />
        </button>
        <button
          type="button"
          title={t("tabs.options")}
          aria-label={t("tabs.options")}
          onClick={onOpenSettings}
          className="flex h-7 w-7 items-center justify-center rounded-md text-foreground hover:bg-secondary"
        >
          <Icon name="settings" size={17} strokeWidth={2.4} className="text-current" />
        </button>
      </div>
    </nav>
  );
}
