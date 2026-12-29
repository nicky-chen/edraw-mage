import { Workflow, WandSparkles } from "lucide-react";
import { recommendedLayout } from "@/lib/recommendedLayout";
import { useCallback, useEffect, useLayoutEffect, useRef } from "react";
import { useTranslation } from "react-i18next";
import { ThemePreview } from "@/components/ThemePreview";
import { useEditorActions } from "@/lib/editorActions";
import { cn } from "@/lib/utils";
import { BigSplitTrigger } from "./designGroup";
import { nextThemeId } from "./commandSearch";
import { THEME_PREVIEW_DELAY_MS } from "@/lib/themePreview";
import {
  RibbonMenu,
  RibbonMenuIconItem,
  RibbonMenuHeading,
  type RibbonMenuTriggerProps,
  useCloseRibbonMenu,
} from "./RibbonMenu";

function Themes({ expanded = false }: { expanded?: boolean }) {
  const { t } = useTranslation();
  const close = useCloseRibbonMenu();
  const { themes, theme, themeScheme, applyTheme, setThemePreview } = useEditorActions();
  const track = useRef<HTMLDivElement>(null);
  const previewTimer = useRef<number | null>(null);
  const clearPreviewTimer = useCallback(() => {
    if (previewTimer.current !== null) {
      window.clearTimeout(previewTimer.current);
      previewTimer.current = null;
    }
  }, []);
  // 卸载（菜单收起、切走选项卡）时把还没出的预览计时与正在盖的预览一起收掉
  useEffect(
    () => () => {
      clearPreviewTimer();
      setThemePreview(null);
    },
    [clearPreviewTimer, setThemePreview],
  );
  useLayoutEffect(() => {
    const el = track.current;
    if (expanded || !el) return;
    const showActive = () => {
      const selected = el.children[themes.findIndex((item) => item.id === (theme ?? "default"))] as
        HTMLElement | undefined;
      if (!selected || !el.clientWidth) return;
      const left = selected.offsetLeft;
      const right = left + selected.offsetWidth - el.clientWidth;
      if (left < el.scrollLeft) el.scrollLeft = left;
      else if (right > el.scrollLeft) el.scrollLeft = right;
    };
    showActive();
    const observer = new ResizeObserver(showActive);
    observer.observe(el);
    return () => observer.disconnect();
  }, [expanded, theme, themes]);
  return (
    <div
      ref={track}
      className={
        expanded
          ? "grid grid-cols-6 gap-2 p-1"
          : "theme-track gallery-track relative flex snap-x snap-mandatory gap-2 overflow-x-auto"
      }
      onKeyDown={(e) => {
        const delta: Record<string, number> = {
          ArrowRight: 1,
          ArrowLeft: -1,
          ArrowUp: -6,
          ArrowDown: 6,
        };
        if (!expanded && ["ArrowDown", "ArrowUp"].includes(e.key)) return;
        if (!delta[e.key] && e.key !== "Home" && e.key !== "End") return;
        const buttons = Array.from(e.currentTarget.querySelectorAll("button"));
        const at = buttons.indexOf(e.target as HTMLButtonElement);
        if (at === -1) return;
        e.preventDefault();
        e.stopPropagation();
        const next =
          e.key === "Home" ? 0 : e.key === "End" ? buttons.length - 1 : at + delta[e.key]!;
        buttons[Math.min(buttons.length - 1, Math.max(0, next))]?.focus();
      }}
    >
      {themes.map((item) => {
        const label = t(`theme.${item.id}`);
        const active = item.id === (theme ?? "default");
        return (
          <button
            type="button"
            key={item.id}
            title={label}
            aria-label={label}
            role={expanded ? "menuitemradio" : undefined}
            aria-checked={expanded ? active : undefined}
            aria-pressed={expanded ? undefined : active}
            onPointerEnter={() => {
              clearPreviewTimer();
              const scheme = active ? themeScheme : 0;
              previewTimer.current = window.setTimeout(() => {
                previewTimer.current = null;
                setThemePreview({ theme: item.id, scheme });
              }, THEME_PREVIEW_DELAY_MS);
            }}
            onPointerLeave={() => {
              clearPreviewTimer();
              setThemePreview(null);
            }}
            onClick={() => {
              clearPreviewTimer();
              setThemePreview(null);
              if (expanded) close();
              applyTheme(item.id);
            }}
            className={cn(
              "flex shrink-0 snap-start flex-col items-center gap-1 rounded-md border-2 border-transparent bg-background hover:border-primary/50 focus-visible:border-primary focus-visible:outline-none",
              active && "border-primary",
            )}
          >
            <ThemePreview theme={item} scheme={active ? themeScheme : 0} />
            {expanded && <span className="w-14 truncate pb-1 text-xs">{label}</span>}
          </button>
        );
      })}
    </div>
  );
}
function ExpandThemes({ label, open, toggle, disabled }: RibbonMenuTriggerProps) {
  return (
    <div className="mt-1 flex h-design-action items-center rounded-md bg-secondary pl-2 pr-1">
      <Themes />
      <button
        type="button"
        aria-label={label}
        title={label}
        aria-haspopup="menu"
        aria-expanded={open}
        disabled={disabled}
        onClick={toggle}
        className={cn(
          "flex h-full w-5 shrink-0 items-center justify-center rounded-sm text-tertiary hover:bg-menu-hover",
          open && "bg-menu-hover",
        )}
      >
        <svg aria-hidden="true" width="10" height="10" viewBox="0 0 10 10" fill="currentColor">
          <path d="M2 1h6v1.6H2zM2 5h6L5 9z" />
        </svg>
      </button>
    </div>
  );
}

