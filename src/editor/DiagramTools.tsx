import { arrangeCaps, selectionCaps } from "@/lib/selectionCaps";
import { FormatToolbar } from "./FormatToolbar";
import type { ToolbarProps } from "./ToolbarFrame";
import { Button } from "@/components/ui/button";
import { SymbolThumb } from "@/components/SymbolThumb";
import { PhotoCrop } from "./PhotoCrop";
import type { ImageContent } from "@/lib/imageAssets";
import type { StructureProbe } from "@/lib/types/bindings/StructureProbe";
import { StructureTools, useStructurePreview } from "./StructureTools";
import { funnelDraft, type ChartSpec } from "@/lib/chartSpec";
import { connectedShapes, hasLanes } from "@/lib/templateWorkspace";
import { useState, useRef } from "react";
import { ArrowDown, ArrowRight, Braces, ChevronDown, Fish, GitCommitHorizontal, Grid2X2, ListTree, RotateCcw } from "lucide-react";
import { ContextMenu, type ContextMenuEntry } from "@/components/ui/ContextMenu";
import { chooseImage, readImagePick } from "@/lib/imageAssets";
import { loadImageAsset } from "@/lib/imageSources";
import { assetUpload } from "@/lib/ipc";
import { CardMapping } from "./CardMapping";
import type { ArrangeAction } from "@/lib/types/bindings/ArrangeAction";
import type { SceneDto } from "@/lib/types/bindings/SceneDto";
import { TaskTools } from "./TaskTools";
import { useTranslation } from "react-i18next";
import { NumberField } from "@/components/ui/NumberField";
import { dashArray, LINE_DASHES } from "@/lib/styleOptions";
import { strokePatch, styleChange, useEditorActions } from "@/lib/editorActions";
import type { TopicMark } from "@/lib/types/bindings/TopicMark";
import type { BranchAction } from "@/lib/types/bindings/BranchAction";
import type { RenderItem } from "@/lib/types/bindings/RenderItem";
import type { ShapeKind } from "@/lib/types/bindings/ShapeKind";

