import { useState } from "react";
import { useTranslation } from "react-i18next";

import { Icon, type IconName } from "@/components/icons/Icon";
import { cn } from "@/lib/utils";

import { ENTRY_TAB_IDS, RIBBON_TAB_CONTENT, RIBBON_TAB_IDS, type RibbonTabId } from "./RibbonTabs";

export interface RibbonProps {
  activeTab: RibbonTabId;
  onTabChange: (tab: RibbonTabId) => void;
  onBack: () => void;
  canUndo?: boolean;
  canRedo?: boolean;
  onUndo?: () => void;
  onRedo?: () => void;
}

/** 快捷访问栏上的图标按钮（24×24 热区）。 */
function QatButton({
  icon,
  label,
  disabled,
  onClick,
}: {
  icon: IconName;
  label: string;
  disabled?: boolean;
  onClick?: () => void;
}) {
  return (
    <button
      type="button"
      title={label}
      aria-label={label}
      disabled={disabled}
      onClick={onClick}
      className="flex h-6 w-6 items-center justify-center rounded-sm text-foreground hover:bg-background disabled:text-disabled"
    >
      <Icon name={icon} size={16} />
    </button>
  );
}

/**
 * 功能区：快捷访问栏（返回 / 文件 / 撤销重做 / 保存 + 选项卡 + 搜索 + 右侧入口）
 * 与下方的选项卡内容。静态外壳阶段只切换选项卡，按钮不触发动作。
 */
export function Ribbon({
  activeTab,
  onTabChange,
  onBack,
  canUndo,
  canRedo,
  onUndo,
  onRedo,
}: RibbonProps) {
  const { t } = useTranslation();
  const [collapsed, setCollapsed] = useState(false);
  const Content = RIBBON_TAB_CONTENT[activeTab];

  return (
    <div className="shrink-0">
      <div className="flex h-8 items-center bg-secondary">
        <QatButton icon="back" label={t("qat.back")} onClick={onBack} />
        <button
          type="button"
          className="flex h-6 items-center gap-1 rounded-sm px-1.5 text-xs text-foreground hover:bg-background"
        >
          <Icon name="menu" size={16} />
          {t("qat.file")}
        </button>
        <span className="mx-1 h-4 w-px bg-border" />
        <QatButton icon="undo" label={t("qat.undo")} disabled={!canUndo} onClick={onUndo} />
        <QatButton icon="redo" label={t("qat.redo")} disabled={!canRedo} onClick={onRedo} />
        <span className="mx-1 h-4 w-px bg-border" />
        <QatButton icon="save" label={t("qat.save")} />
        <QatButton icon="caretDown" label={t("qat.moreSaveOptions")} />

        <div role="tablist" aria-label={t("qat.file")} className="ml-4 flex h-full items-stretch">
          {RIBBON_TAB_IDS.map((id) => {
            const label = t(`tabs.${id}`);
            const selected = id === activeTab;
            return (
              <button
                key={id}
                type="button"
                role={ENTRY_TAB_IDS.includes(id) ? "button" : "tab"}
                aria-selected={ENTRY_TAB_IDS.includes(id) ? undefined : selected}
                aria-haspopup={ENTRY_TAB_IDS.includes(id) ? "menu" : undefined}
                onClick={() => onTabChange(id)}
                className={cn(
                  "relative flex h-full items-center px-3 text-xs text-foreground hover:text-primary",
                  selected && "font-medium text-primary",
                )}
              >
                {label}
                {selected && (
                  <span className="absolute inset-x-2 bottom-0 h-0.5 rounded-full bg-primary" />
                )}
              </button>
            );
          })}
        </div>

        <div className="ml-3 flex h-6 w-search-box items-center gap-1.5 rounded-sm border border-border bg-background px-2 text-tertiary">
          <Icon name="search" size={14} />
          <input
            type="search"
            placeholder={t("qat.searchPlaceholder")}
            className="min-w-0 flex-1 bg-transparent text-xs text-foreground outline-none placeholder:text-tertiary"
          />
        </div>

        <div className="ml-auto flex items-center gap-0.5 pr-2">
          <button
            type="button"
            className="flex h-6 items-center gap-1 rounded-sm px-1.5 text-xs text-foreground hover:bg-background"
          >
            <Icon name="export" size={16} />
            {t("qat.export")}
          </button>
          <button
            type="button"
            className="flex h-6 items-center gap-1 rounded-sm px-1.5 text-xs text-foreground hover:bg-background"
          >
            <Icon name="share" size={16} />
            {t("qat.share")}
          </button>
          <QatButton icon="send" label={t("qat.send")} />
          <QatButton icon="settings" label={t("qat.settings")} />
          <QatButton icon="themeToggle" label={t("qat.appearance")} />
          <QatButton
            icon={collapsed ? "chevronsDown" : "chevronsUp"}
            label={collapsed ? t("qat.expandRibbon") : t("qat.collapseRibbon")}
            onClick={() => setCollapsed((v) => !v)}
          />
        </div>
      </div>

      {!collapsed && (
        <div
          role="tabpanel"
          className="flex h-ribbon items-stretch overflow-x-auto border-b border-border bg-background"
        >
          {Content ? <Content /> : null}
        </div>
      )}
    </div>
  );
}
