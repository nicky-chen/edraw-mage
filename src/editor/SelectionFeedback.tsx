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
import { PageSetupDialog } from "@/ribbon/PageSetupDialog";
import { DiagramMenu } from "./DiagramTools";

export function RelatedPaths({
  scene,
  all,
  play,
}: {
  scene: SceneDto;
  all?: boolean;
  play?: boolean;
}) {
  const related = scene.selection?.related_lines;
  if (!related) return null;
  const ids = new Set(related.filter(([, near]) => all || near).map(([id]) => id));
  return (
    <g data-canvas="related-paths" pointerEvents="none" aria-hidden="true" fill="none">
      {scene.items.map(
        (line) =>
          ids.has(line.id) &&
          line.path && (
            <g key={line.id} transform={itemTransform(line, true)}>
              <path
                className="stroke-primary"
                strokeOpacity={0.32}
                d={line.path}
                vectorEffect="non-scaling-stroke"
                strokeWidth={6}
              />
              {line.marker_path && (
                <path
                  d={line.marker_path}
                  className="fill-primary stroke-primary"
                  strokeWidth={1}
                />
              )}
              {play && (
                <path
                  className="flow-direction stroke-primary"
                  pathLength={100}
                  d={line.path}
                  strokeWidth={4}
                  strokeLinecap="round"
                  strokeDasharray="1 24"
                />
              )}
            </g>
          ),
      )}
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
  scene,
  subtract,
  edit,
}: {
  edit: (id: string) => void;
  scene: SceneDto;
  subtract: (kind: ElementKind) => void;
}) {
  const { t } = useTranslation();
  const { nestedPick, arrange, clipboard, openPanel } = useEditorActions();
  const caps = selectionCaps(scene);
  const kinds = (["connector", "shape", "text", "image"] as const).filter(
    (k) => caps[`${k}Count`] > 0,
  );
  const pair = scene.selection?.board_pair;
  const spatial =
    ["network", "architecture"].includes(scene.doc.workspace?.category ?? "") &&
    !caps.connectorCount &&
    caps.movableCount === caps.count;
  const together = spatial && !caps.hasGroup && caps.shapeCount > 0;
  const separate =
    spatial &&
    caps.hasGroup &&
    caps.unitCount === 1 &&
    !caps.items.some((item) => item.protection?.ungroup);
  if (!pair && !together && !separate && kinds.length < 2) return null;
  if (pair)
    return (
      <div
        role="toolbar"
        aria-label={t("start.sub.kanban")}
        className="absolute inset-x-1 top-7 z-10 mx-auto flex w-fit max-w-full flex-wrap rounded-md border bg-background p-1 text-xs"
      >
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
  return (
    <div
      role="toolbar"
      aria-label={t("interaction.remove")}
      className="absolute inset-x-1 top-7 z-10 mx-auto flex w-fit max-w-full flex-wrap items-center gap-1 rounded-md border bg-background p-1 text-xs"
    >
      <span className="px-2 tabular-nums">
        {t("interaction.selected", { selected: caps.count, total: scene.items.length })}
      </span>
      {together && (
        <Button size="sm" variant="ghost" onClick={() => arrange({ kind: "group" })}>
          {t(
            caps.shapeCount === 1 && caps.textCount === 1
              ? "interaction.attach"
              : "interaction.combine",
          )}
        </Button>
      )}
      {separate && (
        <Button size="sm" variant="ghost" onClick={() => arrange({ kind: "ungroup" })}>
          {t("interaction.detach")}
        </Button>
      )}
      {kinds.length > 1 && (
        <DiagramMenu
          label={t("interaction.remove")}
          items={kinds.map((kind) => ({
            kind: "item",
            id: kind,
            label: t(`interaction.${kind}`) + " · " + caps[`${kind}Count`],
            onPick: () => subtract(kind),
          }))}
        />
      )}
      {kinds.length > 1 && caps.hasGroup && !nestedPick && (
        <span className="px-2 text-muted-foreground">{t("interaction.group")}</span>
      )}
    </div>
  );
}
const jumps: LineJumpStyle[] = ["arc", "gap", "square", "two_side", "three_side", "dot"];
export function PageInspector() {
  const { t } = useTranslation();
  const { scene, page, view, setView, openGridSetup } = useEditorActions();
  const [setup, setSetup] = useState(false);
  if (!scene) return null;
  const p = scene.page;
  return (
    <div className="flex min-h-0 flex-col gap-3 overflow-y-auto p-4 text-menu">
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
      <label className="flex items-center justify-between">
        {t("interaction.background")}
        <input
          type="color"
          className="h-6 w-10 rounded-sm border bg-background"
          value={p.background ?? documentColors.fillTiles.background}
          onChange={(e) => page({ kind: "background", color: e.currentTarget.value })}
        />
      </label>
      <label className="flex items-center gap-2">
        <input
          type="checkbox"
          checked={p.auto_expand}
          onChange={(e) => page({ kind: "set_auto_expand", enabled: e.currentTarget.checked })}
        />
        {t("interaction.expand")}
      </label>
      <Button size="sm" variant="outline" onClick={() => page({ kind: "fit_to_drawing" })}>
        {t("interaction.fit")}
      </Button>
      <hr className="border-border" />
      {(
        [
          "grid",
          "guides",
          "snap",
          "containsOnly",
          "highlightFlow",
          "fullFlow",
          "animateFlow",
        ] as const
      ).map((key, i) => (
        <label key={key} className="flex items-center gap-2">
          <input
            type="checkbox"
            checked={!!view[key]}
            onChange={(e) =>
              setView({
                [key]: e.currentTarget.checked,
                ...(i > 4 && e.currentTarget.checked ? { highlightFlow: true } : {}),
              })
            }
          />
          {t(`interaction.${["grid", "guides", "snap", "contains", "flow", "all", "play"][i]}`)}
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
