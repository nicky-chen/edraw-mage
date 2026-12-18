import { useTranslation } from "react-i18next";

import { Icon } from "@/components/icons/Icon";
import mark from "@/mark.svg";

export interface TitleBarProps {
  /** 当前是否在编辑器视图（文档标签高亮）。 */
  editorActive: boolean;
  docOpen: boolean;
  docTitle: string;
  onShowDoc: () => void;
  onCloseDoc: () => void;
  onNewDoc: () => void;
  /** 应用版本提示（来自后端），拿不到时为 undefined。 */
  versionTip?: string;
}

/**
 * 标题栏（36pt）：左侧给系统窗口按钮留位，其后是应用标识、文档标签与新建按钮。
 * 整条都是窗口拖拽区。macOS 上用 Tauri 的 Overlay 标题栏把系统按钮叠在这一条上。
 */
export function TitleBar({
  editorActive,
  docOpen,
  docTitle,
  onShowDoc,
  onCloseDoc,
  onNewDoc,
  versionTip,
}: TitleBarProps) {
  const { t } = useTranslation();
  return (
    <header
      data-tauri-drag-region=""
      className="flex h-chrome-title shrink-0 items-end bg-chrome-title"
    >
      <div data-tauri-drag-region="" className="w-traffic-lights shrink-0 self-stretch" />
      <div
        data-tauri-drag-region=""
        title={versionTip}
        className="flex h-full shrink-0 items-center gap-1.5 pr-4"
      >
        <img src={mark} width={18} height={18} alt="" draggable={false} />
        <span className="text-sm font-semibold text-foreground">{t("app.name")}</span>
      </div>

      {docOpen && (
        <div
          className="flex h-7 items-center rounded-t-md bg-background pr-1.5"
          data-active={editorActive}
        >
          <button
            type="button"
            role="tab"
            aria-selected={editorActive}
            onClick={onShowDoc}
            title={docTitle}
            className="flex h-full items-center gap-1.5 pl-3 pr-1 text-xs text-foreground"
          >
            <Icon name="doc" size={14} />
            <span className="max-w-28 truncate">{docTitle}</span>
          </button>
          <button
            type="button"
            aria-label={t("doc.close")}
            title={t("doc.close")}
            onClick={onCloseDoc}
            className="flex h-4 w-4 items-center justify-center rounded-sm text-tertiary hover:bg-secondary hover:text-foreground"
          >
            <Icon name="close" size={10} />
          </button>
        </div>
      )}

      <button
        type="button"
        aria-label={t("doc.newTab")}
        title={t("doc.newTab")}
        onClick={onNewDoc}
        className="mb-1 ml-2 flex h-6 w-6 items-center justify-center rounded-sm text-foreground hover:bg-background/60"
      >
        <Icon name="plus" size={14} />
      </button>
      <div data-tauri-drag-region="" className="h-full flex-1" />
    </header>
  );
}
