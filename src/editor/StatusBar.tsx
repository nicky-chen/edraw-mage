import { useEffect, useRef, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";

import { Icon } from "@/components/icons/Icon";
import type { PageSummary } from "@/lib/types/bindings/PageSummary";

function StatusButton({
  label,
  icon,
  onClick,
  children,
}: {
  label: string;
  icon: Parameters<typeof Icon>[0]["name"];
  onClick?: () => void;
  children?: ReactNode;
}) {
  return (
    <button
      type="button"
      title={label}
      aria-label={label}
      onClick={onClick}
      className="flex h-6 items-center gap-1 rounded-sm px-1.5 text-xs text-foreground hover:bg-background"
    >
      <Icon name={icon} size={14} />
      {children}
    </button>
  );
}

const MIN_ZOOM = 0.1;
const MAX_ZOOM = 4;

/** 页面标签：单击切换，双击重命名（回车 / 失焦提交，Esc 取消），多于一页时可删除。 */
function PageTab({
  page,
  active,
  canDelete,
  onSelect,
  onRename,
  onDelete,
}: {
  page: PageSummary;
  active: boolean;
  canDelete: boolean;
  onSelect: () => void;
  onRename: (name: string) => void;
  onDelete: () => void;
}) {
  const { t } = useTranslation();
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(page.name);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!editing) return;
    inputRef.current?.select();
  }, [editing]);

  const finish = (commit: boolean) => {
    if (commit) {
      const name = draft.trim();
      if (name && name !== page.name) onRename(name);
    }
    setEditing(false);
  };

  return (
    <div
      role="tab"
      aria-selected={active}
      aria-label={page.name}
      title={active ? undefined : t("status.switchPage")}
      onDoubleClick={() => {
        setDraft(page.name);
        setEditing(true);
      }}
      onClick={() => {
        if (!editing) onSelect();
      }}
      className={
        active
          ? "flex h-full cursor-default items-center bg-background px-4 text-xs font-medium text-primary"
          : "flex h-full cursor-default items-center px-4 text-xs text-foreground hover:text-primary"
      }
    >
      {editing ? (
        <input
          ref={inputRef}
          aria-label={t("status.pageName")}
          value={draft}
          onChange={(event) => setDraft(event.target.value)}
          onBlur={() => finish(true)}
          onKeyDown={(event) => {
            if (event.key === "Enter") finish(true);
            else if (event.key === "Escape") finish(false);
            event.stopPropagation();
          }}
          className="w-24 rounded-sm border border-primary bg-background px-1 text-xs text-foreground outline-none"
        />
      ) : (
        page.name
      )}
      {!editing && canDelete && (
        <button
          type="button"
          title={t("status.deletePage")}
          aria-label={`${t("status.deletePage")} ${page.name}`}
          onClick={(event) => {
            event.stopPropagation();
            onDelete();
          }}
          className="ml-2 flex h-4 w-4 items-center justify-center rounded-sm text-tertiary hover:bg-secondary hover:text-foreground"
        >
          <Icon name="close" size={10} />
        </button>
      )}
    </div>
  );
}

/** 状态栏：左侧页面管理，右侧形状数、专注模式、放映、缩放与页面导航。 */
export function StatusBar({
  zoom,
  onZoomChange,
  shapeCount = 0,
  pages,
  activePage,
  onPageAdd,
  onPageSwitch,
  onPageRename,
  onPageDelete,
  onFitPage,
}: {
  zoom: number;
  onZoomChange: (zoom: number) => void;
  /** 整页适配：按当前页面尺寸与视口大小算缩放。 */
  onFitPage: () => void;
  shapeCount?: number;
  /** 全部页面（按顺序）。 */
  pages: PageSummary[];
  activePage: number;
  onPageAdd: () => void;
  onPageSwitch: (index: number) => void;
  onPageRename: (index: number, name: string) => void;
  onPageDelete: (index: number) => void;
}) {
  const { t } = useTranslation();
  const percent = Math.round(zoom * 100);
  return (
    <footer className="flex h-8 shrink-0 items-stretch bg-secondary text-xs text-foreground">
      <div className="flex items-center">
        <StatusButton label={t("status.pages")} icon="pages">
          {t("status.pages")}
          <Icon name="caretDown" size={10} className="text-tertiary" />
        </StatusButton>
        <button
          type="button"
          title={t("status.addPage")}
          aria-label={t("status.addPage")}
          onClick={onPageAdd}
          className="ml-1 flex h-6 w-6 items-center justify-center rounded-sm hover:bg-background"
        >
          <Icon name="plus" size={14} />
        </button>
        <div
          role="tablist"
          aria-label={t("status.pages")}
          className="ml-4 flex h-full items-stretch"
        >
          {pages.map((page, index) => (
            <PageTab
              key={page.id}
              page={page}
              active={index === activePage}
              canDelete={pages.length > 1}
              onSelect={() => onPageSwitch(index)}
              onRename={(name) => onPageRename(index, name)}
              onDelete={() => onPageDelete(index)}
            />
          ))}
        </div>
      </div>

      <div className="ml-auto flex items-center gap-2 pr-4">
        <StatusButton label={t("status.shapeCount")} icon="shapeCount">
          {t("status.shapeCount")}: {shapeCount}
        </StatusButton>
        <StatusButton label={t("status.focus")} icon="focus">
          {t("status.focus")}
        </StatusButton>
        <StatusButton label={t("status.slideshow")} icon="slideshow" />
        <div className="flex items-center gap-1">
          <StatusButton
            label={t("status.zoomOut")}
            icon="zoomOut"
            onClick={() => onZoomChange(Math.max(MIN_ZOOM, zoom - 0.1))}
          />
          <input
            type="range"
            min={MIN_ZOOM * 100}
            max={MAX_ZOOM * 100}
            value={percent}
            aria-label={t("status.zoom")}
            onChange={(event) => onZoomChange(Number(event.target.value) / 100)}
            className="h-0.5 w-24 accent-primary"
          />
          <StatusButton
            label={t("status.zoomIn")}
            icon="zoomIn"
            onClick={() => onZoomChange(Math.min(MAX_ZOOM, zoom + 0.1))}
          />
        </div>
        <button
          type="button"
          title={t("status.zoom")}
          aria-label={t("status.zoom")}
          className="flex h-6 items-center gap-1 rounded-sm px-1.5 text-xs text-foreground hover:bg-background"
        >
          {percent}%
          <Icon name="caretDown" size={10} className="text-tertiary" />
        </button>
        <StatusButton label={t("status.pageNav")} icon="pageNav" />
        <StatusButton label={t("status.fitWhole")} icon="fitWhole" onClick={onFitPage} />
      </div>
    </footer>
  );
}
