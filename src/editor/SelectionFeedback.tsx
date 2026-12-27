import { FlowPulse } from "@/components/FlowPulse";
import { isFlowLine } from "@/lib/styleOptions";
import { defaultFlow } from "@/lib/flowOptions";
import documentColors from "@/lib/documentColors.json";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { itemTransform } from "@/rendering/SvgScene";
import { selectionCaps } from "@/lib/selectionCaps";
import { useEditorActions, type ElementKind } from "@/lib/editorActions";
import type { SceneDto } from "@/lib/types/bindings/SceneDto";
import type { RenderItem } from "@/lib/types/bindings/RenderItem";
import type { BoardTarget } from "@/lib/types/bindings/BoardTarget";
import type { TaskView } from "@/lib/types/bindings/TaskView";
import type { LineJumpStyle } from "@/lib/types/bindings/LineJumpStyle";
import { Button } from "@/components/ui/button";
import { autoExpand, inspectorOptions } from "@/lib/viewOptions";
import { BackgroundImageButton, WatermarkButton } from "@/ribbon/designGroup";
import { PageFieldMenu } from "@/ribbon/PageFieldMenu";
import { PageSetupDialog } from "@/ribbon/PageSetupDialog";
import { ACTUAL_SIZE } from "./layout";
import type { ToolbarPlacement } from "./ToolbarFrame";
import { SelectionToolbar } from "./SelectionToolbar";

/** 删除清空选区时保持暂停，直到主动点空白、重新选择或切换动效。
 * 在渲染子树前同步判断，避免先为全页创建一帧动画。缩放和悬停不解除暂停。 */
export function usePageFlow(scene: SceneDto | null) {
  const page = scene?.page.id;
  const count = scene?.items.length ?? 0;
  const last = scene?.history?.undo[0]?.kind;
  const removed = !scene?.selection && (last === "delete" || last === "cut");
  const [previous, setPrevious] = useState({ page, count });
  const [paused, setPaused] = useState(removed);
  if (page !== previous.page || count !== previous.count) {
    setPrevious({ page, count });
    setPaused(page === previous.page && count < previous.count && removed);
  } else if (paused && scene?.selection) {
    setPaused(false);
  }
  return [paused, setPaused] as const;
}

/** 文档内开启的线始终跟随当前渲染项。临时预览在下方排除这些线，避免叠加。 */
export function ConnectorFlow({ scene, zoom }: { scene: SceneDto; zoom: number }) {
  const ids = scene.items.filter(item => item.flow_animation && isFlowLine(item))
    .map(item => item.id);
  return ids.length ? <RelatedPaths scene={scene} zoom={zoom} idsOverride={ids} play persistent /> : null;
}