export function DiagramTools({
  toolbar,
  dockBelow,
  item,
  arrange,
  branch,
  chart,
  select,
  add,
  edit,
}: {
  toolbar?: ToolbarProps;
  dockBelow?: boolean;
  item: RenderItem;
  arrange: (action: ArrangeAction) => Promise<SceneDto | null>;
  chart?: (spec: ChartSpec) => void;
  select?: (ids: string[]) => void;
  branch: (action: BranchAction) => void;
  add: (shape: ShapeKind) => void;
  edit: () => void;
}) {
  const { t } = useTranslation();
  const a = useEditorActions();
  const { hint: previewEvents, preview, run } = useStructurePreview();
  const [sizes, setSizes] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const [mapping, setMapping] = useState(false);
  const [format, setFormat] = useState(false);
  const ws = a.scene?.doc.workspace;
  if (!ws || item.locked) return null;
  if (format && toolbar)
    return <FormatToolbar {...toolbar} item={item} backToDiagram={() => setFormat(false)} />;
  const formatButton = toolbar && (
    <Button variant="ghost" size="sm" className="px-2 font-normal" onClick={() => setFormat(true)}>
      {t("interaction.quickFormat")}
    </Button>
  );
  if (mapping && a.scene && ws.category === "org")
    return <CardMapping scene={a.scene} apply={arrange} close={() => setMapping(false)} />;
  const toolbarStyle =
    "absolute inset-x-0 z-10 mx-auto flex w-fit max-w-full flex-wrap rounded-md border bg-background p-1 text-xs " +
    (dockBelow || (hasLanes(ws) && a.view.pinLaneTitles) ? "bottom-10" : "top-7");
  if (item.kind === "connector" && item.lane_divider) {
    return (
      <div role="toolbar" aria-label={t("diagram.divider")} className={toolbarStyle}>
        <DiagramMenu
          label={t("diagram.dividerStyle")}
          items={LINE_DASHES.map(({ id, value }) => ({
            kind: "checkbox",
            id,
            label: (
              <span className="flex items-center gap-3">
                <svg width="70" height="14" aria-hidden>
                  <path
                    d="M1 7 H69"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth={1.5}
                    strokeDasharray={dashArray(value, 1.5) ?? undefined}
                  />
                </svg>
                {t(`panel.option.dash${id}`)}
              </span>
            ),
            disabled: item.protection?.style,
            checked: item.dash === value,
            onPick: () => a.setStyle(styleChange({ stroke: strokePatch({ dash: value }) })),
          }))}
        />
        <button
          type="button"
          className="rounded-sm px-2 py-1 enabled:hover:bg-menu-hover disabled:text-disabled"
          disabled={item.protection?.delete}
          onClick={a.remove}
        >
          {t("diagram.dividerRemove")}
        </button>
      </div>
    );
  }
  if (
    item.kind === "connector" &&
    (["architecture", "network", "flowchart"].includes(ws.category) || ws.subcategory === "concept")
  ) {
    const style = "rounded-sm px-2 py-1 enabled:hover:bg-menu-hover disabled:text-disabled";
    return (
      <div role="toolbar" aria-label={t("ribbon.connector")} className={toolbarStyle}>
        <StructureTools item={item} />
        {formatButton}
        <button type="button" className={style} disabled={item.protection?.text} onClick={edit}>
          {t("interaction.edgeLabel")}
        </button>
        <button type="button" className={style} onClick={() => a.openStyleTab("line")}>
          {t("ribbon.line")}
        </button>
        {ws.subcategory === "bpmn" &&
          ([false, true] as const).map((message) => (
            <button
              type="button"
              key={String(message)}
              className={style}
              disabled={item.protection?.style}
              onClick={() =>
                a.setStyle(
                  styleChange({
                    stroke: strokePatch({ dash: message ? "dash" : "solid" }),
                    begin_arrow: message ? "circle" : "none",
                    end_arrow: message ? "open" : "triangle",
                  }),
                )
              }
            >
              {t(message ? "interaction.message" : "interaction.sequence")}
            </button>
          ))}
      </div>
    );
  }
  if (item.kind !== "shape")
    return toolbar && item.kind === "connector" ? <FormatToolbar {...toolbar} item={item} /> : null;
  if (item.task)
    return (
      <TaskTools
        key={item.id}
        item={item}
        task={item.task}
        editTask={(action) => arrange({ kind: "task", id: item.id, action })}
      />
    );
  const part = item.diagram_part;
  if (part?.role === "spine" || part?.role === "fish_head") {
    return (
      <div role="toolbar" aria-label={t("start.sub.fishbone")} className={toolbarStyle}>
        {[true, false].map((above) => {
          const action = {
            kind: "add_category",
            above,
            title: t("structure.newCategory"),
            cause: t("interaction.newCause"),
          } as const;
          return (
            <button
              type="button"
              key={String(above)}
              className="rounded-sm px-2 py-1 hover:bg-menu-hover"
              {...previewEvents(action)}
              onClick={() => run(action)}
            >
              {t(above ? "structure.categoryAbove" : "structure.categoryBelow")}
            </button>
          );
        })}
        {part.role === "fish_head" && !item.protection?.text && (
          <button type="button" className="rounded-sm px-2 py-1 hover:bg-menu-hover" onClick={edit}>
            {t("diagram.edit")}
          </button>
        )}
      </div>
    );
  }
  if (part?.role === "cause_group" || part?.role === "stem") {
    const canAdd = !!a.scene?.selection?.cause_preview;
    return (
      <div role="toolbar" aria-label={t("start.sub.fishbone")} className={toolbarStyle}>
        <button
          type="button"
          className="rounded-sm px-2 py-1 enabled:hover:bg-menu-hover disabled:text-disabled"
          disabled={!canAdd}
          onClick={() => void arrange({ kind: "add_cause", title: t("interaction.newCause") })}
        >
          {t("interaction.cause")}
        </button>
        {part.role === "cause_group" && !item.protection?.text && (
          <button type="button" className="rounded-sm px-2 py-1 hover:bg-menu-hover" onClick={edit}>
            {t("diagram.edit")}
          </button>
        )}
        {!canAdd && <span className="px-2 py-1">{t("interaction.noRoom")}</span>}
      </div>
    );
  }
  if (part?.role === "check") {
    return (
      <div role="toolbar" aria-label={t("interaction.progress")} className={toolbarStyle}>
        {(["done", "doing", "todo"] as const).map((key, state) => (
          <button
            key={key}
            type="button"
            className="rounded-sm px-2 py-1 hover:bg-menu-hover aria-pressed:bg-accent aria-pressed:font-medium"
            aria-pressed={item.raw_text === ["✓", "…", "○"][state]}
            disabled={item.protection?.text}
            onClick={() => void arrange({ kind: "check_item", state })}
          >
            {t(`interaction.${key}`)}
          </button>
        ))}
      </div>
    );
  }
  if (part?.role === "funnel_stage" && chart) {
    const draft = funnelDraft(
      a.scene?.items
        .filter(
          (e) => e.diagram_part?.role === "funnel_stage" && e.diagram_part.series === part.series,
        )
        .map((e) => e.raw_text ?? "") ?? [],
    );
    return (
      <div role="toolbar" aria-label={t("start.sub.funnel")} className={toolbarStyle}>
        <button
          type="button"
          className="rounded-sm px-2 py-1 hover:bg-menu-hover"
          disabled={item.protection?.text}
          onClick={edit}
        >
          {t("diagram.edit")}
        </button>
        {draft ? (
          <button
            type="button"
            className="rounded-sm px-2 py-1 hover:bg-menu-hover"
            onClick={() => chart(draft)}
          >
            {t("interaction.funnel")}
          </button>
        ) : (
          <span className="px-2 py-1">{t("interaction.invalidStage")}</span>
        )}
      </div>
    );
  }
  const tier = a.scene?.selection?.tier;
  if (tier) {
    const [index, n] = tier;
    const style = "rounded-sm px-2 py-1 enabled:hover:bg-menu-hover disabled:text-disabled";
    return (
      <div role="toolbar" aria-label={t("start.sub.pyramid")} className={toolbarStyle}>
        <span className="px-2 py-1 tabular-nums">
          {t("interaction.tier", { index: index + 1, n })}
        </span>
        {(["above", "below"] as const).map((side) => (
          <button
            key={side}
            type="button"
            className={style}
            disabled={n >= 12}
            onClick={() =>
              void arrange({
                kind: "pyramid",
                action: {
                  kind: "insert",
                  above: side === "above",
                  title: t("interaction.newTier"),
                },
              })
            }
          >
            {t(`interaction.${side}`)}
          </button>
        ))}
        {(["up", "down"] as const).map((direction) => (
          <button
            key={direction}
            type="button"
            className={style}
            disabled={direction === "up" ? index === 0 : index === n - 1}
            onClick={() =>
              void arrange({ kind: "pyramid", action: { kind: "move", up: direction === "up" } })
            }
          >
            {t(`interaction.${direction}`)}
          </button>
        ))}
        <button type="button" className={style} disabled={item.protection?.text} onClick={edit}>
          {t("diagram.edit")}
        </button>
        <button type="button" className={style} onClick={() => a.openStyleTab("fill")}>
          {t("ribbon.fill")}
        </button>
      </div>
    );
  }
  const canReplace = arrangeCaps(selectionCaps(a.scene)).replaceShape;
  const lane = hasLanes(ws) && item.shape === "container" && item.rotation === 0;
  const tools: { label: string; click: () => void; hint?: string; probe?: StructureProbe }[] = [];
  const secondary: typeof tools = [];
  const button = (key: string, click: () => void) => {
    const extra =
      lane &&
      [
        "diagram.absorbLane",
        "diagram.divider",
        "diagram.copyLane",
        "diagram.vertical",
        "diagram.unlockTitle",
        "diagram.lockTitle",
      ].includes(key);
    (extra ? secondary : tools).push({ label: t(key), click });
  };
  const change = (shape: ShapeKind) =>
    button("shape." + shape, () => a.arrange({ kind: "replace_shape", shape, stencil: null }));
  const connected = (shape: ShapeKind) => {
    if (!item.protection?.connect) {
      const label = t(`shape.${shape}`);
      tools.push({
        label,
        click: () => add(shape),
        probe: { kind: "candidate", request: { source: item.id, shape, port: 1, zoom: a.zoom } },
        hint: t("interaction.adjacent", { name: label }),
      });
    }
  };
  const layout = () => button("autoLayout.title", a.openLayout);
  const properties = () => button("ribbon.dataShapes", () => a.openPanel("properties"));
  const members = a.scene?.selection?.members;
  if (members && select)
    tools.push({
      label: t("interaction.inside", { n: members.length }),
      click: () => select([item.id, ...members]),
    });
  switch (ws.category) {
    case "mindmap":
    case "org":
      if (!item.protection?.connect) {
        for (const action of ["child", "sibling", "before", "parent", "assistant"] as const) {
          if (action === "assistant" && ws.category !== "org") continue;
          if (
            (action === "sibling" || action === "before") &&
            !a.scene?.selection?.structure?.parent
          )
            continue;
          if (action === "before" && ws.category === "org") continue;
          tools.push({
            label:
              ws.category === "org" ? t(`diagram.org.${action}`) : t(`diagram.mindmap.${action}`),
            click: () => branch(action),
            probe: {
              kind: "candidate",
              request: {
                source: item.id,
                shape: "rounded_rectangle",
                port: 1,
                zoom: a.zoom,
                branch: action,
              },
            },
          });
        }
      }
      layout();
      if (ws.category === "org") {
        properties();
        button("cards.map", () => setMapping(true));
      }
      break;
    case "flowchart":
      if (lane) {
        if (!item.protection?.text) button("diagram.laneTitle", edit);
        button("diagram.vertical", a.toggleVerticalText);
        button(item.protection?.text ? "diagram.unlockTitle" : "diagram.lockTitle", () =>
          a.arrange({ kind: "set_protection", aspect: "text", on: !item.protection?.text }),
        );
        button(a.view.pinLaneTitles ? "diagram.unpinTitles" : "diagram.pinTitles", () =>
          a.setView({ pinLaneTitles: !a.view.pinLaneTitles }),
        );
        button(item.vertical_lane ? "diagram.horizontalLanes" : "diagram.verticalLanes", () =>
          a.arrange({ kind: "lane", action: { kind: "transpose" } }),
        );
        if (!item.protection?.delete)
          button("diagram.absorbLane", () =>
            a.arrange({ kind: "lane", action: { kind: "absorb" } }),
          );
        if (!item.protection?.connect && !item.group_id)
          button("diagram.divider", () => a.setTool("laneDivider"));
        button(item.vertical_lane ? "diagram.addRight" : "diagram.addLane", () =>
          a.arrange({ kind: "lane", action: { kind: "add" } }),
        );
        button("diagram.copyLane", () =>
          a.arrange({ kind: "lane", action: { kind: "duplicate" } }),
        );
      } else {
        connectedShapes(ws,item.shape).forEach(connected);
        button("ribbon.connector", () => a.setTool("connector"));
      }
      break;
    case "network":
      connectedShapes(ws).forEach(connected);
      button("diagram.ports", () => a.setTool("ports"));
      break;
    case "architecture":
      connectedShapes(ws).forEach(connected);
      layout();
      button("ribbon.layers", a.openLayers);
      break;
    case "common":
      if (ws.subcategory === "timeline") button("ribbon.timeline", a.openTimeline);
      if (ws.subcategory === "concept") layout();
      if (ws.subcategory === "kanban") properties();
      if (connectedShapes(ws).length) connectedShapes(ws).forEach(connected);
      else if (item.shape) connected(item.shape);
      button("diagram.duplicate", () => a.clipboard("duplicate"));
      button("diagram.edit", edit);
      break;
    case "chart":
      if (ws.subcategory === "gantt" && !a.scene?.items.some((e) => e.task)) {
        if (canReplace) change(item.shape === "diamond" ? "rectangle" : "diamond");
        properties();
        button("diagram.duplicate", () => a.clipboard("duplicate"));
      }
      break;
  }
  return tools.length ? (
    <div role="toolbar" aria-label={t(`start.sub.${ws.subcategory}`)} className={toolbarStyle}
      data-lane={lane || undefined}
      data-topics={ws.category === "mindmap" || ws.category === "org" ? (expanded ? "all" : "main") : undefined}>
      {!lane && <div className="contents topic-secondary"><StructureTools item={item} /></div>}
      {lane && (
        <button
          type="button"
          className="flex items-center gap-1 rounded-sm px-2 py-1 hover:bg-menu-hover aria-expanded:bg-accent"
          aria-expanded={sizes}
          onClick={() => setSizes(!sizes)}
        >
          {t("interaction.more")}
          <ChevronDown size={12} className={sizes ? "rotate-180" : undefined} />
        </button>
      )}
      {lane && sizes && (
        <div className="order-last flex w-full flex-wrap justify-center gap-x-4 gap-y-1 border-t border-border p-1">
          {secondary.map(({ label, click }) => (
            <button
              key={label}
              type="button"
              className="rounded-sm px-2 py-1 hover:bg-menu-hover"
              onClick={click}
            >
              {label}
            </button>
          ))}
          <span className="self-center font-medium">{t("interaction.dimensions")}</span>
          {(["height", "width"] as const).map((kind) => (
            <NumberField
              key={item.id + kind}
              className="shrink-0"
              label={t(
                item.vertical_lane
                  ? kind === "height"
                    ? "diagram.columnHeight"
                    : "diagram.columnWidth"
                  : kind === "height"
                    ? "diagram.laneHeight"
                    : "diagram.laneWidth",
              )}
              value={item[kind]}
              min={(kind === "height") !== !!item.vertical_lane ? 24 : 40}
              max={10000}
              suffix="pt"
              disabled={item.protection?.[kind] || item.protection?.aspect}
              onCommit={(value) => a.arrange({ kind: "lane", action: { kind, value } })}
            />
          ))}
        </div>
      )}
      {(item.shape === "decision" ||
        item.shape === "bpmn_exclusive" ||
        item.shape === "bpmn_parallel") &&
        canReplace && (
          <DiagramMenu
            label={t("interaction.changes")}
            items={(["decision", "bpmn_exclusive", "bpmn_parallel"] as const).map((shape) => ({
              kind: "checkbox",
              id: shape,
              checked: item.shape === shape,
              label: <span className="flex items-center gap-2">
                {a.symbols.find(g=>g.category==="flowchart")?.symbols.filter(s=>s.id===shape).map(s=><SymbolThumb key={s.id} symbol={s} width={28} height={28}/>)}
                <span className="flex flex-col">{t(`shape.${shape}`)}
                  <span className="text-xs text-muted-foreground">{t(shape==="decision"?"structure.gatewayIf":shape==="bpmn_exclusive"?"structure.gatewayX":"structure.gatewayAll")}</span>
                </span></span>,
              onPick: () => a.arrange({ kind: "replace_shape", shape, stencil: null }),
            }))}
          />
        )}
      {(ws.category === "org" || ws.category === "mindmap") && (
        <DiagramMenu
          branchPreview
          label={t("cards.reflow")}
          items={() => {
            const disabled = !a.scene?.selection?.fold_handles?.some((h) => !h.upstream && !h.folded);
            if (ws.category === "org") {
              return [false, true].map((right) => ({
                kind: "item" as const,
                id: right ? "right" : "down",
                label: t(right ? "cards.right" : "cards.down"),
                disabled,
                onPreview: (active) => preview(active ? { kind: "reflow", right } : undefined),
                onPick: () => a.arrange({ kind: "reflow_branch", right }),
              }));
            }
            const current = a.scene?.selection?.structure?.branch_pattern;
            const patterns = [
              ["down", ArrowDown, t("cards.down")],
              ["right", ArrowRight, t("cards.right")],
              ["brace", Braces, t("branchPattern.brace")],
              ["fishbone", Fish, t("branchPattern.fishbone")],
              ["timeline", GitCommitHorizontal, t("branchPattern.timeline")],
              ["matrix", Grid2X2, t("branchPattern.matrix")],
              ["tree_table", ListTree, t("branchPattern.tree_table")],
              ["reset", RotateCcw, t("branchPattern.reset")],
            ] as const;
            const items: ContextMenuEntry[] = [];
            for (const [pattern, Icon, label] of patterns) {
              if (pattern === "reset") items.push({ kind: "separator" });
              const action = { kind: "branch_layout", id: item.id, pattern } as const;
              items.push({
                id: pattern,
                kind: "item",
                disabled: disabled || (pattern === "reset" && !current),
                label: (
                  <span className="flex items-center gap-2">
                    <Icon aria-hidden size={15} />
                    {label}
                    {pattern === current && <span className="ml-auto text-primary" aria-hidden>✓</span>}
                  </span>
                ),
                onPreview: (active) => preview(active ? action : undefined),
                onPick: () => run(action),
              });
            }
            return items;
          }}
        />
      )}
      {(ws.category === "mindmap" || ws.category === "org") && (
        <button type="button" className="topic-disclosure hidden items-center gap-1 rounded-sm px-2 py-1 hover:bg-menu-hover aria-expanded:bg-accent"
          aria-expanded={expanded} onClick={()=>setExpanded(!expanded)}>
          {t("interaction.more")}<ChevronDown size={12} className={expanded?"rotate-180":undefined}/>
        </button>
      )}
      <div className="contents topic-secondary">
      {ws.category === "org" && (
        <select
          aria-label={t("diagram.cardStyle")}
          disabled={!canReplace}
          className="max-w-28 rounded-sm border bg-background px-1"
          value={item.shape ?? ""}
          onChange={(e) =>
            a.arrange({ kind: "replace_shape", shape: e.target.value as ShapeKind, stencil: null })
          }
        >
          {[
            ...new Set([
              item.shape ?? "rectangle",
              "org_position",
              "org_card",
              "org_portrait",
              "org_team",
              "rectangle",
            ]),
          ].map((id) => (
            <option key={id} value={id}>
              {t(`shape.${id}`)}
            </option>
          ))}
        </select>
      )}
      {ws.category === "org" && (item.shape === "org_card" || item.shape === "org_portrait") && (
        <PhotoMenu key={"photo" + item.id} item={item} arrange={arrange} />
      )}
      {(ws.category === "org" || ws.category === "mindmap") && (
        <TreeSelect key={item.id} topics={ws.category === "mindmap"} />
      )}
      {ws.category === "mindmap" && !item.protection?.text && (
        <TopicNumbers key={"numbers" + item.id} item={item} />
      )}
      {ws.category === "mindmap" && <TopicTools key={"mark" + item.id} item={item} />}
      {!lane && formatButton}
      </div>
      {tools.map(({ label, click, hint, probe }) => (
        <button
          key={label}
          title={hint}
          data-main-branch={probe?.kind==="candidate" && (probe.request.branch==="child" || probe.request.branch==="sibling") || undefined}
          {...previewEvents(probe)}
          type="button"
          className="rounded-sm px-2 py-1 hover:bg-menu-hover"
          onClick={click}
        >
          {label}
        </button>
      ))}
    </div>
  ) : toolbar ? <FormatToolbar {...toolbar} item={item} /> : null;
}