export function ThemeGallery({ quick = false }: { quick?: boolean }) {
  const { t } = useTranslation();
  const {
    themes,
    theme,
    applyTheme,
    openThemeStudio,
    scene,
    arrange,
    openLayout,
    openColorReplacement,
  } = useEditorActions();
  const label = t("ribbon.oneClickBeautify");
  if (quick) {
    const next = nextThemeId(themes, theme);
    const beautify = () => {
      if (next) applyTheme(next);
    };
    const empty = !scene?.items.length;
    return (
      <RibbonMenu
        label={label}
        icon="beautify"
        trigger={BigSplitTrigger}
        triggerProps={{
          active: false,
          arrowLabel: t("ribbon.moreOptionsNamed", { name: label }),
          onMain: beautify,
          mainDisabled: !next,
        }}
      >
        <RibbonMenuIconItem label={label} icon="beautify" onPick={beautify} disabled={!next} />
        <RibbonMenuIconItem
          label={t("replaceColors.layout")}
          iconNode={<Workflow size={16} />}
          onPick={openLayout}
          disabled={empty}
        />
        <RibbonMenuIconItem
          label={t("replaceColors.title")}
          icon="color"
          onPick={openColorReplacement}
          disabled={empty}
        />
        <RibbonMenuIconItem
          label={t("autoLayout.tidy")}
          iconNode={<WandSparkles size={16} />}
          disabled={empty}
          onPick={() =>
            arrange({ kind: "auto_layout", plan: recommendedLayout(scene?.doc.workspace) })
          }
        />
      </RibbonMenu>
    );
  }
  return (
    <RibbonMenu
      searchCommand="design.theme"
      label={t("ribbon.theme")}
      disabled={!themes.length}
      trigger={ExpandThemes}
    >
      <RibbonMenuHeading>{t("personalTheme.recommended")}</RibbonMenuHeading>
      <Themes expanded />
      <RibbonMenuIconItem
        label={t("personalTheme.mine")}
        icon="theme"
        onPick={() => openThemeStudio(true)}
      />
    </RibbonMenu>
  );
}
