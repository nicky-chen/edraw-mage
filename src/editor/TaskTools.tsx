import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { CalendarDays, ChevronDown, Diamond } from "lucide-react";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import type { GanttScale } from "@/lib/types/bindings/GanttScale";
import { NumberField } from "@/components/ui/NumberField";
import { TaskPlanDialog } from "./TaskPlanDialog";
import type { SceneDto } from "@/lib/types/bindings/SceneDto";
import type { RenderItem } from "@/lib/types/bindings/RenderItem";
import type { TaskView } from "@/lib/types/bindings/TaskView";
import type { TaskAction } from "@/lib/types/bindings/TaskAction";

const field = "h-7 min-w-0 rounded border border-input bg-background px-1 focus:border-primary";
const button =
  "inline-flex items-center gap-1 rounded px-2 py-1 hover:bg-menu-hover aria-expanded:bg-accent aria-pressed:bg-accent aria-pressed:text-primary";

export type EditTask = (action: TaskAction) => Promise<SceneDto | null>;
export function TaskTools({
  item,
  task,
  editTask,
}: {
  item: RenderItem;
  task: TaskView;
  editTask: EditTask;
}) {
  const { t } = useTranslation();
  const [planning, setPlanning] = useState(false);
  const [open, toggle] = useState<"dates" | "rows" | false>(false);
  const rowTrigger = useRef<HTMLButtonElement>(null);
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const send = (action: TaskAction) => void editTask(action);
  const fixed = item.rotation !== 0 || item.protection?.width || item.protection?.aspect;
  const popup = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const panel = popup.current;
    const toolbar = root.current?.parentElement;
    const stage = toolbar?.parentElement;
    if (!open || !panel || !toolbar || !stage) return;
    const fit = () => {
      const bottom = Math.min(stage.getBoundingClientRect().bottom, window.innerHeight);
      panel.style.maxHeight = Math.max(0, bottom - panel.getBoundingClientRect().top - 4) + "px";
    };
    fit();
    const observer = new ResizeObserver(fit);
    observer.observe(stage);
    observer.observe(toolbar);
    return () => observer.disconnect();
  }, [open]);
  useEffect(() => {
    if (!open) return;
    function close(e: PointerEvent) {
      if (!root.current?.contains(e.target as Node)) toggle(false);
    }
    function escape(e: KeyboardEvent) {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopImmediatePropagation();
        toggle(false);
        (open === "rows" ? rowTrigger : trigger).current?.focus();
      }
    }
    document.addEventListener("pointerdown", close, true);
    window.addEventListener("keydown", escape, true);
    return () => {
      document.removeEventListener("pointerdown", close, true);
      window.removeEventListener("keydown", escape, true);
    };
  }, [open]);
  if (planning && task.timing)
    return (
      <TaskPlanDialog
        id={item.id}
        task={task}
        timing={task.timing}
        editTask={editTask}
        close={() => setPlanning(false)}
      />
    );
  return (
    <div
      role="toolbar"
      aria-label={t("start.sub.gantt")}
      className="absolute inset-x-1 top-7 z-10 mx-auto flex w-fit max-w-full flex-wrap items-center gap-1 rounded-md border bg-background p-1 text-xs"
    >
      {task.editable_name && (
        <input
          key={task.name}
          className={field + " w-28"}
          aria-label={t("task.name")}
          title={t("task.name")}
          maxLength={256}
          defaultValue={task.name}
          onBlur={(e) => {
            const value = e.currentTarget.value.trim();
            if (value && value !== task.name) send({ kind: "name", value });
            else e.currentTarget.value = task.name;
          }}
          onKeyDown={(e) => {
            if (e.nativeEvent.isComposing) return;
            if (e.key === "Escape") {
              e.stopPropagation();
              e.currentTarget.value = task.name;
              e.currentTarget.blur();
            } else if (e.key === "Enter") {
              e.preventDefault();
              e.currentTarget.blur();
            }
          }}
        />
      )}
      <label className="inline-flex items-center gap-1">
        {t("task.priority")}
        <select
          className={field}
          value={task.priority}
          onChange={(e) => send({ kind: "priority", value: Number(e.target.value) })}
        >
          {["low", "normal", "high"].map((v, i) => (
            <option key={v} value={i}>
              {t(`task.${v}`)}
            </option>
          ))}
          {[4, 5, 6, 7, 8].map((n) => (
            <option key={n} value={n - 1}>
              {t("task.level", { n })}
            </option>
          ))}
        </select>
      </label>
      <NumberField
        className="w-28"
        label={t("task.progress")}
        value={task.progress}
        min={0}
        max={100}
        step={5}
        precision={0}
        percent
        onCommit={(value) => send({ kind: "progress", value })}
      />
      <div ref={root} className="flex flex-wrap items-center gap-1">
        <button
          type="button"
          ref={trigger}
          aria-label={t("task.schedule")}
          className={button}
          aria-expanded={open === "dates"}
          onClick={() => toggle(open === "dates" ? false : "dates")}
        >
          <CalendarDays size={14} />
          {task.start} – {task.end}
          <ChevronDown size={12} />
        </button>
        <button
          type="button"
          ref={rowTrigger}
          className={button}
          aria-expanded={open === "rows"}
          onClick={() => toggle(open === "rows" ? false : "rows")}
        >
          {t("task.rows")}
          <ChevronDown size={12} />
        </button>
        {open && (
          <div
            ref={popup}
            role="group"
            aria-label={open === "rows" ? t("task.rows") : t("task.schedule")}
            className="absolute inset-x-0 top-full mx-auto mt-1 grid w-72 max-w-full grid-cols-1 gap-2 overflow-auto overscroll-contain rounded-md border bg-background p-3"
          >
            {open === "rows" ? (
              <TaskRows
                task={task}
                editTask={editTask}
                close={() => {
                  toggle(false);
                  rowTrigger.current?.focus();
                }}
              />
            ) : (
              <>
                {(["start", "end"] as const).map((kind) => (
                  <label
                    key={kind + task[kind]}
                    className="flex items-center justify-between gap-2"
                  >
                    {t(`task.${kind}`)}
                    <input
                      className={field}
                      type="date"
                      defaultValue={task[kind]}
                      min={kind === "start" ? task.first : task.start}
                      max={kind === "start" ? task.latest_start : task.last}
                      disabled={fixed || (item.protection?.x && kind === "start")}
                      onKeyDown={(e) => {
                        if (e.key === "Enter") e.currentTarget.blur();
                      }}
                      onBlur={(e) => {
                        const input = e.currentTarget;
                        if (input.validity.valid && input.value && input.value !== task[kind])
                          send({ kind, value: input.value });
                        else input.value = task[kind];
                      }}
                    />
                  </label>
                ))}
                <NumberField
                  className="flex-wrap"
                  label={t("task.duration")}
                  value={task.duration}
                  suffix={t("task.days")}
                  precision={0}
                  min={1}
                  max={task.max_days}
                  disabled={fixed}
                  onCommit={(days) => send({ kind: "duration", days })}
                />
                <NumberField
                  className="flex-wrap"
                  label={t("diagram.laneHeight")}
                  value={task.row_height}
                  min={24}
                  max={1024}
                  suffix="pt"
                  onCommit={(value) => send({ kind: "row_height", value })}
                />
                {task.editable_name && (
                  <button
                    type="button"
                    className={button}
                    onClick={() => send({ kind: "duplicate" })}
                  >
                    {t("task.duplicate")}
                  </button>
                )}
                <AxisForm key={task.first + task.scale} task={task} editTask={editTask} />
              </>
            )}
          </div>
        )}
      </div>
      <button
        type="button"
        className={button}
        aria-pressed={task.milestone}
        onClick={() => send({ kind: "milestone", on: !task.milestone })}
      >
        <Diamond size={13} fill={task.milestone ? "currentColor" : "none"} />
        {t("task.milestone")}
      </button>
      {task.timing && (
        <button
          type="button"
          className={button}
          onClick={() => {
            toggle(false);
            setPlanning(true);
          }}
        >
          {t("task.plan")}
        </button>
      )}
    </div>
  );
}

