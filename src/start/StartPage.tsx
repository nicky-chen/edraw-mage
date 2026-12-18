import { useState } from "react";
import { useTranslation } from "react-i18next";

import { Icon, type IconName } from "@/components/icons/Icon";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

const CATEGORIES = [
  "featured",
  "flowchart",
  "mindmap",
  "org",
  "network",
  "architecture",
  "floorplan",
  "common",
  "chart",
  "more",
] as const;
type CategoryId = (typeof CATEGORIES)[number];

const CATEGORY_ICONS: Record<CategoryId, IconName> = {
  featured: "catFeatured",
  flowchart: "catFlowchart",
  mindmap: "catMindmap",
  org: "catOrg",
  network: "catNetwork",
  architecture: "catArchitecture",
  floorplan: "catFloorplan",
  common: "catCommon",
  chart: "catChart",
  more: "catMore",
};

const SUBCATEGORIES = [
  "all",
  "basic",
  "creative",
  "data",
  "swimlane",
  "bpmn",
  "event",
  "idef",
  "sdl",
  "workflow",
  "audit",
] as const;

/** 带 NEW 角标的子分类。 */
const NEW_BADGE = new Set<string>(["creative"]);

const TEMPLATES = ["weekly", "order", "release", "leave", "support"] as const;

const NAV_GROUPS: readonly (readonly { id: string; icon: IconName }[])[] = [
  [
    { id: "home", icon: "home" },
    { id: "import", icon: "import" },
  ],
  [
    { id: "examples", icon: "template" },
    { id: "helpCenter", icon: "help" },
  ],
];

/** 模板缩略图：自绘的小示意图，只表达版式，不是任何产品的模板。 */
function TemplateThumb({ variant }: { variant: number }) {
  const node = "fill-icon-blue-light stroke-icon-blue";
  const accent = "fill-icon-yellow";
  return (
    <svg viewBox="0 0 108 68" className="h-full w-full" aria-hidden="true">
      {variant === 0 && (
        <>
          <rect x="8" y="8" width="34" height="52" className={accent} />
          <rect x="48" y="10" width="52" height="8" className="fill-icon-blue" />
          {[24, 36, 48].map((y) => (
            <rect key={y} x="48" y={y} width="52" height="6" className={node} />
          ))}
        </>
      )}
      {variant === 1 && (
        <>
          <rect x="36" y="6" width="36" height="12" className={node} />
          <rect x="10" y="30" width="28" height="12" className={node} />
          <rect x="70" y="30" width="28" height="12" className={node} />
          <rect x="36" y="52" width="36" height="12" className={accent} />
          <path d="M54 18v6M54 24H24v6M54 24h30v6M54 42v10" className="stroke-icon-ink" />
        </>
      )}
      {variant === 2 && (
        <>
          <circle cx="54" cy="34" r="10" className={node} />
          <circle cx="22" cy="16" r="8" className={node} />
          <circle cx="86" cy="16" r="8" className={node} />
          <circle cx="22" cy="52" r="8" className={node} />
          <circle cx="86" cy="52" r="8" className={accent} />
          <path d="M30 20 46 28M78 20 62 28M30 48 46 40M78 48 62 40" className="stroke-icon-ink" />
        </>
      )}
      {variant === 3 && (
        <>
          <rect x="8" y="8" width="92" height="52" className="fill-none stroke-icon-blue" />
          {[26, 44].map((x) => (
            <path key={x} d={`M${x} 8v52`} className="stroke-icon-blue" />
          ))}
          <rect x="11" y="14" width="12" height="8" className="fill-icon-blue" />
          <rect x="29" y="26" width="12" height="8" className={node} />
          <rect x="47" y="40" width="48" height="8" className={accent} />
          <rect x="11" y="48" width="12" height="8" className={node} />
        </>
      )}
      {variant === 4 && (
        <>
          {[0, 1, 2, 3].map((i) => (
            <rect
              key={i}
              x={8 + i * 25}
              y="26"
              width="18"
              height="14"
              className={i === 2 ? accent : node}
            />
          ))}
          <path d="M26 33h7M51 33h7M76 33h7" className="stroke-icon-ink" />
          <rect x="14" y="8" width="72" height="8" className="fill-icon-blue" />
        </>
      )}
    </svg>
  );
}

