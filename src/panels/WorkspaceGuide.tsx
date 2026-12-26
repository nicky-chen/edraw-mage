import { useState, type ComponentType } from "react";
import { useTranslation } from "react-i18next";
import { PageGuide, matchesPageGuide } from "./PageGuide";
import { Icon } from "@/components/icons/Icon";
import { useEditorActions } from "@/lib/editorActions";
import { workspaceLibrary } from "@/lib/templateWorkspace";
import { symbolName } from "@/lib/symbolNames";
import type { TemplateWorkspace } from "@/lib/types/bindings/TemplateWorkspace";
import { sampleChart, templateChart, type ChartKind, type ChartSpec } from "@/lib/chartSpec";

const sections = [
  "flowchart",
  "mindmap",
  "org",
  "network",
  "architecture",
  "common",
  "chart",
  "gantt",
  "pages",
  "shortcuts",
];
const charts = ["line", "bar", "pie", "compare", "radar", "bubble"];
const movies = ["chart", "mindmap", "flowchart"];
function relatedTopics(section: string, sub: string) {
  switch (section) {
    case "flowchart":
      if (sub === "bpmn") return ["swimlane", "connect"];
      if (["audit", "workflow", "data"].includes(sub)) return ["data", "connect"];
      return ["connect", "layout"];
    case "network":
      return ["ports", sub === "datacenter" ? "data" : "connect"];
    case "architecture":
      return ["layers", ["layered", "deployment"].includes(sub) ? "layout" : "connect"];
    case "common":
      if (sub === "concept" || sub === "fishbone") return ["connect", "layout"];
      if (sub === "kanban" || sub === "list") return ["data", "layers"];
      return ["timeline", "data"];
    case "mindmap":
      return ["layout", "connect"];
    case "org":
      return ["data", "layout"];
    default:
      return [];
  }
}
export function WorkspaceGuide({
  ws,
  insertChart,
  Shortcuts,
}: {
  ws: TemplateWorkspace;
  insertChart: (spec: ChartSpec) => void;
  Shortcuts: ComponentType<{ needle: string }>;
}) {
  const { t } = useTranslation();
  const a = useEditorActions();
  const [video, setVideo] = useState(false);
  const initial = ws.subcategory === "gantt" ? "gantt" : ws.category;
  const [section, setSection] = useState(initial);
  const [open, setOpen] = useState("");
  const [query, search] = useState("");
  const sub = section === initial ? ws.subcategory : "";
  const title = (id: string) => {
    switch (id) {
      case "chart":
        return t("guide.chart");
      case "pages":
        return t("ribbon.groups.pageSetup");
      case "shortcuts":
        return t("panel.shortcuts");
      case "layout":
        return t("autoLayout.title");
      case "connect":
        return t("ribbon.connector");
      case "ports":
        return t("diagram.ports");
      case "layers":
        return t("ribbon.layers");
      case "library":
        return t("library.more");
      case "data":
        return t("ribbon.dataShapes");
      case "radar":
        return t("chartEdit.radar");
      case "bubble":
        return t("chartEdit.bubble");
      default:
        return sections.includes(id) && id !== "gantt"
          ? t(`start.category.${id}`)
          : t(`start.sub.${id}`);
    }
  };
  const heading =
    section === initial && section !== "chart" ? t(`start.sub.${ws.subcategory}`) : title(section);
  // 子类名与图表或面板入口可能同名。子类提示单独取词条，动作仍按所在章节分派。
  const tips = (id: string) => {
    if (
      section === initial &&
      id === entries[0] &&
      !["chart", "gantt"].includes(section) &&
      !["classic", "company", "timeline", "swimlane"].includes(sub)
    )
      return t(`guide.sub.${sub}`);
    return t(`guide.tips.${id}`);
  };
  const entries =
    section === "chart"
      ? ["chart", ...new Set([sub || "line", "radar", "bubble"])]
      : section === "gantt"
        ? ["gantt", "data", "library"]
        : [
            ...new Set([
              ["swimlane", "timeline"].includes(sub) ? sub : section,
              ...relatedTopics(section, sub),
              "library",
            ]),
          ];
  const needle = query.trim().toLowerCase();
  const match = (s: string) => s.toLowerCase().includes(needle);
  const navigate = (next: string) => {
    setSection(next);
    setOpen("");
    search("");
  };
  const tab = (next: boolean) => {
    setVideo(next);
    navigate(next ? "" : initial);
  };
  const list = video ? movies : section === "" ? sections :
    section === "pages" || section === "shortcuts" ? [] : entries;
  const rows = list.filter(
    (id) =>
      (id === "pages" && matchesPageGuide(t, needle)) ||
      match(title(id)) ||
      (!video && section !== "" && (match(tips(id)) || (id === entries[0] && match(heading)))),
  );
  const action = (id: string) => {
    const button = (label: string, click: () => void) => (
      <button
        type="button"
        onClick={click}
        className="mr-3 mt-2 text-xs text-primary hover:underline"
      >
        {label}
      </button>
    );
    if (charts.includes(id))
      return button(t("guide.insert", { name: title(id) }), () =>
        insertChart(templateChart("chart_" + id, t) ?? sampleChart(id as ChartKind)),
      );
    if (id === "chart") return button(t("insertMenu.echarts"), () => a.openMaterials("echarts"));
    if (id === "ports") return button(title(id), () => a.setTool("ports"));
    if (id === "layers") return button(title(id), a.openLayers);
    if (id === "layout") return a.scene?.items.length ? button(title(id), a.openLayout) : null;
    if (id === "data") return button(title(id), () => a.openPanel("properties"));
    if (id === "connect") return button(title(id), () => a.setTool("connector"));
    if (id === "library") return button(title(id), a.openLibraryDialog);
    if (id === "timeline") return button(title(id), a.openTimeline);
    if (section !== initial) return null;
    const group = workspaceLibrary(a.symbols, ws, t)[0];
    return group?.symbols
      .slice(0, 3)
      .map((symbol) => (
        <span key={symbol.id}>
          {button(t("guide.insert", { name: symbolName(t, symbol) }), () =>
            a.insertSymbol(symbol.id),
          )}
        </span>
      ));
  };
  return (
    <div className="flex min-h-0 w-full flex-col text-xs">
      <div className="relative flex shrink-0 border-b border-panel-line">
      <div role="tablist" className="grid h-8 flex-1 grid-cols-2">
        {[false, true].map((next) => (
          <button
            type="button"
            role="tab"
            key={String(next)}
            aria-selected={video === next}
            className="aria-selected:font-bold aria-selected:text-primary hover:bg-menu-hover"
            onClick={() => tab(next)}
            onKeyDown={(e) => {
              if (["ArrowLeft", "ArrowRight"].includes(e.key)) {
                e.preventDefault();
                e.stopPropagation();
                tab(!next);
                e.currentTarget.parentElement?.querySelectorAll("button")[next ? 0 : 1]?.focus();
              }
            }}
          >
            {t(next ? "guide.video" : "panel.guide")}
          </button>
        ))}
      </div>
      <button type="button" className="absolute right-0 flex size-8 items-center justify-center rounded-sm hover:bg-menu-hover" onClick={()=>a.openPanel(null)}
        aria-label={t("interaction.hideGuide")} title={t("interaction.hideGuide")}><Icon name="chevronsRight" size={16}/></button>
      </div>
      <div className="px-4 pt-4">
        <label className="flex h-guide-search items-center gap-1.5 rounded-md border border-panel-line px-2 text-tertiary hover:border-tertiary focus-within:border-primary">
          <Icon name="search" size={15} strokeWidth={2.5} className="text-current" />
          <input
            type="search"
            value={query}
            onChange={(e) => search(e.target.value)}
            aria-label={t("panel.search")}
            placeholder={t("panel.search")}
            className="min-w-0 flex-1 bg-transparent text-foreground outline-none placeholder:text-tertiary"
          />
        </label>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto pb-4" key={section + String(video)}>
        <div className="px-4">
          <div className="mt-4 flex h-6 items-center gap-1 font-medium">
            <button
              type="button"
              aria-label={t("panel.home")}
              className="flex h-6 w-6 items-center justify-center rounded-sm hover:bg-secondary"
              onClick={() => navigate("")}
            >
              <Icon name="home" size={17} strokeWidth={2.5} className="text-ribbon-ink" />
            </button>
            {section && (
              <>
                <Icon name="chevronRight" size={10} className="text-tertiary" />
                <span>{heading}</span>
              </>
            )}
          </div>
          <h3 className="mt-4 text-sm font-bold">
            {video ? t("guide.video") : section ? heading : t("panel.guide")}
          </h3>
          {section === "pages" && <PageGuide needle={needle} />}
          {section !== "shortcuts" && section !== "pages" && (
            <ul className="mt-3">
              {rows.map((id) => {
                const expanded = open === id && (video || !!section);
                const label =
                  !video && section === initial && section !== "chart" && id === entries[0]
                    ? heading
                    : title(id);
                return (
                  <li key={id}>
                    <button
                      type="button"
                      className="flex min-h-8 w-full items-center gap-1.5 rounded-sm pl-0.5 text-left font-medium hover:bg-secondary hover:text-primary"
                      aria-expanded={section || video ? expanded : undefined}
                      onClick={() => {
                        if (!section && !video) navigate(id);
                        else setOpen(expanded ? "" : id);
                      }}
                    >
                      <span className="h-1 w-1 shrink-0 rounded-full bg-foreground" />
                      {label}
                    </button>
                    {expanded &&
                      (video ? (
                        <video
                          className="w-full"
                          controls
                          playsInline
                          autoPlay
                          muted
                          aria-label={label}
                          src={`/tutorials/${id}.mp4`}
                        />
                      ) : (
                        <div className="ml-3 py-1 leading-5">
                          <p>{tips(id)}</p>
                          {action(id)}
                        </div>
                      ))}
                  </li>
                );
              })}
              {rows.length === 0 && (
                <li className="text-muted-foreground">{t("panel.noResults", { query })}</li>
              )}
            </ul>
          )}
        </div>
        {section === "shortcuts" && <Shortcuts needle={needle} />}
      </div>
    </div>
  );
}
