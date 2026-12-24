import {templateCapability} from "@/lib/symbolDiscovery";
import {ProjectContext,Records} from "@/components/Projects";
import {AiContext,AiWorkspace} from "@/components/LocalAi";
import { Modal } from "@/components/ui/Modal";
import { createRecentList } from "@/lib/recentList";
import {Star, History, Columns2, ZoomOut, Sparkles,Ellipsis,ZoomIn,ChevronLeft,ChevronRight} from "lucide-react";
import {
  Fragment,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ButtonHTMLAttributes,
  type ChangeEvent,
  type KeyboardEvent,
  type ReactNode,
} from "react";
import { useTranslation } from "react-i18next";
import type { TFunction } from "i18next";

import { Icon, type IconName } from "@/components/icons/Icon";
import { Button } from "@/components/ui/button";
import type { TemplateSummary } from "@/lib/types/bindings/TemplateSummary";
import { cn } from "@/lib/utils";
import { categoryIcon, subcategoryIcon } from "./subcategoryIcons";
import { useTemplateCatalog } from "./useTemplateCatalog";

/**
 * 一级分类的显示顺序（横幅上从左到右，对标参考软件的首页）。
 * 目录里没有内容的分类不摆出来；目录里多出来的分类按目录顺序排在最后。
 */
const CATEGORY_ORDER = [
  "featured",
  "flowchart",
  "mindmap",
  "org",
  "network",
  "architecture",
  "common",
  "chart",
] as const;
const KNOWN_CATEGORIES: readonly string[] = CATEGORY_ORDER;

/** 进首页时停在的分类。 */
const DEFAULT_CATEGORY = "flowchart";
/** 「全部」子分类的标识：目录里给了它的分类默认选它；「全部」的网格不带首尾两张功能卡。 */
const ALL = "all";

/** 带 NEW 角标的子分类。 */
const NEW_BADGE = new Set<string>(["creative"]);

/** 左侧导航项（两段，中间一条分隔线）。 */
const NAV_GROUPS: readonly (readonly { id: NavId; icon: IconName; disabled?: boolean }[])[] = [
  [
    { id: "home", icon: "home" },
    { id: "import", icon: "import" },
  ],
  [
    { id: "examples", icon: "template" },
    { id: "helpCenter", icon: "help" },
  ],
];
type NavId = "home" | "import" | "examples" | "helpCenter";

/**
 * 目录没拿到（加载中 / 拉取失败）时的静态占位：横幅上摆出全部一级分类，流程图这一类用固定的子分类卡片，
 * 网格里是五张精选模板。标识都是契约里固定的；占位缩略图是自绘的小示意图，只表达版式，不是任何产品的模板。
 */
const PLACEHOLDER_CATEGORY = "flowchart";
const PLACEHOLDER_SUBCATEGORIES = [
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
const PLACEHOLDER_TEMPLATES = ["weekly", "order", "release", "leave", "support"] as const;

/** 子分类的显示名：按标识翻译（`start.sub.<id>`），没有词条时显示标识。 */
function subName(t: TFunction, id: string): string {
  return t(`start.sub.${id}`, { defaultValue: id });
}

/** 一级分类的显示名：按标识翻译（`start.category.<id>`），没有词条时显示标识。 */
function categoryName(t: TFunction, id: string): string {
  return t(`start.category.${id}`, { defaultValue: id });
}

/** 模板的显示名：按标识翻译（`template.<id>`），没有词条时显示标识。 */
function templateName(t: TFunction, id: string): string {
  return t(`template.${id}`, { defaultValue: id });
}

/** 模板缩略图：引擎给的 SVG 片段（没有外层 svg）按 viewBox 等比缩进缩略框，留白居中。内容来自自家引擎。 */
function Thumbnail({ summary }: { summary: TemplateSummary }) {
  return (
    <svg
      viewBox={`0 0 ${summary.width} ${summary.height}`}
      className="h-full w-full"
      aria-hidden="true"
      dangerouslySetInnerHTML={{ __html: summary.thumbnail }}
    />
  );
}

/** 模板缩略图：自绘的小示意图，只表达版式，不是任何产品的模板。 */
function PlaceholderThumb({ variant }: { variant: number }) {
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

interface CardProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  /** 卡片名称（也是按钮的可读名称），画在缩略框下方。 */
  label: string;
  children: ReactNode;
  /** 缩略框额外的类：底色、虚线边之类。 */
  boxClassName?: string;
  /** 不可用的卡片：名称用弱文字，悬停不变色。 */
  unavailable?: boolean;
}

/** 网格里的一张卡片：216×136 的缩略框 + 下方一行名称。模板卡、空白卡、社区卡共用。 */
function Card({
  label,
  children,
  boxClassName,
  unavailable = false,
  className,
  ...button
}: CardProps) {
  return (
    <button
      type="button"
      {...button}
      className={cn("group min-w-0 rounded-lg border border-transparent bg-secondary p-1.5 text-left transition-colors hover:border-primary/60 focus-visible:border-primary", unavailable && "cursor-not-allowed", className)}
    >
      <span
        className={cn(
          "flex h-thumb-h w-full items-center justify-center overflow-hidden rounded-md border border-transparent bg-background p-1 transition-colors group-hover:border-primary/60",
          unavailable && "group-hover:border-border",
          boxClassName,
        )}
      >
        {children}
      </span>
      <span
        className={cn(
          "mt-2 block w-full truncate px-0.5 pb-1 text-xs",
          unavailable ? "text-muted-foreground" : "text-foreground",
        )}
      >
        {label}
      </span>
    </button>
  );
}

/** 网格里的一张模板卡：目录里的模板带引擎缩略图；没目录时是自绘的占位。 */
interface CardItem {
  id: string;
  summary: TemplateSummary | null;
}

// 用实际排布确定上下行，响应式列数改变时也能保留相同的列。
function moveCard(event: KeyboardEvent<HTMLDivElement>) {
  if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey || event.nativeEvent.isComposing) return;
  if (!(event.target instanceof HTMLButtonElement)) return;
  const keys = ["Home", "End", "ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown"];
  if (!keys.includes(event.key)) return;
  // 方向键也能走到分类行末的「更多」。聚焦后保留下拉框原生按键，首尾键只定位卡片。
  const buttons = 'button:not(:disabled):not([data-star]):not([data-preview]):not([aria-disabled="true"])';
  const cards = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement | HTMLSelectElement>(
    event.key.startsWith("Arrow") ? buttons + ", select:not(:disabled)" : buttons,
  ));
  const current = cards.indexOf(event.target);
  if (current < 0) return;
  const firstRow = cards[0].getBoundingClientRect().top;
  const nextRow = cards.findIndex((b) => b.getBoundingClientRect().top > firstRow + 1);
  if (event.key === "ArrowUp" || event.key === "ArrowDown") {
    event.preventDefault();
    if (nextRow < 0 || (event.key === "ArrowUp" ? current < nextRow : current >= cards.length - (cards.length % nextRow || nextRow))) return;
  }
  const columns = nextRow < 0 ? cards.length : nextRow;
  const next = [0, cards.length - 1, current - 1, current + 1, current - columns, current + columns][keys.indexOf(event.key)];
  event.preventDefault();
  cards[Math.max(0, Math.min(next, cards.length - 1))].focus();
}