function TaskRows({
  task,
  editTask,
  close,
}: {
  task: TaskView;
  editTask: EditTask;
  close: () => void;
}) {
  const { t } = useTranslation();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);
  const plan = task.timing?.plan;
  const apply = async (action: TaskAction) => {
    if (busy) return;
    setBusy(true);
    setError(false);
    try {
      if (await editTask(action)) close();
      else setError(true);
    } catch {
      setError(true);
    } finally {
      setBusy(false);
    }
  };
  return (
    <fieldset disabled={busy} className="grid min-w-0 grid-cols-2 gap-1">
      {(["insertAbove", "insertBelow", "insertChild"] as const).map((key) => (
        <Button
          key={key}
          size="sm"
          variant="ghost"
          className={key === "insertChild" ? "col-span-2" : ""}
          disabled={!task.editable_name}
          onClick={() =>
            void apply({
              kind: "insert_row",
              before: key === "insertAbove",
              child: key === "insertChild",
              name: t("task.newRow"),
            })
          }
        >
          {t(`task.${key}`)}
        </Button>
      ))}
      <Button
        size="sm"
        variant="outline"
        disabled={!plan?.parent}
        onClick={() => void apply({ kind: "change_level", promote: true })}
      >
        {t("task.promote")}
      </Button>
      <Button
        size="sm"
        variant="outline"
        disabled={!task.timing?.row}
        onClick={() => void apply({ kind: "change_level", promote: false })}
      >
        {t("task.demote")}
      </Button>
      <Button
        size="sm"
        variant="ghost"
        className="col-span-2"
        disabled={!plan?.predecessors.length}
        onClick={() => {
          if (plan)
            void apply({ kind: "plan", plan: { ...plan, predecessors: [] }, cascade: false });
        }}
      >
        {t("task.unlink")}
      </Button>
      <Button
        size="sm"
        variant="ghost"
        className="col-span-2 text-destructive"
        onClick={() => void apply({ kind: "remove_row" })}
      >
        {t("task.deleteRow")}
      </Button>
      {error && (
        <p role="alert" className="col-span-2 text-destructive">
          {t("task.rowError")}
        </p>
      )}
    </fieldset>
  );
}

