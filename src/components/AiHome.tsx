import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import {
  Presentation,
  PanelsTopLeft,
  Network,
  Workflow,
  ChartPie,
  Route,
  GitFork,
  ListTree,
  House,
  Cpu,
  Cable,
  Waypoints,
  FlaskConical,
  Dna,
  SquareDashed,
  CalendarRange,
  ChartGantt,
  Columns3,
  Database,
  LayoutDashboard,
  FileChartColumn,
  NotebookTabs,
  Grid2X2,
  Image,
  Shapes,
  Sticker,
  ImagePlus,
  Ellipsis,
  SlidersHorizontal,
  Lightbulb,
  Search,
  X,
} from "lucide-react";
import { cn } from "@/lib/utils";
import type { TemplateCatalog } from "@/lib/types/bindings/TemplateCatalog";
import type { TemplateSummary } from "@/lib/types/bindings/TemplateSummary";

const icons = {
  slide: Presentation,
  architecture: PanelsTopLeft,
  framework: Network,
  mind: GitFork,
  chart: ChartPie,
  road: Route,
  flow: Workflow,
  sequence: ListTree,
  floor: House,
  org: Network,
  circuit: Cpu,
  process: Cable,
  topology: Waypoints,
  science: FlaskConical,
  biology: Dna,
  class: SquareDashed,
  timeline: CalendarRange,
  gantt: ChartGantt,
  swimlane: Columns3,
  er: Database,
  lean: LayoutDashboard,
  info: FileChartColumn,
  card: NotebookTabs,
  swot: Grid2X2,
  poster: Image,
  symbol: Shapes,
  sticker: Sticker,
  other: ImagePlus,
};
export type AiKind = keyof typeof icons;
const diagram: AiKind[] = [
  "slide",
  "architecture",
  "framework",
  "mind",
  "chart",
  "road",
  "flow",
  "sequence",
];
const image: AiKind[] = ["floor", "org", "circuit", "process", "topology", "science", "biology"];
const extra: AiKind[] = [
  "class",
  "timeline",
  "gantt",
  "swimlane",
  "er",
  "lean",
  "info",
  "card",
  "swot",
];
const moreImages: AiKind[] = ["poster", "symbol", "sticker", "other"];
const imageInk = [
  "stroke-icon-red",
  "stroke-icon-orange",
  "stroke-icon-blue",
  "stroke-icon-purple",
  "stroke-icon-orange",
  "stroke-icon-green",
  "stroke-icon-green",
];
const ink = [
  "stroke-icon-blue",
  "stroke-icon-red",
  "stroke-icon-purple",
  "stroke-icon-green",
  "stroke-icon-blue",
  "stroke-icon-orange",
  "stroke-icon-blue",
  "stroke-icon-purple",
];
const categories: Partial<Record<AiKind, string>> = {
  mind: "mindmap",
  chart: "chart",
  flow: "flowchart",
  org: "org",
  sequence: "uml",
  class: "uml",
  architecture: "architecture",
  topology: "network",
  swimlane: "flowchart",
  floor: "floorplan",
  process: "flowchart",
  road: "timeline",
};
export function isPictureType(kind?: AiKind) {
  return !!kind && (image.includes(kind) || moreImages.includes(kind));
}
const ratios = ["auto", "1:1", "3:4", "4:3", "9:16", "16:9"] as const;
const levels = ["sd", "hd", "uhd"] as const;
type Ratio = (typeof ratios)[number];
type Quality = (typeof levels)[number];
export type ImageOptions = { ratio: Ratio; level: Quality };
export const defaultImageOptions: ImageOptions = { ratio: "auto", level: "sd" };
export function pixelSize(ratio: Ratio, level: Quality) {
  const edge = { sd: 1024, hd: 1536, uhd: 2048 }[level];
  const [w, h] = ratio === "auto" ? [1, 1] : ratio.split(":").map(Number);
  return [w, h].map((v) => (edge * v) / Math.max(w, h)).join("x");
}
function Pop({
  label,
  trigger,
  children,
  wide = false,
}: {
  label: string;
  trigger: ReactNode;
  children: (close: () => void) => ReactNode;
  wide?: boolean;
}) {
  const [open, set] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const anchor = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const panel = menu.current;
    const button = anchor.current;
    const main = button?.closest("main");
    if (!open || !panel || !button || !main) return;
    const place = () => {
      const area = main.getBoundingClientRect();
      const rect = button.getBoundingClientRect();
      const above = rect.top - area.top - 8;
      const below = area.bottom - rect.bottom - 8;
      const up = above >= panel.scrollHeight || above >= below;
      panel.style.bottom = up ? "calc(100% + 4px)" : "auto";
      panel.style.top = up ? "auto" : "calc(100% + 4px)";
      panel.style.maxHeight = Math.max(0, up ? above : below) + "px";
      const left = wide
        ? rect.left + (rect.width - panel.offsetWidth) / 2
        : rect.right - panel.offsetWidth;
      panel.style.left =
        Math.max(area.left + 4, Math.min(left, area.right - panel.offsetWidth - 4)) -
        rect.left +
        "px";
    };
    place();
    main.addEventListener("scroll", place);
    window.addEventListener("resize", place);
    return () => {
      main.removeEventListener("scroll", place);
      window.removeEventListener("resize", place);
    };
  }, [open, wide]);
  useEffect(() => {
    if (!open) return;
    const outside = (e: Event) => {
      if (!root.current?.contains(e.target as Node)) set(false);
    };
    document.addEventListener("pointerdown", outside);
    document.addEventListener("focusin", outside);
    return () => {
      document.removeEventListener("pointerdown", outside);
      document.removeEventListener("focusin", outside);
    };
  }, [open]);
  function close() {
    set(false);
    anchor.current?.focus();
  }
  return (
    <div
      ref={root}
      className="relative shrink-0"
      onKeyDown={(e) => {
        if (e.key === "Escape" && open) {
          e.stopPropagation();
          e.preventDefault();
          close();
        }
        if (!["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight"].includes(e.key)) return;
        e.preventDefault();
        const focus = () => {
          const buttons = Array.from(menu.current?.querySelectorAll("button") ?? []);
          const i = buttons.findIndex((b) => b === document.activeElement);
          const next = ["ArrowDown", "ArrowRight"].includes(e.key) ? 1 : -1;
          buttons[
            i < 0
              ? next > 0
                ? 0
                : buttons.length - 1
              : (i + next + buttons.length) % buttons.length
          ]?.focus();
        };
        if (!open) {
          set(true);
          requestAnimationFrame(focus);
        } else focus();
      }}
    >
      <button
        type="button"
        ref={anchor}
        aria-label={label}
        title={label}
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={(event) => {
          event.currentTarget.focus({ preventScroll: true });
          set(!open);
        }}
        className={cn(
          "flex items-center justify-center border bg-background hover:border-primary aria-expanded:border-primary",
          wide
            ? "h-8 gap-2 rounded-md border-secondary px-3 text-xs shadow-md"
            : "h-9 w-9 rounded-full border-border",
        )}
      >
        {trigger}
      </button>
      {open && (
        <div
          ref={menu}
          role="menu"
          onClickCapture={(event) => {
            // WebKit 的鼠标点击不会默认聚焦按钮，选完比例后仍要响应方向键和 Esc。
            (event.target as Element).closest("button")?.focus({ preventScroll: true });
          }}
          aria-label={label}
          className={cn(
            "absolute z-20 overflow-y-auto overscroll-contain rounded-lg bg-background text-left text-xs shadow-md",
            wide ? "ai-ratio-popup w-ai-ratios p-3" : "w-ai-menu p-1",
          )}
        >
          {children(() => set(false))}
        </div>
      )}
    </div>
  );
}
export function AiChoice({
  kind,
  choose,
  options,
  onOptions,
}: {
  kind: AiKind;
  choose: (kind?: AiKind) => void;
  options: ImageOptions;
  onOptions: (value: ImageOptions) => void;
}) {
  const { t } = useTranslation();
  const Icon = icons[kind];
  const name = t(`aiKind.${kind}`);
  const { ratio, level } = options;
  return (
    <>
      <button
        type="button"
        aria-label={t("aiHome.dismiss", { type: name })}
        onClick={() => choose()}
        className="flex h-8 shrink-0 items-center gap-2 rounded-md border border-secondary bg-background px-2.5 text-xs shadow-md hover:border-primary"
      >
        <Icon size={16} />
        {name}
        <X size={12} className="text-tertiary" />
      </button>
      {isPictureType(kind) && (
        <Pop
          wide
          label={t("aiHome.ratio")}
          trigger={
            <>
              <SlidersHorizontal size={15} />
              {ratio === "auto" ? t("aiHome.auto") : ratio}
              <span className="border-l border-border pl-2">{t(`aiHome.${level}`)}</span>
            </>
          }
        >
          {() => (
            <>
              <p className="mb-3 text-tertiary">{t("aiHome.ratio")}</p>
              <div className="grid grid-cols-6 gap-3">
                {ratios.map((r) => {
                  const [w, h] = r === "auto" ? [1, 1] : r.split(":").map(Number);
                  return (
                    <button
                      key={r}
                      type="button"
                      role="menuitemradio"
                      aria-checked={r === ratio}
                      className="flex h-14 flex-col items-center justify-center gap-1 rounded-lg border border-border hover:bg-secondary aria-checked:border-primary"
                      onClick={() => {
                        onOptions({ ratio: r, level });
                      }}
                    >
                      <svg
                        width="20"
                        height="20"
                        viewBox="-10 -10 20 20"
                        className={r === "auto" ? "hidden" : ""}
                      >
                        <rect
                          x={(-8 * w) / Math.max(w, h)}
                          y={(-8 * h) / Math.max(w, h)}
                          width={(16 * w) / Math.max(w, h)}
                          height={(16 * h) / Math.max(w, h)}
                          rx={1}
                          fill="none"
                          stroke="currentColor"
                        />
                      </svg>
                      {r === "auto" ? (
                        <>
                          <Lightbulb size={20} />
                          {t("aiHome.smart")}
                        </>
                      ) : (
                        r
                      )}
                    </button>
                  );
                })}
              </div>
              <p className="mb-3 mt-5 text-tertiary">{t("aiHome.quality")}</p>
              <div className="grid grid-cols-3 gap-3">
                {levels.map((l) => (
                  <button
                    type="button"
                    key={l}
                    role="menuitemradio"
                    aria-checked={level === l}
                    onClick={() => {
                      onOptions({ ratio, level: l });
                    }}
                    className="flex h-ai-compact items-center justify-center gap-1 rounded-lg border border-border hover:bg-secondary aria-checked:border-primary"
                  >
                    {t(`aiHome.${l}`)}
                    <span className="text-tertiary">{pixelSize(ratio, l).replace("x", "×")}</span>
                  </button>
                ))}
              </div>
            </>
          )}
        </Pop>
      )}
    </>
  );
}