const favorites = createRecentList("start.favoriteTemplates", Number.MAX_SAFE_INTEGER);
const recentTemplates = createRecentList("start.recentTemplates", 12);

function StarButton({name, saved, toggle}: {name:string; saved:boolean; toggle:()=>void}) {
  const { t } = useTranslation();
  const label = saved ? t("studio.remove", { name }) : t("studio.save", { name });
  return <button data-star type="button" aria-label={label} title={label}
    className="flex h-8 w-8 shrink-0 items-center justify-center rounded-md border border-border bg-background text-foreground transition-colors hover:bg-accent hover:text-primary"
    onClick={toggle}>
    <Star size={16} className={saved ? "fill-primary text-primary" : ""} aria-hidden/>
  </button>;
}

function TemplateCard({ item, name, busy, onOpen, onPreview, saved, toggle }: {
  saved: boolean;
  toggle: () => void;
  item: CardItem;
  name: string;
  busy: boolean;
  onOpen: (id: string) => void;
  onPreview: (id: string, button: HTMLButtonElement) => void;
}) {
  const {t} = useTranslation();
  const [hover, setHover] = useState(false);
  const [focus, setFocus] = useState(false);
  const placeholder = PLACEHOLDER_TEMPLATES.findIndex((id) => id === item.id);
  const label = t("start.previewTemplate",{name});
  return (
    <div className="relative min-w-0"
      onMouseEnter={() => setHover(true)} onMouseLeave={() => setHover(false)}
      onFocus={() => setFocus(true)} onBlur={e => {
        if (!e.currentTarget.contains(e.relatedTarget)) setFocus(false);
      }}>
      <Card
        label={name}
        title={name}
        className="w-full"
        data-template={item.summary?.id}
        onKeyDown={e => {
          if (e.key === " " && item.summary) {
            e.preventDefault();
            if (!e.repeat) onPreview(item.id,e.currentTarget);
          }
        }}
        onClick={() => onOpen(item.id)}
        disabled={busy}
        aria-busy={busy || undefined}
      >
        {item.summary ? <Thumbnail summary={item.summary} /> : <PlaceholderThumb variant={placeholder} />}
      </Card>
      {item.summary && (hover || focus) && <button type="button" data-preview
        disabled={busy} title={label} aria-label={label} aria-haspopup="dialog"
        className="absolute right-3 top-3 flex h-8 w-8 items-center justify-center rounded-md border border-border bg-background text-foreground hover:bg-accent hover:text-primary"
        onClick={e => {
          const card = e.currentTarget.previousElementSibling;
          if (card instanceof HTMLButtonElement) onPreview(item.id,card);
        }}>
        <ZoomIn size={17} />
      </button>}
      {item.summary && (hover || focus || saved) && <div className="absolute left-3 top-3">
        <StarButton name={name} saved={saved} toggle={toggle}/>
      </div>}
    </div>
  );
}