/** 首页：边栏（新建 / 打开 / 导航 / 选项）+ 横幅搜索与分类 + 分类卡片 + 精选模板。 */
export function StartPage({
  onNew,
  onOpenSettings,
}: {
  onNew: () => void;
  onOpenSettings: () => void;
}) {
  const { t } = useTranslation();
  const [category, setCategory] = useState<CategoryId>("flowchart");
  const [sub, setSub] = useState<string>("all");

  return (
    <div className="flex min-h-0 flex-1" data-view="start">
      <aside className="flex w-start-sidebar shrink-0 flex-col bg-secondary px-5 pb-4 pt-4">
        <Button
          size="lg"
          className="w-start-btn bg-foreground text-background hover:bg-foreground/90"
          onClick={onNew}
        >
          <Icon name="plus" size={16} />
          {t("start.new")}
        </Button>
        <Button size="lg" variant="outline" className="mt-3 w-start-btn">
          <Icon name="open" size={16} />
          {t("start.open")}
        </Button>
        <nav className="mt-4 flex flex-col" aria-label={t("start.home")}>
          {NAV_GROUPS.map((group, index) => (
            <div key={group[0].id} className={cn(index > 0 && "mt-2 border-t border-border pt-2")}>
              {group.map(({ id, icon }) => {
                const active = id === "home";
                return (
                  <button
                    key={id}
                    type="button"
                    aria-current={active ? "page" : undefined}
                    className={cn(
                      "flex h-10 w-full items-center gap-2.5 rounded-r-md px-3 text-left text-xs",
                      active
                        ? "bg-background font-medium text-primary"
                        : "text-foreground hover:bg-background/60",
                    )}
                  >
                    <Icon
                      name={icon}
                      size={16}
                      className={active ? "text-primary" : "text-muted-foreground"}
                    />
                    {t(`start.${id}`)}
                  </button>
                );
              })}
            </div>
          ))}
        </nav>
        <button
          type="button"
          onClick={onOpenSettings}
          className="mt-auto flex h-10 w-full items-center gap-2.5 rounded-md px-3 text-left text-xs text-foreground hover:bg-background/60"
        >
          <Icon name="options" size={16} className="text-muted-foreground" />
          {t("start.options")}
        </button>
      </aside>

      <main className="flex min-w-0 flex-1 flex-col overflow-y-auto bg-background">
        <section
          className="relative mr-start-inset shrink-0 rounded-t-lg bg-gradient-to-r from-hero-from via-hero-mid to-hero-to pt-start-gap"
          aria-label={t("start.searchPlaceholder")}
        >
          <form
            className="mx-auto flex h-10 w-hero-search items-center gap-2 rounded-md bg-background/90 pl-3 pr-1"
            role="search"
          >
            <Icon name="search" size={16} className="text-muted-foreground" />
            <input
              type="search"
              placeholder={t("start.searchPlaceholder")}
              aria-label={t("start.search")}
              className="min-w-0 flex-1 bg-transparent text-xs text-foreground outline-none placeholder:text-muted-foreground"
            />
            <Button onClick={onNew}>{t("start.search")}</Button>
          </form>
          <div className="flex items-start justify-center gap-10 pb-7 pt-6">
            {CATEGORIES.map((id) => {
              const selected = id === category;
              return (
                <button
                  key={id}
                  type="button"
                  aria-pressed={selected}
                  onClick={() => setCategory(id)}
                  className="relative flex flex-col items-center gap-2 text-white"
                >
                  <span
                    className={cn(
                      "flex items-center justify-center rounded-full bg-background",
                      selected
                        ? "h-cat-icon-active w-cat-icon-active ring-2 ring-background/60"
                        : "h-cat-icon w-cat-icon",
                    )}
                  >
                    <Icon name={CATEGORY_ICONS[id]} size={26} />
                  </span>
                  <span className="text-xs drop-shadow">{t(`start.category.${id}`)}</span>
                  {selected && (
                    <span className="absolute -bottom-9 left-1/2 h-4 w-4 -translate-x-1/2 rotate-45 bg-background" />
                  )}
                </button>
              );
            })}
          </div>
        </section>

        <div className="px-6 pb-8 pt-9">
          <h2 className="text-base font-semibold text-foreground">
            {t(`start.category.${category}`)}
          </h2>
          <div className="mt-4 grid grid-cols-5 gap-x-7 gap-y-4">
            {SUBCATEGORIES.map((id) => {
              const selected = id === sub;
              return (
                <button
                  key={id}
                  type="button"
                  aria-pressed={selected}
                  onClick={() => setSub(id)}
                  className={cn(
                    "flex h-cat-card-h items-center gap-3 rounded-md border bg-background px-4 text-left text-xs text-foreground hover:border-primary/60",
                    selected ? "border-primary ring-1 ring-primary" : "border-border",
                  )}
                >
                  <Icon name={CATEGORY_ICONS[category]} size={20} />
                  <span className="truncate">{t(`start.sub.${id}`)}</span>
                  {NEW_BADGE.has(id) && (
                    <span className="ml-auto rounded-sm bg-badge px-1 text-xs leading-4 text-white">
                      {t("start.newBadge")}
                    </span>
                  )}
                </button>
              );
            })}
          </div>

          <div className="mt-10 flex items-center justify-between">
            <h2 className="text-base font-semibold text-foreground">
              {t("start.featuredTemplates")}
            </h2>
            <button
              type="button"
              className="flex items-center gap-1 text-xs text-foreground hover:text-primary"
            >
              <Icon name="template" size={14} />
              {t("start.personalTemplates")}
            </button>
          </div>
          <div className="mt-4 grid grid-cols-5 gap-x-7 gap-y-4">
            {TEMPLATES.map((id, index) => (
              <button key={id} type="button" onClick={onNew} className="group text-left">
                <span className="block h-thumb-h w-thumb overflow-hidden rounded-md border border-border bg-secondary transition-colors group-hover:border-primary/60">
                  <TemplateThumb variant={index} />
                </span>
                <span className="mt-2 block w-thumb truncate text-xs text-foreground">
                  {t(`start.template.${id}`)}
                </span>
              </button>
            ))}
          </div>
        </div>
      </main>
    </div>
  );
}