const marks: Record<TopicMark, string> = {
  high: "❶",
  medium: "❷",
  low: "❸",
  todo: "□",
  ongoing: "◐",
  done: "✓",
  star: "★",
  question: "?",
};

function TopicTools({ item }: { item: RenderItem }) {
  const { t } = useTranslation();
  const a = useEditorActions();
  const options = (): ContextMenuEntry[] => [
    ...(Object.keys(marks) as TopicMark[]).map((mark) => ({
      kind: "checkbox" as const,
      id: mark,
      label: marks[mark] + "  " + t(`diagram.marks.${mark}`),
      checked: item.topic_mark === mark,
      onPick: () => a.arrange({ kind: "topic_mark", mark }),
    })),
    { kind: "separator" },
    {
      kind: "item",
      id: "clear",
      label: t("diagram.marks.clear"),
      disabled: !item.topic_mark,
      onPick: () => a.arrange({ kind: "topic_mark", mark: null }),
    },
  ];
  const targets = (): ContextMenuEntry[] => {
    const entries: ContextMenuEntry[] = [];
    for (const e of a.scene?.items ?? []) {
      if (
        e.kind !== "shape" ||
        e.id === item.id ||
        e.locked ||
        e.protection?.connect ||
        e.protection?.select
      )
        continue;
      const title = e.raw_text?.trim().replace(/\s+/g, " ").slice(0, 72);
      entries.push({
        kind: "item",
        id: e.id,
        label:
          (title || t("diagram.marks.untitled")) + "  #" + (e.shape_number ?? entries.length + 1),
        onPick: () => a.arrange({ kind: "topic_relation", target: e.id }),
      });
    }
    return entries.length
      ? entries
      : [
          {
            kind: "item",
            label: t("diagram.marks.empty"),
            id: "empty",
            disabled: true,
            onPick: () => {},
          },
        ];
  };
  return (
    <>
      {!item.protection?.text && <DiagramMenu label={t("diagram.marks.title")} items={options} />}
      {!item.protection?.connect && <DiagramMenu label={t("diagram.marks.link")} items={targets} />}
    </>
  );
}