/** 控件始终挂载，折叠的项脱离文档流，宽度仍可用于下次扩窗和切换语言。 */
function useTypeRows() {
  const root = useRef<HTMLDivElement>(null);
  const [counts, setCounts] = useState([diagram.length, image.length]);
  useLayoutEffect(() => {
    const rows = Array.from(root.current?.querySelectorAll<HTMLElement>(".ai-type-row") ?? []);
    const measure = () => {
      const visible = rows.map((row) => {
        const gap = parseFloat(getComputedStyle(row).columnGap) || 0;
        const children = Array.from(row.children);
        let available =
          row.clientWidth -
          children[0].getBoundingClientRect().width -
          children[children.length - 1].getBoundingClientRect().width -
          gap;
        let count = 0;
        for (const button of children.slice(1, -1)) {
          available -= button.getBoundingClientRect().width + gap;
          if (available < -0.5) break;
          count++;
        }
        return count;
      });
      setCounts((previous) => (previous.every((n, i) => visible[i] === n) ? previous : visible));
    };
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    for (const row of rows) {
      observer.observe(row);
      for (const item of row.children) observer.observe(item);
    }
    return () => observer.disconnect();
  }, []);
  return { root, counts };
}

export function AiSuggestions({
  catalog,
  kind,
  choose,
  fill,
}: {
  catalog?: TemplateCatalog | null;
  kind?: AiKind;
  choose: (k?: AiKind) => void;
  fill: (s: string) => void;
}) {
  const { t } = useTranslation();
  const [query, search] = useState("");
  const { root, counts } = useTypeRows();
  const items = useMemo(() => {
    const all = new Map<string, TemplateSummary>();
    const groups = catalog?.categories ?? [];
    const first = kind ? (categories[kind] ?? kind) : "featured";
    for (const group of [
      ...groups.filter((g) => g.id === first),
      ...groups.filter((g) => g.id !== first),
    ])
      for (const sub of group.subcategories)
        for (const item of sub.templates) all.set(item.id, item);
    const preferred: Partial<Record<AiKind | "home", string[]>> = {
      home: [
        "arch_system",
        "net_topology",
        "timeline_h_arrow",
        "arch_deploy",
        "chart_bar",
        "org_company",
      ],
      slide: ["common_compare", "common_pyramid", "chart_bar"],
      framework: ["arch_layered", "arch_system"],
      road: ["timeline_h_arrow", "timeline_v_dot"],
      timeline: ["common_timeline", "timeline_h_step"],
      sequence: ["signup", "order"],
      class: ["arch_system"],
      gantt: ["chart_gantt"],
      swimlane: ["purchase", "invoice"],
      er: ["arch_deploy", "arch_layered"],
      lean: ["common_kanban"],
      swot: ["common_table"],
      info: ["common_funnel"],
      card: ["common_list"],
      circuit: ["net_topology", "net_datacenter"],
      floor: ["arch_deploy"],
    };
    const order = preferred[kind ?? "home"] ?? [];
    const rank = (key: string) => (order.indexOf(key) < 0 ? order.length : order.indexOf(key));
    return Array.from(all.values()).sort((a, b) => rank(a.id) - rank(b.id));
  }, [catalog, kind]);
  const cards = items
    .map((item) => ({ item, name: t(`template.${item.id}`, { defaultValue: item.id }) }))
    .filter(({ name }) => name.toLowerCase().includes(query.trim().toLowerCase()))
    .slice(0, 18);
  return (
    <div className="mt-8" ref={root}>
      {([diagram, image] as const).map((row, index) => {
        const title = t(index ? "ai.task.generate" : "ai.task.diagram");
        const overflow = [...row.slice(counts[index]), ...(index ? moreImages : extra)];
        return (
          <div
            className="ai-type-row relative mb-3 flex items-center justify-center gap-3"
            key={index}
          >
            <div className="flex shrink-0 items-center gap-1.5 whitespace-nowrap border-r border-border pr-3 text-xs">
              {index === 1 && <span className="ai-tag ai-hot">HOT</span>}
              {title}
            </div>
            {row.map((k, i) => {
              const Icon = icons[k];
              return (
                <button
                  key={k}
                  type="button"
                  onClick={() => {
                    search("");
                    choose(kind === k ? undefined : k);
                  }}
                  aria-pressed={kind === k}
                  className={cn(
                    "flex h-9 w-max shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full border border-border bg-background px-4 text-sm hover:border-primary aria-pressed:border-primary aria-pressed:shadow-md",
                    i >= counts[index] ? "invisible absolute left-0 top-0" : "relative",
                  )}
                >
                  <Icon size={16} strokeWidth={1.6} className={(index ? imageInk : ink)[i]} />
                  {t(`aiKind.${k}`)}
                  {(k === "floor" || k === "science") && (
                    <span aria-hidden className="ai-tag absolute -right-1 -top-2.5">
                      New
                    </span>
                  )}
                </button>
              );
            })}
            <Pop
              label={t("aiHome.more", { type: title })}
              trigger={
                <Ellipsis
                  size={16}
                  className={kind && overflow.includes(kind) ? "text-primary" : undefined}
                />
              }
            >
              {(close) => (
                <>
                  <div className="px-3 py-2 text-tertiary">{t("aiHome.types")}</div>
                  {overflow.map((k) => {
                    const Icon = icons[k];
                    return (
                      <button
                        key={k}
                        role="menuitem"
                        aria-current={kind === k ? "true" : undefined}
                        className={cn(
                          "flex h-8 w-full items-center gap-1.5 rounded px-3 hover:bg-secondary focus:bg-secondary",
                          kind === k && "bg-accent text-primary",
                        )}
                        type="button"
                        onClick={() => {
                          close();
                          search("");
                          choose(kind === k ? undefined : k);
                        }}
                      >
                        <Icon size={15} />
                        {t(`aiKind.${k}`)}
                      </button>
                    );
                  })}
                </>
              )}
            </Pop>
          </div>
        );
      })}
      <div className="mb-6 mt-8 flex items-center justify-between gap-3">
        <h2 className="shrink-0 text-base font-semibold">{t("aiHome.recommend")}</h2>
        <label className="flex h-ai-compact w-ai-search min-w-0 items-center rounded-md border border-border bg-background px-2 focus-within:border-primary">
          <input
            type="search"
            value={query}
            aria-label={t("aiHome.recommend")}
            placeholder={t("aiHome.search")}
            onChange={(e) => search(e.target.value)}
            className="min-w-0 flex-1 bg-transparent text-sm outline-none"
          />
          <Search size={16} />
        </label>
      </div>
      <div className="grid grid-cols-1 gap-6 md:grid-cols-2 xl:grid-cols-3">
        {cards.map(({ item, name }) => (
          <button
            type="button"
            key={item.id}
            className="flex min-w-0 flex-col gap-2 rounded-xl bg-secondary p-2 text-left text-xs hover:ring-1 hover:ring-primary"
            onClick={() => fill(t("aiHome.suggest", { name }))}
          >
            <svg
              aria-hidden
              viewBox={`0 0 ${item.width} ${item.height}`}
              className="aspect-video w-full rounded-md bg-background p-3"
              dangerouslySetInnerHTML={{ __html: item.thumbnail }}
            />
            <span className="max-w-full truncate px-1 pb-1">{name}</span>
          </button>
        ))}
      </div>
      {!cards.length && (
        <div className="py-6 text-center text-tertiary">
          {t(catalog ? "aiHome.empty" : "rail.loading")}
        </div>
      )}
    </div>
  );
}