export function RelatedPaths({
  persistent = false,
  scene,
  all,
  play,
  zoom = 1,
  idsOverride,
}: {
  scene: SceneDto;
  all?: boolean;
  play?: boolean;
  zoom?: number;
  idsOverride?: string[];
  persistent?: boolean;
}) {
  const options = useEditorActions().view.flowOptions ?? defaultFlow;
  if (play && !idsOverride && options.trigger === "selection" && !scene.selection) return null;
  const related = scene.selection?.related_lines;
  const selected = new Set(scene.selection?.ids);
  const lines =
    idsOverride ??
    related?.filter(([, near]) => all || near).map(([id]) => id) ??
    scene.items
      .filter(
        (item) => item.kind === "connector" && (selected.has(item.id) || (play && !selected.size)),
      )
      .map((item) => item.id);
  if (!lines.length) return null;
  const ids = new Set(lines);
  const visible = scene.items.filter(
    (line): line is RenderItem & { path: string } =>
      ids.has(line.id) && (persistent || !line.flow_animation) && isFlowLine(line),
  );
  if (!visible.length) return null;
  // 缩小页面时给短连线和箭头留出空间，极小比例下仍保留可见的亮点。
  const pulseScale = Math.min(1, Math.max(0.65, (1 + zoom / ACTUAL_SIZE) / 2));
  return (
    <g data-canvas="related-paths" pointerEvents="none" aria-hidden="true" fill="none">
      {visible.map((line) => {
        const path = play ? line.path.slice(0, line.flow_path_end) : line.path;
        return (
          <g key={line.id} data-flow-line={line.id} transform={itemTransform(line, true)}>
            <path
              className={play ? (options.color ? "flow-static" : "flow-static stroke-primary") : "stroke-primary"}
              stroke={play ? options.color : undefined}
              strokeOpacity={0.85}
              d={path}
              strokeDasharray={line.stroke_dasharray ?? undefined}
              strokeWidth={line.stroke_width}
            />
            {play && (
              <FlowPulse
                options={options}
                path={path}
                sections={line.flow_sections}
                unit={pulseScale / zoom}
                width={Math.min(line.stroke_width, 1.25 * pulseScale / zoom)}
                reverse={
                  !!line.begin_arrow &&
                  line.begin_arrow !== "none" &&
                  (!line.end_arrow || line.end_arrow === "none")
                }
              />
            )}
          </g>
        );
      })}
    </g>
  );
}
/** 仅描出同一行或同一显式组合中的渲染项。 */
export function LinkedItems({ scene, item }: { scene: SceneDto; item?: RenderItem }) {
  const cell = item?.table_cell,
    field = item?.timeline_field;
  const group = item?.group_id;
  if (
    !field &&
    !cell &&
    !(group && ["network", "architecture", "common"].includes(scene.doc.workspace?.category ?? ""))
  )
    return null;
  const matches = (other: RenderItem) => {
    if (field)
      return (
        other.timeline_field?.series === field.series && other.timeline_field.index === field.index
      );
    if (!group || group !== other.group_id) return false;
    if (!cell) return true;
    const b = other.table_cell;
    if (!b) return false;
    const col = b.col < cell.col + cell.widths.length && cell.col < b.col + b.widths.length;
    return (
      col ||
      (cell.row > 0 &&
        b.row < cell.row + cell.heights.length &&
        cell.row < b.row + b.heights.length)
    );
  };
  return (
    <g
      data-canvas="linked-items"
      pointerEvents="none"
      aria-hidden
      className="stroke-primary fill-primary"
      fillOpacity={0.07}
      strokeOpacity={0.68}
    >
      {scene.items.filter(matches).map((e) => (
        <g key={e.id} transform={itemTransform(e, true)}>
          {e.path ? (
            <path
              d={e.path}
              vectorEffect="non-scaling-stroke"
              fill={e.kind === "connector" ? "none" : undefined}
            />
          ) : (
            <rect width={e.width} height={e.height} vectorEffect="non-scaling-stroke" />
          )}
        </g>
      ))}
    </g>
  );
}
export function BranchPreview({ scene }: { scene: SceneDto }) {
  const members = new Set(scene.selection?.branch_members);
  return (
    <g
      data-canvas="branch-preview"
      data-brace={scene.doc.workspace?.template === "mind_brace" ? "" : undefined}
      pointerEvents="none"
      aria-hidden
      className="stroke-primary fill-primary"
      fillOpacity={0.09}
    >
      {scene.items.map(
        (e) =>
          members.has(e.id) &&
          e.path && (
            <path
              key={e.id}
              d={e.path}
              transform={itemTransform(e, true)}
              strokeWidth={2}
              vectorEffect="non-scaling-stroke"
            />
          ),
      )}
    </g>
  );
}
export function CausePreview({ box }: { box: BoardTarget["row"] }) {
  return (
    <rect
      data-canvas="cause-preview"
      pointerEvents="none"
      aria-hidden
      x={box.min_x}
      y={box.min_y}
      width={box.max_x - box.min_x}
      height={box.max_y - box.min_y}
      className="stroke-primary fill-primary"
      fillOpacity={0.08}
      strokeDasharray="4 3"
      vectorEffect="non-scaling-stroke"
    />
  );
}
export function ContainerPreview({ hints, zoom }: {
  hints: NonNullable<NonNullable<SceneDto["selection"]>["container_hints"]>;
  zoom: number;
}) {
  const { t } = useTranslation();
  return (
    <g pointerEvents="none" data-canvas="container-target" aria-hidden>
      {hints.map(([box, leaving], index) => (
        <g key={index} data-drop={leaving ? "leave" : "enter"}>
          <rect
            x={box.min_x}
            y={box.min_y}
            width={box.max_x - box.min_x}
            height={box.max_y - box.min_y}
            className="stroke-primary fill-primary"
            fillOpacity={leaving ? 0 : 0.06}
            strokeWidth={1.5}
            strokeDasharray={leaving ? "3 4" : "7 3"}
            vectorEffect="non-scaling-stroke"
          />
          <text
            x={box.min_x + 6 / zoom}
            y={box.min_y - 6 / zoom}
            fontSize={12 / zoom}
            fontWeight={600}
            className="fill-primary stroke-background"
            paintOrder="stroke"
            strokeWidth={3 / zoom}
          >
            {t(leaving ? "interaction.leaveContainer" : "interaction.enterContainer")}
          </text>
        </g>
      ))}
    </g>
  );
}