function TreeSelect({ topics }: { topics: boolean }) {
  const { t } = useTranslation();
  const a = useEditorActions();
  return (
    <DiagramMenu
      label={t("diagram.select")}
      items={(["branch", "peers", "level", "chart"] as const).map((scope) => ({
        kind: "item",
        id: scope,
        label: t(`diagram.scope.${topics && scope === "peers" ? "topics" : scope}`),
        onPick: () => a.selectByKind(["shape"], undefined, scope),
      }))}
    />
  );
}

function TopicNumbers({ item }: { item: RenderItem }) {
  const a = useEditorActions();
  const { t } = useTranslation();
  const items: ContextMenuEntry[] = [];
  for (const [format, label] of [
    ["decimal", "1, 2, 3"],
    ["upper_alpha", "A, B, C"],
    ["lower_alpha", "a, b, c"],
    ["upper_roman", "I, II, III"],
    ["lower_roman", "i, ii, iii"],
  ] as const) {
    items.push({
      kind: "submenu",
      id: format,
      label,
      items: [0, 1, 2, 3, 4].map((levels) => ({
        kind: "checkbox",
        id: format + levels,
        label: t(`diagram.numbers.${levels}`),
        checked: item.numbering?.format === format && item.numbering.levels === levels,
        onPick: () => a.arrange({ kind: "topic_numbers", rule: { format, levels } }),
      })),
    });
  }
  items.push(
    { kind: "separator" },
    {
      kind: "item",
      id: "remove",
      label: t("diagram.numbers.remove"),
      disabled: !item.numbering,
      onPick: () => a.arrange({ kind: "topic_numbers", rule: null }),
    },
  );
  return <DiagramMenu label={t("diagram.numbers.title")} items={items} />;
}

