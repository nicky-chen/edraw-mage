import { useCallback, useEffect, useRef } from "react";
import { useTranslation } from "react-i18next";

import type { ThemeScheme } from "@/lib/types/bindings/ThemeScheme";
import { useEditorActions } from "@/lib/editorActions";
import { THEME_PREVIEW_DELAY_MS } from "@/lib/themePreview";
import { cn } from "@/lib/utils";

import { SmallButton } from "./RibbonControls";
import { RibbonMenu, RibbonMenuHeading, useCloseRibbonMenu } from "./RibbonMenu";

/**
 * 设计 → 美化 组的「颜色」下拉：列出当前主题的各组配色方案，当前方案高亮，选了就给当前页
 * 套用（当前主题 + 该方案）。文档还没记主题时预览默认方案，目录没有该主题时禁用（禁用态不带
 * 下拉箭头，与「尚未开放的入口」的约定一致）。
 */
export function ThemeSchemeMenu() {
  const { t } = useTranslation();
  const { themes, theme, themeScheme, applyTheme } = useEditorActions();
  const label = t("ribbon.color");
  const current = themes.find((item) => item.id === (theme ?? "default")) ?? null;
  const schemes = current?.schemes ?? [];

  // 目录尚未加载或缺少需要的主题时无法选择。
  if (!current || schemes.length === 0) {
    return (
      <span title={t("theme.pickFirst")} className="flex">
        <SmallButton icon="color" label={label} disabled />
      </span>
    );
  }
  return (
    <RibbonMenu searchCommand="design.color" icon="color" label={label}>
      <RibbonMenuHeading>{t(`theme.${current.id}`)}</RibbonMenuHeading>
      <div role="group" aria-label={label} className="px-1 py-0.5">
        {schemes.map((scheme, index) => (
          <SchemeRow
            key={scheme.id}
            themeId={current.id}
            index={index}
            scheme={scheme}
            active={index === (theme ? themeScheme : 0)}
            onPick={() => applyTheme(current.id, index)}
          />
        ))}
      </div>
    </RibbonMenu>
  );
}

/** 一行方案：名字 + 示意色带，点了套用（当前主题 + 该方案）并收起菜单。
 *  收起回调要在浮层里取（`useCloseRibbonMenu` 读的是浮层内的上下文），所以单独成组件。 */
function SchemeRow({
  themeId,
  index,
  scheme,
  active,
  onPick,
}: {
  themeId: string;
  index: number;
  scheme: ThemeScheme;
  active: boolean;
  onPick: () => void;
}) {
  const { t } = useTranslation();
  const close = useCloseRibbonMenu();
  const { setThemePreview } = useEditorActions();
  const previewTimer = useRef<number | null>(null);
  const clearPreviewTimer = useCallback(() => {
    if (previewTimer.current !== null) {
      window.clearTimeout(previewTimer.current);
      previewTimer.current = null;
    }
  }, []);
  useEffect(
    () => () => {
      clearPreviewTimer();
      setThemePreview(null);
    },
    [clearPreviewTimer, setThemePreview],
  );
  const name = t(`theme.scheme.${scheme.id}`);
  return (
    <button
      type="button"
      role="menuitem"
      title={name}
      aria-label={name}
      aria-current={active ? "true" : undefined}
      onPointerEnter={() => {
        clearPreviewTimer();
        previewTimer.current = window.setTimeout(() => {
          previewTimer.current = null;
          setThemePreview({ theme: themeId, scheme: index });
        }, THEME_PREVIEW_DELAY_MS);
      }}
      onPointerLeave={() => {
        clearPreviewTimer();
        setThemePreview(null);
      }}
      onClick={() => {
        clearPreviewTimer();
        setThemePreview(null);
        close();
        onPick();
      }}
      className={cn(
        "flex w-full items-center gap-2 rounded-sm px-2 py-1 text-left hover:bg-accent hover:text-primary",
        active && "bg-accent text-primary",
      )}
    >
      <SchemeStrip scheme={scheme} />
      <span className="flex-1 whitespace-nowrap">{name}</span>
    </button>
  );
}

/** 一组方案的示意色带：填充序列前五格（不足五格就全画）。颜色是文档数据，走内联样式。 */
function SchemeStrip({ scheme }: { scheme: ThemeScheme }) {
  const colors = scheme.fills.slice(0, 5);
  return (
    <span
      className="flex h-4 shrink-0 overflow-hidden rounded-sm border border-border"
      aria-hidden="true"
    >
      {colors.map((color, index) => (
        <span key={index} className="block h-full w-3" style={{ backgroundColor: color }} />
      ))}
    </span>
  );
}