function EmptyState({ icon, text }: { icon: IconName; text: string }) {
  return (
    <div className="flex h-40 flex-col items-center justify-center gap-2 text-xs text-muted-foreground">
      <Icon name={icon} size={28} className="text-tertiary" />
      <p>{text}</p>
    </div>
  );
}

export interface StartPageProps {
  /** 新建空白文档。 */
  onNew: (preset?:string) => void;
  onOpenSettings: () => void;
  /** 打开内置模板：成功后由外壳切到编辑器；失败时 reject，消息可直接展示。 */
  onOpenTemplate: (template: string) => Promise<void>;
  /** 帮助中心：打开操作指南所在的视图。 */
  onHelpCenter: () => void;
  /** 打开「打开」对话框：列出库里的文档，打开一份或切过去。 */
  onOpen: () => void;
}

/**
 * 首页：边栏（新建 / 打开 / 导航 / 选项）+ 横幅搜索与分类 + 分类标题与子分类卡片 + 模板网格。
 * 子分类与模板一律来自引擎的模板目录（进入首页取一次）；目录没拿到时显示静态占位，可重试。
 * 视图只做渲染与输入转发：点模板卡把标识交给外壳去新建文档。
 */
export function StartPage({
  onNew,
  onOpenSettings,
  onOpenTemplate,
  onHelpCenter,
  onOpen,
}: StartPageProps) {
  const { t } = useTranslation();
  const files=useContext(ProjectContext);
  const ai=useContext(AiContext);
  const { catalog, failed, retry } = useTemplateCatalog();
  const [category, setCategory] = useState(DEFAULT_CATEGORY);
  /** 选中的子分类；null 表示这一类的默认项（有「全部」选「全部」，否则第一项）。 */
  const [sub, setSub] = useState<string | null>(null);
  /** 搜索框里的文字。 */
  const [query, setQuery] = useState("");
  /** 用来匹配的搜索词（输入法组字期间不跟着变，免得拼音把结果筛空）。 */
  const [needle, setNeedle] = useState("");
  const [shelf, setShelf] = useState<"saved" | "recent" | null>(null);
  const [saved, setSaved] = useState(favorites.read);
  const [recents, setRecents] = useState(recentTemplates.read);
  const toggleFavorite = (id: string) => setSaved(saved.includes(id) ? favorites.remove(id) : favorites.push(id));
  const [compare, setCompare] = useState<TemplateSummary | null>(null);
  const [large, setLarge] = useState(false);
  const [previewSet, setPreviewSet] = useState<CardItem[]>([]);
  const [personal, setPersonal] = useState(false);
  const personalSwitch = useRef<HTMLButtonElement>(null);
  const personalTarget = useRef<boolean | null>(null);
  function switchPersonal(open: boolean) {
    personalTarget.current = open;
    setPersonal(open);
  }
  useLayoutEffect(() => {
    if (personalTarget.current !== personal) return;
    personalTarget.current = null;
    personalSwitch.current?.focus();
  }, [personal]);
  /** 正在打开的模板；null 表示没有在打开。 */
  const [previewId,setPreviewId] = useState<string | null>(null);
  const previewTrigger = useRef<HTMLButtonElement | null>(null);
  const previewBar = useRef<HTMLDivElement>(null);
  const [opening, setOpening] = useState<string | null>(null);
  const [openError, setOpenError] = useState<string | null>(null);
  const featuredRef = useRef<HTMLDivElement>(null);
  const resultsRef = useRef<HTMLDivElement>(null);
  const openingRef = useRef(false);
  /** 点「示例」时精选区还没渲染（在搜索 / 个人模板视图里）：等切回分类视图再滚过去。 */
  const pendingScroll = useRef(false);

  useEffect(() => {
    if (!pendingScroll.current || !featuredRef.current) return;
    pendingScroll.current = false;
    // jsdom 没有 scrollIntoView
    featuredRef.current.scrollIntoView?.({ block: "start", behavior: "smooth" });
  });

  /** 横幅上摆出来的分类：目录到位后只留有模板的，顺序照 CATEGORY_ORDER。 */
  const visibleCategories = useMemo(() => {
    if (!catalog) return [...KNOWN_CATEGORIES];
    const withTemplates = catalog.categories.filter((group) =>
      group.subcategories.some((item) => item.templates.length > 0),
    );
    const rank = (id: string) => {
      const index = KNOWN_CATEGORIES.indexOf(id);
      return index === -1 ? KNOWN_CATEGORIES.length : index;
    };
    return [...withTemplates].sort((a, b) => rank(a.id) - rank(b.id)).map((group) => group.id);
  }, [catalog]);
  // 当前分类被目录筛掉了（比如目录到位前点的）就落到第一个分类上
  const activeCategory = visibleCategories.includes(category)
    ? category
    : (visibleCategories[0] ?? DEFAULT_CATEGORY);
  const activeCategoryName = categoryName(t, activeCategory);
  const categoryButtons = visibleCategories.slice(0, 8);
  const overflowCategory = visibleCategories.length > categoryButtons.length && !categoryButtons.includes(activeCategory);

  const entry = catalog?.categories.find((group) => group.id === activeCategory) ?? null;
  /** 当前分类下的子分类卡片；目录没拿到时只有流程图用固定的占位卡片。 */
  const subs: { id: string; templates: TemplateSummary[] }[] = entry
    ? entry.subcategories.map((item) => ({ id: item.id, templates: item.templates }))
    : !catalog && activeCategory === PLACEHOLDER_CATEGORY
      ? PLACEHOLDER_SUBCATEGORIES.map((id) => ({ id, templates: [] }))
      : [];
  const currentSub =
    subs.find((item) => item.id === sub) ?? subs.find((item) => item.id === ALL) ?? subs[0] ?? null;
  const templates: CardItem[] = catalog
    ? (currentSub?.templates ?? []).map((summary) => ({ id: summary.id, summary }))
    : PLACEHOLDER_TEMPLATES.map((id) => ({ id, summary: null }));
  /** 每个子分类（含「全部」）的网格都是三段：开头一张「新建空白绘图」，中间是模板，末尾一张社区模板入口。 */
  const withEnds = catalog !== null && currentSub !== null;

  /** 搜索结果：跨分类，按模板名或分类名（当前语言）做包含匹配，同一个模板只出现一次。 */
  const results = useMemo<CardItem[]>(() => {
    if (needle === "" && !shelf) return [];
    const hit = (text: string) => text.toLowerCase().includes(needle);
    if (!catalog) {
      return PLACEHOLDER_TEMPLATES.filter((id) => hit(templateName(t, id))).map((id) => ({
        id,
        summary: null,
      }));
    }
    const seen = new Set<string>();
    const out: CardItem[] = [];
    for (const group of catalog.categories) {
      const categoryHit = hit(categoryName(t, group.id));
      for (const item of group.subcategories) {
        for (const summary of item.templates) {
          if (seen.has(summary.id)) continue;
          if (categoryHit || (item.id !== ALL && hit(subName(t,item.id))) || hit(templateName(t, summary.id))) {
            seen.add(summary.id);
            out.push({ id: summary.id, summary });
          }
        }
      }
    }
    if (!shelf || needle) return out;
    const byId = new Map(out.map((item) => [item.id, item]));
    return (shelf === "saved" ? saved : recents)
      .map((id) => byId.get(id)).filter((item): item is CardItem => !!item);
  }, [needle, catalog, t, shelf, saved, recents]);
  const searching = needle !== "";
  // 预览期间保留浏览顺序，在收藏夹中取消收藏不会关掉弹窗或跳到下一张。
  const gallery = previewId ? previewSet : searching || shelf ? results : templates;
  const previewIndex = previewId ? gallery.findIndex(item => item.id === previewId) : -1;
  const preview = gallery[previewIndex]?.summary;
  const adjacent = (step:number) => {
    const other = gallery[previewIndex + step];
    return compare && other?.id === compare.id ? gallery[previewIndex + step*2]?.id : other?.id;
  };
  const previousId = adjacent(-1);
  const nextId = adjacent(1);
  const showPreview = (id:string,button:HTMLButtonElement) => {
    setPreviewSet(gallery);
    setLarge(false);
    setCompare(null);
    previewTrigger.current = button;
    setPreviewId(id);
  };
  const closePreview = () => setPreviewId(null);
  // 卡片与弹窗在同一次提交里切换。不要在下一帧把已经移走的键盘焦点拉回来。
  useLayoutEffect(() => {
    const trigger = previewTrigger.current;
    if (previewId || !trigger) return;
    previewTrigger.current = null;
    const target = trigger.isConnected ? trigger :
      resultsRef.current?.querySelector<HTMLButtonElement>("button[data-template]:enabled") ??
      document.querySelector<HTMLInputElement>('[data-view="start"] input[type="search"]');
    target?.focus({ preventScroll: true });
  }, [previewId]);
  useEffect(() => {
    if (!preview) return;
    const dialog = previewBar.current?.closest<HTMLElement>('[role="dialog"]');
    if (!dialog) return;
    const turn = (e: globalThis.KeyboardEvent) => {
      if (e.defaultPrevented || e.altKey || e.ctrlKey || e.metaKey || e.isComposing) return;
      const active = document.activeElement;
      if (e.key === "Tab") {
        const controls = dialog.querySelectorAll<HTMLElement>('button:enabled, [tabindex="0"]');
        const first = controls[0];
        const last = controls[controls.length - 1];
        if (active === dialog || !dialog.contains(active) || active === (e.shiftKey ? first : last)) {
          e.preventDefault();
          (e.shiftKey ? last : first)?.focus();
        }
        return;
      }
      // 放大图面自身可以滚动，不能把横向滚动误当作翻页。
      if (e.shiftKey) return;
      if (active?.hasAttribute("data-preview-scroll")) {
        const dx = e.key === "ArrowRight" ? 40 : e.key === "ArrowLeft" ? -40 : 0;
        const dy = e.key === "ArrowDown" ? 40 : e.key === "ArrowUp" ? -40 : 0;
        if (dx || dy) {
          e.preventDefault();
          active.scrollLeft += dx;
          active.scrollTop += dy;
        }
        return;
      }
      let next: string | undefined;
      switch (e.key) {
        case "Home": next = gallery.find(item => item.id !== compare?.id)?.id; break;
        case "End": next = [...gallery].reverse().find(item => item.id !== compare?.id)?.id; break;
        case "ArrowLeft": next = previousId; break;
        case "ArrowRight": next = nextId; break;
        default: return;
      }
      e.preventDefault();
      if (next) setPreviewId(next);
    };
    window.addEventListener("keydown", turn);
    return () => window.removeEventListener("keydown", turn);
  }, [previousId, preview, nextId, gallery, compare]);

  const clearSearch = () => {
    setQuery("");
    setNeedle("");
  };
  const pickCategory = (id: string) => {
    setCategory(id);
    setSub(null);
    setShelf(null);
    setPersonal(false);
    clearSearch();
  };
  const onInput = (event: ChangeEvent<HTMLInputElement>) => {
    const value = event.target.value;
    setQuery(value);
    if (!(event.nativeEvent as InputEvent).isComposing) setNeedle(value.trim().toLowerCase());
  };
  /** 回车 / 点「搜索」：结果已经随输入筛好了，这里只把结果滚到眼前。 */
  const submitSearch = () => {
    // jsdom 没有 scrollIntoView
    resultsRef.current?.scrollIntoView?.({ block: "start", behavior: "smooth" });
  };
  const openTemplate = async (id: string) => {
    if (openingRef.current) return;
    openingRef.current = true;
    setOpening(id);
    setOpenError(null);
    try {
      await onOpenTemplate(id);
      setRecents(recentTemplates.push(id));
    } catch (error) {
      setOpenError(
        t("start.openTemplateFailed", {
          reason: error instanceof Error ? error.message : String(error),
        }),
      );
    } finally {
      openingRef.current = false;
      setOpening(null);
    }
  };
  const showExamples = () => {
    ai.open(null);
    setShelf(null);
    setPersonal(false);
    clearSearch();
    if (featuredRef.current) {
      // jsdom 没有 scrollIntoView
      featuredRef.current.scrollIntoView?.({ block: "start", behavior: "smooth" });
    } else {
      pendingScroll.current = true;
    }
  };
  const resetView = () => {
    ai.open(null);
    setCategory(DEFAULT_CATEGORY);
    setSub(null);
    setShelf(null);
    setPersonal(false);
    clearSearch();
  };
  /** 左侧导航：「首页」回到默认视图，「示例」滚到精选模板区，「帮助中心」交给外壳；「导入」打开工程副本。 */
  const onNav = (id: NavId) => {
    if(id==="import") files?.pick(true);
    else if (id === "home") resetView();
    else if (id === "examples") showExamples();
    else if (id === "helpCenter") onHelpCenter();
  };

  return (
    <div className="flex min-h-0 flex-1" data-view="start">
      <aside ref={node => { if(node) node.inert = !!preview; }} className="start-nav flex w-start-sidebar shrink-0 flex-col bg-secondary px-5 pb-4 pt-4">
        <Button
          size="lg"
          className="w-start-btn bg-foreground text-background hover:bg-foreground/90"
          onClick={() => onNew()}
        >
          <span className="flex h-4 w-4 items-center justify-center rounded-sm bg-background text-foreground"><Icon name="plus" size={14} /></span>
          {t("start.new")}
        </Button>
        {/* 打开：库里的文档（开着的、收起的都在），由外壳的对话框去列和工程文件 */}
        <Button
          size="lg"
          variant="outline"
          className="mt-3 w-start-btn text-foreground hover:bg-background hover:text-foreground"
          onClick={onOpen}
        >
          <Icon name="open" size={16} className="text-muted-foreground" />
          {t("start.open")}
        </Button>
        <nav className="mt-4 flex flex-col" aria-label={t("start.home")}>
          {NAV_GROUPS.map((group, index) => (
            <div key={group[0].id} className={cn(index > 0 && "mt-2 border-t border-border pt-2")}>
              {group.map(({ id, icon, disabled }) => {
                const active = id === "home" && !ai.task;
                return (
                  <button
                    key={id}
                    type="button"
                    aria-current={active ? "page" : undefined}
                    aria-disabled={disabled || undefined}
                    title={disabled ? t("start.comingSoon") : undefined}
                    onClick={() => onNav(id)}
                    className={cn(
                      "flex h-10 w-full items-center gap-2.5 rounded-r-md px-3 text-left text-xs",
                      active ? "bg-background font-medium text-primary" : "text-foreground",
                      disabled ? "cursor-not-allowed text-disabled" : "hover:bg-background/60",
                    )}
                  >
                    <Icon
                      name={icon}
                      size={16}
                      className={
                        active
                          ? "text-primary"
                          : disabled
                            ? "text-disabled"
                            : "text-muted-foreground"
                      }
                    />
                    {t(`start.${id}`)}
                  </button>
                );
              })}
            </div>
          ))}
          <div className="mt-2 border-t border-border pt-2">
            <button type="button" aria-label={t("tabs.ai")} aria-current={ai.task?"page":undefined}
              onClick={()=>ai.open("agent")}
              className={cn("flex h-10 w-full items-center gap-2.5 rounded-md px-3 text-sm hover:bg-background/60",ai.task&&"bg-background font-medium text-primary")}>
              <Sparkles className="stroke-icon-blue" size={18}/>{t("tabs.ai")}
              <span className="rounded-full bg-badge px-1.5 text-xs font-bold text-white">HOT</span>
            </button>
          </div>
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

      <main ref={node => { if(node) node.inert = !!preview; }} key={ai.task?"ai":"home"} className={cn("flex min-w-0 flex-1 flex-col overflow-y-auto",ai.task?"bg-secondary":"bg-background")}>
        <div className="mr-start-inset flex h-start-gap shrink-0 items-center justify-end gap-2">
          {!ai.task && catalog && <div className="mr-auto flex items-center gap-1 pl-2">
            {(["saved", "recent"] as const).map((key) => {
              const Icon = key === "saved" ? Star : History;
              const active = !searching && shelf === key;
              return <button key={key} type="button" aria-current={active ? "page" : undefined}
                className={cn("inline-flex h-8 items-center gap-1.5 rounded-md px-2 text-xs hover:bg-accent", active ? "bg-accent text-primary" : "text-foreground")}
                onClick={() => { clearSearch(); setPersonal(false); setShelf(active ? null : key); }}>
                <Icon size={15} aria-hidden/>{t(`studio.${key}`)}
              </button>;
            })}
          </div>}
          {!ai.task&&<Button size="sm" variant="ghost" className="text-primary" onClick={()=>ai.open("agent")}><Sparkles size={16}/>{t("ai.task.agent")}</Button>}
          <button type="button" aria-label={t("start.settingsShortcut")} title={t("start.settingsShortcut")} onClick={onOpenSettings}
            className="flex h-8 w-8 items-center justify-center rounded-md text-muted-foreground hover:bg-accent">
            <Icon name="options" size={16} />
          </button>
        </div>
        {ai.task?<AiWorkspace home catalog={catalog}/>:<>
        <section
          className="start-hero relative mr-start-inset h-hero shrink-0 rounded-t-lg bg-gradient-to-r from-hero-from via-hero-mid to-hero-to pt-8"
          aria-label={t("start.searchPlaceholder")}
        >
          <form
            className="mx-auto flex h-10 w-hero-search max-w-full focus-within:ring-2 focus-within:ring-foreground/30 items-center gap-2 rounded-md bg-background/90 pl-3 pr-1"
            role="search"
            onSubmit={(event) => {
              event.preventDefault();
              submitSearch();
            }}
          >
            <Icon name="search" size={16} className="text-muted-foreground" />
            <input
              type="search"
              value={query}
              onChange={onInput}
              onKeyDown={event => {
                if (event.nativeEvent.isComposing || event.keyCode === 229) return;
                if (event.key === "ArrowDown" && results.length) {
                  event.preventDefault();
                  resultsRef.current?.querySelector<HTMLButtonElement>("button[data-template]")?.focus();
                } else if (event.key === "Escape" && query) {
                  event.preventDefault();
                  clearSearch();
                }
              }}
              onCompositionEnd={(event) =>
                setNeedle(event.currentTarget.value.trim().toLowerCase())
              }
              placeholder={t("start.searchPlaceholder")}
              aria-label={t("start.search")}
              className="min-w-0 flex-1 bg-transparent text-xs text-foreground outline-none placeholder:text-muted-foreground"
            />
            <Button type="submit">{t("start.search")}</Button>
          </form>
          <div onKeyDown={moveCard} className="start-categories flex items-start justify-center gap-4 px-3 pt-7 xl:gap-8">
            {visibleCategories[0]!=="featured"&&<AiCategory open={()=>ai.open("agent")}/>}
            {categoryButtons.map((id) => {
              const selected = id === activeCategory;
              const name = categoryName(t, id);
              return (
                <Fragment key={id}><button
                  type="button"
                  aria-pressed={selected}
                  onClick={() => pickCategory(id)}
                  className="relative flex min-w-0 flex-col items-center gap-2 text-white"
                >
                  <span
                    className={cn(
                      "flex items-center justify-center rounded-full bg-background",
                      selected
                        ? "h-cat-icon-active w-cat-icon-active ring-2 ring-background/60"
                        : "h-cat-icon w-cat-icon",
                    )}
                  >
                    <Icon name={categoryIcon(id)} size={26} />
                  </span>
                  <span className="w-full truncate text-center text-xs drop-shadow">{name}</span>
                  {selected && (
                    <span className="start-pointer absolute -bottom-10 left-1/2 h-4 w-4 -translate-x-1/2 rotate-45 bg-background" />
                  )}
                </button>{id==="featured"&&<AiCategory open={()=>ai.open("agent")}/>}</Fragment>
              );
            })}
            <label className="relative flex flex-col items-center gap-2 text-xs text-white"
              title={overflowCategory ? activeCategoryName : t("ai.more")}>
              <span className={cn("flex h-cat-icon w-cat-icon items-center justify-center rounded-full bg-background text-primary", overflowCategory && "ring-2 ring-background/60")}><Ellipsis size={24}/></span>
              <span className="min-w-0 max-w-full truncate">{overflowCategory ? activeCategoryName : t("ai.more")}</span>
              <select aria-label={t("ai.more")} value={activeCategory} className="absolute inset-0 cursor-pointer opacity-0" onChange={e=>pickCategory(e.target.value)}>{visibleCategories.map(id=><option key={id} value={id}>{categoryName(t,id)}</option>)}</select>
            </label>
          </div>
        </section>

        <div className="start-content px-6 pb-8 pt-9">
          {failed && (
            <div
              role="alert"
              className="mb-4 flex items-center gap-3 rounded-md border border-border bg-secondary px-3 py-2 text-xs text-foreground"
            >
              <span className="min-w-0 flex-1">{t("start.catalogFailed")}</span>
              <Button size="sm" onClick={retry}>
                {t("start.retry")}
              </Button>
            </div>
          )}
          {openError && (
            <div
              role="alert"
              className="mb-4 flex items-start gap-2 rounded-md border border-destructive/40 bg-background px-3 py-2 text-xs text-foreground"
            >
              <span className="min-w-0 flex-1 break-all">{openError}</span>
              <button
                type="button"
                title={t("common.close")}
                aria-label={t("common.close")}
                onClick={() => setOpenError(null)}
                className="shrink-0 text-tertiary hover:text-foreground"
              >
                <Icon name="close" size={14} />
              </button>
            </div>
          )}

          {searching || shelf ? (
            <div ref={resultsRef}>
              <h2 className="text-base font-semibold text-foreground">
                {shelf && !searching ? t(`studio.${shelf}`) : t("start.searchResults")}
                {shelf && !searching && <button type="button" onClick={()=>setShelf(null)} className="ml-3 text-xs font-normal text-primary hover:underline">{t("studio.browse")}</button>}
              </h2>
              {results.length > 0 ? (
                <div onKeyDown={moveCard} className="start-grid mt-4 grid grid-cols-4 gap-x-5 xl:grid-cols-5 xl:gap-x-7 gap-y-4">
                  {results.map((item) => (
                    <TemplateCard
                      key={item.id}
                      item={item}
                      name={templateName(t, item.id)}
                      busy={opening === item.id}
                      onOpen={openTemplate}
                      onPreview={showPreview}
                      saved={saved.includes(item.id)} toggle={()=>toggleFavorite(item.id)}
                    />
                  ))}
                </div>
              ) : (
                <EmptyState
                  icon="search"
                  text={shelf && !searching ? t(shelf === "saved" ? "studio.noSaved" : "studio.noRecent") : t("start.noSearchResults", { query: query.trim() })}
                />
              )}
            </div>
          ) : personal ? (
            <>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  title={t("start.back")}
                  aria-label={t("start.back")}
                  ref={personalSwitch}
                  onClick={() => switchPersonal(false)}
                  className="flex h-8 w-8 items-center justify-center rounded-md text-foreground hover:bg-secondary"
                >
                  <Icon name="back" size={16} />
                </button>
                <h2 className="text-base font-semibold text-foreground">
                  {t("start.personalTemplates")}
                </h2>
              </div>
              <div className="mt-6 rounded-md border border-border">
                <Records/>
              </div>
            </>
          ) : (
            <>
              <h2 className="text-base font-semibold text-foreground">{activeCategoryName}</h2>
              {subs.length > 0 && (
                <div onKeyDown={moveCard} className="start-grid mt-4 grid grid-cols-4 gap-x-5 xl:grid-cols-5 xl:gap-x-7 gap-y-4">
                  {subs.map((item) => {
                    const selected = item.id === currentSub?.id;
                    return (
                      <button
                        key={item.id}
                        type="button"
                        aria-pressed={selected}
                        title={subName(t, item.id)}
                        onClick={(event) => {
                          setSub(item.id);
                          event.currentTarget.scrollIntoView?.({block:"nearest",inline:"center"});
                        }}
                        className={cn(
                          "start-sub flex h-cat-card-h items-center gap-3 rounded-md border bg-background px-4 text-left text-xs text-foreground hover:border-primary/60",
                          selected
                            ? "border-primary ring-1 ring-primary"
                            : "border-border",
                        )}
                      >
                        <Icon name={subcategoryIcon(item.id)} size={20} />
                        <span className="truncate">{subName(t, item.id)}</span>
                        {NEW_BADGE.has(item.id) && (
                          <span className="ml-auto rounded-sm bg-badge px-1 text-xs leading-4 text-white">
                            {t("start.newBadge")}
                          </span>
                        )}
                      </button>
                    );
                  })}
                </div>
              )}

              <div ref={featuredRef} className="mt-10 flex items-center justify-between">
                <h2 className="text-base font-semibold text-foreground">
                  {t("start.featuredTemplates")}
                </h2>
                <button
                  type="button"
                  ref={personalSwitch}
                  onClick={() => switchPersonal(true)}
                  className="flex items-center gap-1 text-xs text-foreground hover:text-primary"
                >
                  <Icon name="template" size={14} />
                  {t("start.personalTemplates")}
                </button>
              </div>
              {withEnds || templates.length > 0 ? (
                <div onKeyDown={moveCard} className="start-grid mt-4 grid grid-cols-4 gap-x-5 xl:grid-cols-5 xl:gap-x-7 gap-y-4">
                  {withEnds && (
                    <Card
                      label={t("start.blankDrawing")}
                      boxClassName="bg-background"
                      onClick={() => onNew(currentSub?.id === ALL ? undefined : templates[0]?.id)}
                    >
                      <Icon name="plus" size={32} className="text-tertiary" />
                    </Card>
                  )}
                  {templates.map((item) => (
                    <TemplateCard
                      key={item.id}
                      item={item}
                      name={templateName(t, item.id)}
                      busy={opening === item.id}
                      onOpen={openTemplate}
                      onPreview={showPreview}
                      saved={saved.includes(item.id)} toggle={()=>toggleFavorite(item.id)}
                    />
                  ))}
                  {withEnds && (
                    <Card
                      label={t("start.moreCommunity")}
                      title={t("start.comingSoon")}
                      aria-disabled="true"
                      unavailable
                      boxClassName="border-dashed"
                    >
                      <Icon name="chevronsDown" size={24} className="text-disabled" />
                    </Card>
                  )}
                </div>
              ) : (
                <EmptyState icon="template" text={t("start.noTemplates")} />
              )}
            </>
          )}
        </div>
        </>}
      </main>
      {preview && <Modal title={templateName(t,preview.id)} onClose={closePreview}
        className="h-5/6 max-h-full w-4/5 max-w-5xl">
        <div ref={previewBar} className="flex flex-wrap items-center justify-end gap-2 border-b border-border px-3 py-2">
          <StarButton name={templateName(t,preview.id)} saved={saved.includes(preview.id)} toggle={()=>toggleFavorite(preview.id)}/>
          {gallery.length > 1 && <Button size="sm" variant="outline" aria-pressed={!!compare}
            onClick={()=>{
              setLarge(false);
              if(compare) setCompare(null);
              else { setCompare(preview); setPreviewId(nextId ?? previousId ?? preview.id); }
            }}>
            <Columns2 size={15}/>{t(compare ? "studio.exitCompare" : "studio.compare")}
          </Button>}
          {!compare && <Button size="sm" variant="outline" aria-pressed={large} onClick={()=>setLarge(!large)}>
            {large ? <ZoomOut size={15}/> : <ZoomIn size={15}/>}{t(large ? "studio.resetPreview" : "studio.magnify")}
          </Button>}
        </div>
        <div className="flex min-h-0 flex-1 items-center gap-2 bg-secondary p-2 sm:gap-3 sm:p-4">
          <Button size="sm" variant="outline" aria-label={t("start.previousTemplate")}
            disabled={!previousId} onClick={() => setPreviewId(previousId)}>
            <ChevronLeft size={18} />
          </Button>
          <div className="flex h-full min-w-0 flex-1 flex-col gap-2 md:flex-row">
            {[...(compare ? [compare] : []),preview].map((summary,index)=>(
              <div key={index} className="flex min-h-0 min-w-0 flex-1 flex-col rounded-md bg-background p-2">
                {compare && <div className="text-center text-xs font-medium">{templateName(t,summary.id)}</div>}
                <div key={summary.id} tabIndex={large ? 0 : undefined} data-preview-scroll={large || undefined}
                  aria-label={large ? templateName(t, summary.id) : undefined}
                  role={large ? "region" : undefined}
                  className="min-h-0 flex-1 overflow-auto focus-visible:ring-2 focus-visible:ring-primary">
                  <div className={large ? "template-magnified" : "h-full"}>
                    <Thumbnail summary={summary}/>
                  </div>
                </div>
              </div>
            ))}
          </div>
          <Button size="sm" variant="outline" aria-label={t("start.nextTemplate")}
            disabled={!nextId} onClick={() => setPreviewId(nextId)}>
            <ChevronRight size={18} />
          </Button>
        </div>
        <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-3">
          <span aria-live="polite" className="min-w-0 flex-1 text-sm text-muted-foreground">{templateName(t,preview.id)} · {previewIndex + 1} / {gallery.length}<span className="block text-xs">{t(`explore.${templateCapability(preview.id)}`)}</span></span>
          <Button onClick={() => {previewTrigger.current = null; setPreviewId(null); void openTemplate(preview.id);}}>{t("start.useTemplate")}</Button>
        </div>
      </Modal>}
    </div>
  );
}

function AiCategory({open}:{open:()=>void}){
  const {t}=useTranslation();
  return <button type="button" aria-label={t("tabs.ai")} className="relative flex flex-col items-center gap-2 text-xs text-white" onClick={open}><span className="flex h-cat-icon w-cat-icon items-center justify-center rounded-full bg-background text-primary"><Sparkles size={25}/></span>{t("tabs.ai")}<span className="absolute -right-4 -top-1 rounded-full bg-badge px-1 text-xs font-bold" aria-hidden>HOT</span></button>;
}