export function PhotoMenu({
  item,
  arrange,
}: {
  item: RenderItem;
  arrange: (action: ArrangeAction) => Promise<SceneDto | null>;
}) {
  const { t } = useTranslation();
  const [pending, wait] = useState(false);
  const [error, fail] = useState(false);
  const [crop, setCrop] = useState<ImageContent>();
  const change = async (remove: boolean, mode?: "crop" | ImageContent) => {
    if (pending) return;
    wait(true);
    fail(false);
    try {
      let photo = null;
      if (!remove) {
        let file: ImageContent;
        if (mode && mode !== "crop") file = mode;
        else if (mode === "crop" && item.photo_rect && item.href) {
          const current = await loadImageAsset(item.href);
          if (current) setCrop({ name: "photo", data_url: current.data_url });
          else fail(true);
          return;
        } else {
          const pick = await chooseImage();
          if (!pick) return;
          file = await readImagePick(pick);
          if (mode === "crop") {
            setCrop(file);
            return;
          }
        }
        const { id, width, height } = await assetUpload(file);
        photo = { asset_id: id, width, height };
      }
      const result = await arrange({ kind: "set_card_photo", id: item.id, photo });
      if (!result) fail(true);
    } catch {
      fail(true);
    } finally {
      wait(false);
    }
  };
  const disabled = pending || item.protection?.style;
  return (
    <>
      {crop && (
        <PhotoCrop
          item={item}
          source={crop}
          close={() => setCrop(undefined)}
          apply={(file) => {
            setCrop(undefined);
            void change(false, file);
          }}
        />
      )}
      <DiagramMenu
        label={t("cards.photo")}
        items={[
          {
            kind: "item",
            id: "choose",
            label: t(item.photo_rect ? "cards.changePhoto" : "cards.addPhoto"),
            disabled,
            onPick: () => void change(false),
          },
          {
            kind: "item",
            id: "crop",
            disabled,
            label: t("structure.crop"),
            onPick: () => void change(false, "crop"),
          },
          {
            kind: "item",
            id: "remove",
            label: t("cards.removePhoto"),
            disabled: disabled || !item.photo_rect,
            onPick: () => void change(true),
          },
        ]}
      />
      {error && (
        <span className="self-center px-1 text-destructive" role="alert">
          {t("cards.photoError")}
        </span>
      )}
    </>
  );
}

