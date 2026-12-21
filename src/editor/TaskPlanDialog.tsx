import { useLayoutEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import { Modal } from "@/components/ui/Modal";
import { useEditorActions } from "@/lib/editorActions";
import { preferences } from "@/preferences";
import type { TaskTiming } from "@/lib/types/bindings/TaskTiming";
import type { TaskView } from "@/lib/types/bindings/TaskView";
import type { EditTask } from "./TaskTools";

const columns = ["start", "end", "workdays", "progress", "status"] as const;
const key = "editor.taskColumns";

export function TaskPlanDialog({
  id,
  task,
  timing,
  editTask,
  close,
}: {
  id: string;
  task: TaskView;
  timing: TaskTiming;
  editTask: EditTask;
  close: () => void;
}) {
  const { t } = useTranslation();
  const { scene } = useEditorActions();
  const active = useRef<HTMLTableRowElement>(null);
  useLayoutEffect(() => {
    active.current?.scrollIntoView({ block: "nearest" });
  }, []);
  const [plan, setPlan] = useState(timing.plan);
  const [cascade, setCascade] = useState(false);
  const [date, setDate] = useState("");
  const [error, showError] = useState(false);
  const [busy, setBusy] = useState(false);
  const [hidden, setHidden] = useState(
    () => preferences.getItem(key)?.split(",").filter(Boolean) ?? [],
  );
  const rows =
    scene?.items.flatMap((item) =>
      item.task?.timing?.header === timing.header
        ? [{ id: item.id, task: item.task, timing: item.task.timing }]
        : [],
    ) ?? [];
  const shown = columns.filter((c) => !hidden.includes(c));
  const save = async () => {
    if (busy) return;
    setBusy(true);
    try {
      if (await editTask({ kind: "plan", plan, cascade })) {
        preferences.setItem(key, hidden.join(","));
        close();
      } else showError(true);
    } catch {
      showError(true);
    } finally {
      setBusy(false);
    }
  };
  const changePrevious = (value: string, add: boolean) =>
    setPlan({
      ...plan,
      predecessors: add
        ? [...plan.predecessors, value]
        : plan.predecessors.filter((p) => p !== value),
    });
  return (
    <Modal
      title={t("task.plan")}
      onClose={() => {
        if (!busy) close();
      }}
      className="h-dialog-h max-h-full w-dialog-w max-w-full"
    >
      <fieldset
        disabled={busy}
        className="flex min-h-0 min-w-0 flex-1 flex-col gap-3 overflow-auto p-4 text-xs"
      >
        <div className="flex flex-wrap items-center gap-3 text-muted-foreground">
          {t("task.columns")}
          {columns.map((c) => (
            <label key={c} className="inline-flex items-center gap-1">
              <input
                type="checkbox"
                checked={shown.includes(c)}
                onChange={(e) =>
                  setHidden(e.target.checked ? hidden.filter((name) => name !== c) : [...hidden, c])
                }
              />
              {t("task." + c)}
            </label>
          ))}
        </div>
        <div className="min-h-28 flex-1 overflow-auto rounded-sm border">
          <table className="w-full whitespace-nowrap text-left tabular-nums">
            <thead className="sticky top-0 bg-secondary">
              <tr>
                {["previous", "name", ...shown].map((c) => (
                  <th key={c} className="px-2 py-2 font-medium">
                    {t("task." + c)}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map(({ id: row, task: bar, timing: info }, i) => {
                const label = bar.name || String(i + 1);
                return (
                  <tr
                    key={row}
                    ref={row === id ? active : null}
                    aria-current={row === id}
                    className={
                      row === id
                        ? "border-t bg-accent text-primary"
                        : "border-t hover:bg-menu-hover"
                    }
                  >
                    <td className="text-center">
                      <input
                        type="checkbox"
                        aria-label={label}
                        checked={plan.predecessors.includes(row)}
                        disabled={id === row}
                        onChange={(e) => changePrevious(row, e.target.checked)}
                      />
                    </td>
                    <th className="max-w-56 truncate px-2 py-2 font-medium" title={label}>
                      {label}
                    </th>
                    {shown.map((c) => (
                      <td key={c} className="px-2 py-2">
                        {c === "status" ? (
                          <span className="flex gap-1">
                            {info.conflict && (
                              <span className="text-destructive">{t("task.conflict")}</span>
                            )}
                            {info.late && (
                              <span className="text-destructive">{t("task.late")}</span>
                            )}
                            {info.critical && (
                              <span className="text-primary">{t("task.critical")}</span>
                            )}
                          </span>
                        ) : c === "workdays" ? (
                          info.workdays
                        ) : c === "progress" ? (
                          bar.progress + "%"
                        ) : (
                          bar[c]
                        )}
                      </td>
                    ))}
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
        <div className="flex flex-wrap items-center gap-3">
          <strong>{task.name}</strong>
          <label className="inline-flex items-center gap-1">
            <input
              type="checkbox"
              checked={plan.weekdays}
              onChange={(e) => setPlan({ ...plan, weekdays: e.target.checked })}
            />
            {t("task.weekdays")}
          </label>
          <input
            className="h-7 rounded-sm border bg-background px-1"
            type="date"
            aria-label={t("task.holidays")}
            value={date}
            min={task.first}
            max={task.last}
            onChange={(e) => setDate(e.target.value)}
          />
          <Button
            size="sm"
            variant="outline"
            disabled={
              !date || date < task.first || date > task.last || plan.holidays.includes(date)
            }
            onClick={() => {
              setPlan({ ...plan, holidays: [...plan.holidays, date].sort() });
              setDate("");
            }}
          >
            {t("task.addDay")}
          </Button>
        </div>
        {plan.holidays.length > 0 && (
          <div className="flex max-h-20 shrink-0 flex-wrap gap-1 overflow-auto">
            {plan.holidays.map((day) => (
              <button
                type="button"
                key={day}
                title={t("common.delete")}
                className="rounded-sm bg-secondary px-2 py-1 hover:bg-accent"
                onClick={() =>
                  setPlan({ ...plan, holidays: plan.holidays.filter((d) => d !== day) })
                }
              >
                {day} ×
              </button>
            ))}
          </div>
        )}
        <label className="inline-flex items-center gap-1">
          <input type="checkbox" checked={cascade} onChange={(e) => setCascade(e.target.checked)} />
          {t("task.cascade")}
        </label>
        <div className="flex items-center justify-end gap-2">
          {error && (
            <span role="alert" className="mr-auto text-destructive">
              {t("task.failed")}
            </span>
          )}
          <Button variant="outline" onClick={close}>
            {t("common.cancel")}
          </Button>
          <Button onClick={() => void save()}>{t("common.confirm")}</Button>
        </div>
      </fieldset>
    </Modal>
  );
}
