import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";

import { Icon } from "@/components/icons/Icon";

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

/** 状态栏：左侧页面管理，右侧形状数、专注模式、放映、缩放与页面导航。 */
export function StatusBar({
  zoom,
  onZoomChange,
  shapeCount = 0,
}: {
  zoom: number;
  onZoomChange: (zoom: number) => void;
  shapeCount?: number;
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
          className="ml-1 flex h-6 w-6 items-center justify-center rounded-sm hover:bg-background"
        >
          <Icon name="plus" size={14} />
        </button>
        <button
          type="button"
          role="tab"
          aria-selected="true"
          className="ml-8 bg-background px-6 text-xs font-medium text-primary"
        >
          {t("status.pageName")}
        </button>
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
        <StatusButton
          label={t("status.fitWhole")}
          icon="fitWhole"
          onClick={() => onZoomChange(1)}
        />
      </div>
    </footer>
  );
}