export function BoardPreview({ target, zoom }: { target: BoardTarget; zoom: number }) {
  const { t } = useTranslation();
  const { column, row, count } = target;
  return (
    <g pointerEvents="none" data-canvas="board-target" aria-hidden>
      {[column, row].map((b, i) => (
        <rect
          key={i}
          x={b.min_x}
          y={b.min_y}
          width={b.max_x - b.min_x}
          height={b.max_y - b.min_y}
          className="stroke-primary fill-primary"
          fillOpacity={i ? 0.14 : 0.04}
          strokeDasharray={i ? `${5 / zoom} ${3 / zoom}` : undefined}
          strokeWidth={2 / zoom}
        />
      ))}
      <text
        x={column.max_x - 4 / zoom}
        y={column.min_y + 15 / zoom}
        textAnchor="end"
        fontSize={12 / zoom}
        className="fill-foreground stroke-background"
        paintOrder="stroke"
        strokeWidth={3 / zoom}
      >
        {t("interaction.cards", { n: count })}
      </text>
    </g>
  );
}

export function TaskHint({ task }: { task: TaskView }) {
  const { t } = useTranslation();
  return (
    <div
      data-canvas="task-hint"
      className="pointer-events-none absolute inset-x-2 bottom-3 z-10 mx-auto flex w-fit max-w-full flex-wrap items-center gap-x-3 gap-y-1 rounded-md border border-border bg-background px-3 py-2 text-xs shadow-md"
    >
      <span className="max-w-36 truncate font-medium">{task.name}</span>
      {task.timing?.conflict && <strong className="text-destructive">{t("task.conflict")}</strong>}
      {task.timing?.late && <span>{t("task.late")}</span>}
      {task.timing?.critical && <span>{t("task.critical")}</span>}
      <span>
        {task.start} – {task.end}
      </span>
      <span>{t("interaction.days", { n: task.duration })}</span>
      {task.timing && (
        <span className="font-medium text-primary">
          {t("interaction.workdays", { n: task.timing.workdays })}
        </span>
      )}
    </div>
  );
}
export function SelectionFilter({
  bar, updateBar, dockBelow,
  scene,
  subtract,
  edit,
}: {
  bar: ToolbarPlacement;
  updateBar: (value: ToolbarPlacement) => void;
  dockBelow: boolean;
  edit: (id: string) => void;
  scene: SceneDto;
  subtract: (kind: ElementKind) => void;
}) {
  const { t } = useTranslation();
  const { arrange, clipboard, openPanel } = useEditorActions();
  const caps = selectionCaps(scene);
  const [field, setField] = useState("");
  const header = caps.items.find((item) =>
    ["entity", "class"].includes(item.diagram_part?.role ?? ""),
  );
  if (
    header &&
    caps.items.every(
      (item) => !item.locked && item.diagram_part?.series === header.diagram_part?.series,
    )
  ) {
    return (
      <form
        className="absolute inset-x-1 top-7 z-10 mx-auto flex w-fit max-w-full flex-wrap items-center gap-1 rounded-md border bg-background p-1 text-xs"
        onSubmit={(event) => {
          event.preventDefault();
          if (field.trim()) {
            arrange({ kind: "structure", action: { kind: "field", title: field.trim() } });
            setField("");
          }
        }}
      >
        <input
          className="h-7 rounded-sm border bg-background px-2"
          placeholder={t("structure.field")}
          aria-label={t("structure.field")}
          value={field}
          maxLength={80}
          onChange={(e) => setField(e.target.value)}
        />
        <Button size="sm" type="submit" variant="ghost" disabled={!field.trim()}>
          {t("structure.addField")}
        </Button>
      </form>
    );
  }
  const pair = scene.selection?.board_pair;
  if (pair)
    return (
      <div
        role="toolbar"
        aria-label={t("start.sub.kanban")}
        className="absolute inset-x-1 top-7 z-10 mx-auto flex w-fit max-w-full flex-wrap rounded-md border bg-background p-1 text-xs"
      >
        <span className="self-center px-2 text-primary">
          {t("structure.status")} ·{" "}
          {
            caps.items
              .find((item) => item.id === pair[0])
              ?.properties?.find((p) => p.prompt === "kanban.status")?.value
          }
        </span>
        {pair.map((id, i) => (
          <Button
            key={id}
            size="sm"
            variant="ghost"
            disabled={caps.items.some(
              (item) => item.id === id && (item.locked || item.protection?.text),
            )}
            onClick={() => edit(id)}
          >
            {t(i ? "interaction.priority" : "interaction.taskTitle")}
          </Button>
        ))}
        <Button size="sm" variant="ghost" onClick={() => clipboard("duplicate")}>
          {t("diagram.duplicate")}
        </Button>
        <Button size="sm" variant="ghost" onClick={() => openPanel("properties")}>
          {t("ribbon.dataShapes")}
        </Button>
      </div>
    );
  return <SelectionToolbar scene={scene} subtract={subtract}
    bar={bar} updateBar={updateBar} dockBelow={dockBelow}/>;
}
const jumps: LineJumpStyle[] = ["arc", "gap", "square", "two_side", "three_side", "dot"];
export function PageInspector() {
  const { t } = useTranslation();
  const actions = useEditorActions();
  const { scene, page, openGridSetup, openThemeStudio, themes } = actions;
  const [setup, setSetup] = useState(false);
  if (!scene) return null;
  const p = scene.page;
  return (
    <div data-page-inspector="" className="flex flex-col gap-2 p-4 text-menu">
      <h2 className="font-medium">{t("interaction.page")}</h2>
      <Button
        variant="outline"
        size="sm"
        aria-label={t("interaction.size")}
        onClick={() => setSetup(true)}
      >
        {Math.round(p.width)} × {Math.round(p.height)} pt
      </Button>
      {setup && <PageSetupDialog current={p} onClose={() => setSetup(false)} onApply={page} />}
      <label className="flex items-center gap-2">
        <input type="checkbox" checked={autoExpand.checked(actions)} onChange={() => autoExpand.run(actions)} />
        {t("interaction.expand")}
      </label>
      <Button size="sm" variant="outline" onClick={() => page({ kind: "fit_to_drawing" })}>
        {t("interaction.fit")}
      </Button>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <label className="flex items-center gap-2">
          {t("interaction.background")}
          <input
            type="color"
            className="h-6 w-10 rounded-sm border bg-background"
            value={p.background ?? documentColors.fillTiles.background}
            onChange={(e) => page({ kind: "background", color: e.currentTarget.value })}
          />
        </label>
        <Button size="sm" variant="outline" disabled={!p.background}
          onClick={() => page({kind: "background", color: null})}>
          {t("ribbon.menu.noBackground")}
        </Button>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <BackgroundImageButton compact />
        <WatermarkButton compact />
      </div>
      <Button size="sm" variant="outline" disabled={!themes.length} onClick={() => openThemeStudio()}>
        {t("studio.tryTheme")}
      </Button>
      <h3 className="mt-1 border-t border-border pt-3 font-medium">{t("interaction.wholeDocument")}</h3>
      <div className="flex flex-wrap items-center gap-2">
        <PageFieldMenu compact kind="number" />
        <PageFieldMenu compact kind="date" />
      </div>
      <h3 className="mt-1 border-t border-border pt-3 font-medium">{t("tabs.view")}</h3>
      {inspectorOptions.map((option) => (
        <label key={option.id} className="flex items-center gap-2">
          <input type="checkbox" checked={option.checked(actions)} onChange={() => option.run(actions)} />
          {t(option.labelKey)}
        </label>
      ))}
      <Button variant="outline" size="sm" onClick={openGridSetup}>
        {t("interaction.grid")}…
      </Button>
      <label className="flex flex-col gap-1">
        {t("interaction.jump")}
        <select
          className="h-8 rounded-sm border bg-background px-2"
          value={p.line_jump ?? ""}
          onChange={(e) =>
            page({
              kind: "set_line_jump",
              style: jumps.find((v) => v === e.currentTarget.value) ?? null,
            })
          }
        >
          <option value="">{t("ribbon.lineJump.none")}</option>
          {jumps.map((value) => (
            <option key={value} value={value}>
              {t(`ribbon.lineJump.${value}`)}
            </option>
          ))}
        </select>
      </label>
    </div>
  );
}