function AxisForm({ task, editTask }: { task: TaskView; editTask: EditTask }) {
  const { t } = useTranslation();
  const months = task.months ?? 6;
  const current = task.first.slice(0, 7);
  const [first, setFirst] = useState(current);
  const [scale, setScale] = useState<GanttScale>(task.scale ?? "month");
  const [shift, setShift] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const changed = first !== current;
  const apply = async (action: Extract<TaskAction, { kind: "axis" | "extend" }>) => {
    setBusy(true);
    setError("");
    const message = action.kind === "axis" ? t("task.axisConflict") : t("task.axisError");
    try {
      if (!(await editTask(action))) setError(message);
    } catch {
      setError(message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <form
      className="grid grid-cols-1 gap-2 border-t pt-2"
      onChange={() => setError("")}
      onSubmit={(event) => {
        event.preventDefault();
        if (!busy && (changed || scale !== (task.scale ?? "month")))
          void apply({ kind: "axis", first, scale, shift: changed && shift });
      }}
    >
      <label className="flex items-center justify-between gap-2">
        {t("task.axis")}
        <select
          className={field}
          value={months}
          disabled={busy || months >= 24}
          onChange={(event) => void apply({ kind: "extend", months: Number(event.target.value) })}
        >
          {[6, 9, 12, 18, 24]
            .filter((n) => n >= months)
            .map((n) => (
              <option key={n} value={n}>
                {t("task.months", { n })}
              </option>
            ))}
        </select>
      </label>
      <label className="flex items-center justify-between gap-2">
        {t("task.axisFirst")}
        <input
          className={field}
          type="month"
          required
          min="0001-01"
          max="9998-12"
          placeholder="YYYY-MM"
          pattern="[0-9]{4}-[0-9]{2}"
          value={first}
          disabled={busy}
          onChange={(event) => setFirst(event.target.value)}
        />
      </label>
      <label className="flex items-center justify-between gap-2">
        {t("task.axisScale")}
        <select
          className={field}
          value={scale}
          disabled={busy}
          onChange={(event) => setScale(event.target.value as GanttScale)}
        >
          {(["month", "week", "day"] as const).map((unit) => (
            <option key={unit} value={unit}>
              {t("task.ticks." + unit)}
            </option>
          ))}
        </select>
      </label>
      {changed && (
        <label className="flex items-center gap-2">
          <input
            type="checkbox"
            disabled={busy}
            checked={shift}
            onChange={(event) => setShift(event.target.checked)}
          />
          {t("task.axisShift")}
        </label>
      )}
      {error && (
        <p role="alert" className="text-destructive">
          {error}
        </p>
      )}
      <Button
        type="submit"
        size="sm"
        disabled={busy || !first || (!changed && scale === (task.scale ?? "month"))}
      >
        {t("task.axisApply")}
      </Button>
    </form>
  );
}
