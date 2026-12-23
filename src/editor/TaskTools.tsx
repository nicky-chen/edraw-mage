import { useEffect, useRef, useState } from "react";
import { CalendarDays, ChevronDown, Diamond } from "lucide-react";
import { useTranslation } from "react-i18next";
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
  const [extending, setExtending] = useState(false);
  const [axisError, setAxisError] = useState(false);
  const months = task.months ?? 6;
  const [open, toggle] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const send = (action: TaskAction) => void editTask(action);
  const fixed = item.rotation !== 0 || item.protection?.width || item.protection?.aspect;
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
        trigger.current?.focus();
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
      <div ref={root}>
        <button
          type="button"
          ref={trigger}
          aria-label={t("task.schedule")}
          className={button}
          aria-expanded={open}
          onClick={() => toggle(!open)}
        >
          <CalendarDays size={14} />
          {task.start} – {task.end}
          <ChevronDown size={12} />
        </button>
        {open && (
          <div
            role="group"
            aria-label={t("task.schedule")}
            className="absolute inset-x-0 top-full mx-auto mt-1 grid w-64 max-w-full gap-2 rounded-md border bg-background p-3"
          >
            <label className="flex items-center justify-between gap-2">
              {t("task.axis")}
              <select className={field} value={months} disabled={extending || months >= 24}
                onChange={async e=>{
                  const target=Number(e.target.value);
                  setExtending(true);
                  setAxisError(false);
                  try {
                    const result=await editTask({kind:"extend",months:target});
                    setAxisError(!result);
                  } catch {
                    setAxisError(true);
                  } finally {
                    setExtending(false);
                  }
                }}>
                {[6,9,12,18,24].filter(n=>n>=months).map(n=>(
                  <option key={n} value={n}>{t("task.months",{n})}</option>
                ))}
              </select>
            </label>
            {axisError && <p role="alert" className="text-destructive">{t("task.axisError")}</p>}
            {(["start", "end"] as const).map((kind) => (
              <label key={kind + task[kind]} className="flex items-center justify-between gap-2">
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
              label={t("diagram.laneHeight")}
              value={task.row_height}
              min={24}
              max={1024}
              suffix="pt"
              onCommit={(value) => send({ kind: "row_height", value })}
            />
            {task.editable_name && (
              <button type="button" className={button} onClick={() => send({ kind: "duplicate" })}>
                {t("task.duplicate")}
              </button>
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