export function TimelineIconMenu({item}: {item: RenderItem}) {
  const { t } = useTranslation();
  const { symbols, arrange } = useEditorActions();
  const { preview } = useStructurePreview();
  const catalog = symbols.flatMap((group) => group.symbols);
  const choices = ["star5", "diamond", "rectangle", "star6", "circle", "flag", "hexagon"] as const;
  return (
    <DiagramMenu
      clearPreview
      label={t("interaction.icon")}
      items={choices.map((shape) => {
        const symbol = catalog.find((entry) => entry.id === shape);
        return {
          id: shape,
          kind: "checkbox",
          checked: item.shape === shape,
          label: (
            <span className="flex items-center gap-2">
              {symbol && <SymbolThumb symbol={symbol} width={22} height={18} />}
              {t("shape." + shape)}
            </span>
          ),
          onPreview: (active: boolean) =>
            preview(active && item.shape !== shape ? { kind: "timeline_icon", id: item.id, shape } : undefined),
          onPick: () => {
            if (item.shape !== shape) arrange({kind: "structure", action: {kind: "timeline_icon", id: item.id, shape}});
          },
        };
      })}
    />
  );
}

function DiagramMenu({
  branchPreview,
  clearPreview = branchPreview,
  label,
  items,
}: {
  branchPreview?: boolean;
  clearPreview?: boolean;
  label: string;
  items: ContextMenuEntry[] | (() => ContextMenuEntry[]);
}) {
  const [anchor, setAnchor] = useState<{ x: number; y: number }>();
  const trigger = useRef<HTMLButtonElement>(null);
  const { preview } = useStructurePreview();
  return (
    <>
      <button
        type="button"
        data-branch-preview={branchPreview}
        ref={trigger}
        aria-haspopup="menu"
        aria-expanded={!!anchor}
        className="inline-flex items-center gap-1 rounded-sm px-2 py-1 hover:bg-menu-hover aria-expanded:bg-accent"
        onClick={(e) => {
          const rect = e.currentTarget.getBoundingClientRect();
          setAnchor(anchor ? undefined : { x: rect.left, y: rect.bottom });
        }}
      >
        {label}
        <ChevronDown size={12} />
      </button>
      {anchor && (
        <ContextMenu
          label={label}
          anchor={anchor}
          onClose={() => {
            if (clearPreview) preview();
            setAnchor(undefined);
          }}
          returnFocusTo={trigger}
          items={typeof items === "function" ? items() : items}
        />
      )}
    </>
  );
}

