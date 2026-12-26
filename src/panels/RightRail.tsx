import { History, SlidersHorizontal } from "lucide-react";
import { useTranslation } from "react-i18next";

import { Icon, type IconName } from "@/components/icons/Icon";
import { cn } from "@/lib/utils";

/** 右侧面板。 */
export type PanelId = "style" | "guide" | "slides" | "properties";

export const PANEL_ITEMS: readonly { id: PanelId; icon: IconName }[] = [
  { id: "style", icon: "stylePanel" },
  { id: "properties", icon: "propertySheet" },
  { id: "slides", icon: "viewFirst" },
  { id: "guide", icon: "guide" },
];

/**
 * 右侧图标条：顶部的收起 / 展开按钮 + 样式 / 属性 / 幻灯片 / 操作指南四个入口。
 * 再次点击当前面板的入口（或顶部的收起按钮）即收起面板；收起状态下点顶部按钮展开 `resume`
 * （编辑器记住的上次的面板），不固定回到哪一个。
 */
export function RightRail({
  active,
  resume,
  onSelect,
  visible,
  onManage,
  onVersions,
  chart,
}: {
  active: PanelId | null;
  /** 收起状态下再展开时打开的面板。 */
  resume: PanelId;
  onSelect: (id: PanelId | null) => void;
  visible?: readonly (PanelId | "versions")[];
  onManage?: () => void;
  onVersions?: () => void;
  chart?: {active:boolean; toggle:()=>void};
}) {
  const { t } = useTranslation();
  const fallback = PANEL_ITEMS.find((item) => visible?.includes(item.id))?.id;
  const expand = visible && !visible.includes(resume) ? (fallback ?? resume) : resume;
  const toggle = () => chart?.active ? chart.toggle() : onSelect(active === null ? expand : null);
  return (
    <nav
      onKeyDown={(event) => {
        if (event.ctrlKey || event.metaKey || event.altKey || event.nativeEvent.isComposing) return;
        if (["ArrowUp", "ArrowDown", "Home", "End"].includes(event.key)) {
          const buttons = Array.from(event.currentTarget.querySelectorAll("button"));
          const index = buttons.findIndex((el) => el === event.target);
          if (index < 0) return;
          event.stopPropagation();
          event.preventDefault();
          const n = buttons.length;
          const step = event.key === "ArrowDown" ? 1 : -1;
          buttons[
            event.key === "Home" ? 0 : event.key === "End" ? n - 1 : (index + step + n) % n
          ]?.focus();
        } else if (
          ["ArrowLeft", "ArrowRight", " ", "Enter", "Delete", "Backspace"].includes(event.key)
        )
          event.stopPropagation();
      }}
      className="flex w-right-strip shrink-0 flex-col items-center border-l border-border bg-background"
    >
      <button
        type="button"
        title={active === null && !chart?.active ? t("panel.expand") : t("panel.collapse")}
        aria-label={active === null && !chart?.active ? t("panel.expand") : t("panel.collapse")}
        aria-expanded={active !== null || !!chart?.active}
        onClick={toggle}
        className="flex h-8 shrink-0 w-full items-center justify-center text-foreground hover:text-primary"
      >
        <Icon
          name={active === null && !chart?.active ? "chevronsLeft" : "chevronsRight"}
          size={18}
          strokeWidth={2.5}
        />
      </button>
      <div className="flex min-h-0 w-full flex-col gap-2.5 overflow-y-auto pt-1.5">
        {chart && <button type="button" title={t("chartEdit.edit")} aria-label={t("rail.chart")}
          aria-pressed={chart.active} onClick={chart.toggle}
          className={cn("flex h-strip-item shrink-0 w-full items-center justify-center", chart.active?"bg-primary text-primary-foreground":"text-foreground hover:text-primary")}>
          <Icon name="chart" size={20} className={chart.active?"text-primary-foreground":undefined}/>
        </button>}
        {PANEL_ITEMS.map(({ id, icon }) => {
          if (visible && !visible.includes(id) && id !== active)
            return null;
          const selected = !chart?.active && id === active;
          return (
            <button
              key={id}
              type="button"
              title={t(`panel.${id}`)}
              aria-label={t(`panel.${id}`)}
              aria-pressed={selected}
              onClick={() => onSelect(selected ? null : id)}
              className={cn(
                "flex h-strip-item shrink-0 w-full items-center justify-center",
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
        {visible?.includes("versions") && onVersions && (
          <button
            type="button"
            onClick={onVersions}
            title={t("project.versions")}
            aria-label={t("project.versions")}
            className="flex h-strip-item w-full shrink-0 items-center justify-center hover:text-primary"
          >
            <History size={20} />
          </button>
        )}
      </div>
      {onManage && (
        <button
          type="button"
          onClick={onManage}
          title={t("rail.manageRight")}
          aria-label={t("rail.manageRight")}
          className="mb-2 mt-auto flex size-8 shrink-0 items-center justify-center rounded-md hover:bg-secondary"
        >
          <SlidersHorizontal size={16} />
        </button>
      )}
    </nav>
  );
}