export function SmartShapeTools() {
  const { t } = useTranslation();
  const { scene, arrange, openSmartShape } = useEditorActions();
  const info = scene?.selection?.smart;
  const rule = info?.rule;
  if (!info || !rule) return null;
  const change = (patch: Partial<typeof rule>) =>
    arrange({ kind: "smart_shape", source: info.source, rule: { ...rule, ...patch } });
  return (
    <div
      role="toolbar"
      aria-label={t("smart.edit")}
      className="absolute inset-x-1 top-7 z-10 mx-auto flex w-fit max-w-full flex-wrap rounded-md border bg-background p-1 text-xs"
    >
      <DiagramMenu
        label={t(`smart.${rule.layout}`)}
        items={[
          ...(["linear", "grid", "snake", "arc"] as const).map((layout) => ({
            kind: "checkbox" as const,
            id: layout,
            checked: layout === rule.layout,
            label: t(`smart.${layout}`),
            onPick: () => change({ layout }),
          })),
          { kind: "separator" },
          {
            kind: "checkbox",
            id: "reverse",
            checked: rule.reverse,
            label: t("smart.reverse"),
            onPick: () => change({ reverse: !rule.reverse }),
          },
          ...(rule.layout === "linear"
            ? [
                {
                  kind: "checkbox" as const,
                  id: "vertical",
                  checked: rule.vertical,
                  label: t("smart.vertical"),
                  onPick: () => change({ vertical: !rule.vertical }),
                },
              ]
            : []),
        ]}
      />
      {(["add", "remove"] as const).map((id) => (
        <button
          key={id}
          type="button"
          className="rounded-sm px-2 py-1 enabled:hover:bg-menu-hover disabled:text-disabled"
          disabled={id === "add" ? rule.count >= 64 : rule.count <= info.minimum}
          onClick={() => change({ count: rule.count + (id === "add" ? 1 : -1) })}
        >
          {t(`smart.${id}`)}
        </button>
      ))}
      <button
        type="button"
        className="rounded-sm px-2 py-1 hover:bg-menu-hover"
        onClick={openSmartShape}
      >
        {t("smart.settings")}
      </button>
    </div>
  );
}
