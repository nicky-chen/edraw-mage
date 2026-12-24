import { useLayoutEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { WorksheetPicker } from "@/components/WorksheetPicker";
import { readTableFile, saveTableFile, type TableSource } from "@/lib/tableFiles";
import { readTaskSheet, taskSheet } from "./taskSheet";
import { Button } from "@/components/ui/button";
import { Modal } from "@/components/ui/Modal";
import { useEditorActions } from "@/lib/editorActions";
import { createFileSink, fileStem } from "@/lib/export";
import type { ScheduleFile } from "@/lib/types/bindings/ScheduleFile";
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
  const [rollup, setRollup] = useState(false);
  const [date, setDate] = useState("");
  const picker = useRef<HTMLInputElement>(null);
  const [pending, setPending] = useState<{ file: string; schedule: ScheduleFile }>();
  const [book, setBook] = useState<TableSource>();
  const [format, setFormat] = useState<"json" | "csv" | "xlsx">("json");
  const [exportError, setExportError] = useState(false);
  const [fileError, setFileError] = useState(false);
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
  rows.sort((a, b) => (a.timing.row ?? 0) - (b.timing.row ?? 0));
  const saveSchedule = async () => {
    const untitled = t("task.plan");
    setExportError(false);
    setBusy(true);
    showError(false);
    try {
      const schedule: ScheduleFile = {
        version: 1,
        tasks: rows.map(({ id, task, timing }) => ({
          id,
          name: task.name,
          start: task.start,
          end: task.end,
          progress: task.progress,
          priority: task.priority,
          milestone: task.milestone,
          plan: timing.plan,
        })),
      };
      if (format !== "json") {
        await saveTableFile(
          format,
          taskSheet(schedule, format === "csv"),
          scene?.doc.title ?? "",
          untitled,
        );
        return;
      }
      const sink = createFileSink({ untitled, filterName: () => untitled });
      await sink.open({
        stem: fileStem(scene?.doc.title ?? "", untitled) + "-" + untitled,
        extension: "json",
        number: null,
        data: new TextEncoder().encode(JSON.stringify(schedule, null, 2)),
      });
    } catch {
      setExportError(true);
    } finally {
      setBusy(false);
    }
  };
  const read = async (file?: File | TableSource, index = 0) => {
    if (!file) return;
    setBusy(true);
    if (!("names" in file)) setBook(undefined);
    setPending(undefined);
    showError(false);
    setExportError(false);
    setFileError(false);
    try {
      if (!("names" in file) && /\.json$/i.test(file.name)) {
        if (file.size > 8 * 1024 * 1024) throw Error("schedule");
        const schedule: ScheduleFile = JSON.parse(await file.text());
        if (
          schedule?.version !== 1 ||
          !Array.isArray(schedule.tasks) ||
          !schedule.tasks.length ||
          schedule.tasks.length > 512 ||
          !schedule.tasks.every(
            (row) =>
              typeof row?.id === "string" &&
              typeof row.name === "string" &&
              typeof row.start === "string" &&
              typeof row.end === "string" &&
              Number.isInteger(row.progress) &&
              Number.isInteger(row.priority) &&
              typeof row.milestone === "boolean" &&
              typeof row.plan?.weekdays === "boolean" &&
              (row.plan.parent == null || typeof row.plan.parent === "string") &&
              [row.plan.predecessors, row.plan.holidays].every(
                (items) => Array.isArray(items) && items.every((s) => typeof s === "string"),
              ),
          )
        )
          throw Error("schedule");
        setPending({ file: file.name, schedule });
      } else {
        const input = await readTableFile(file, index, { rows: 513, cols: 11 });
        if ("book" in input) {
          setBook(input.book);
          return;
        }
        setPending({ file: input.name, schedule: readTaskSheet(input.values, input.date1904) });
        setBook(undefined);
      }
    } catch {
      setFileError(true);
    } finally {
      setBusy(false);
    }
  };
  const shown = columns.filter((c) => !hidden.includes(c));
  const save = async () => {
    if (busy) return;
    setBusy(true);
    try {
      if (
        await editTask(
          pending
            ? { kind: "import", schedule: pending.schedule }
            : rollup
              ? { kind: "rollup", plan }
              : { kind: "plan", plan, cascade },
        )
      ) {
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
        <div className="flex items-center flex-wrap gap-2">
          <input
            hidden
            ref={picker}
            type="file"
            accept=".json,.csv,.tsv,.xlsx,application/json"
            aria-label={t("task.importPlan")}
            onChange={(e) => {
              void read(e.currentTarget.files?.[0]);
              e.currentTarget.value = "";
            }}
          />
          <Button variant="outline" size="sm" onClick={() => picker.current?.click()}>
            {t("task.importPlan")}
          </Button>
          {!pending && !book && (
            <>
              <select
                aria-label={t("task.exportFormat")}
                className="h-7 rounded-sm border bg-background px-1"
                value={format}
                onChange={(e) => setFormat(e.target.value as typeof format)}
              >
                <option value="json">JSON</option>
                <option value="csv">CSV</option>
                <option value="xlsx">XLSX</option>
              </select>
              <Button
                variant="outline"
                size="sm"
                disabled={rows.length > 512}
                onClick={() => void saveSchedule()}
              >
                {t("task.exportPlan")}
              </Button>
              <label className="ml-auto flex items-center gap-2">
                {t("task.parent")}
                <select
                  className="h-7 w-44 rounded-sm border bg-background px-1"
                  value={plan.parent ?? ""}
                  onChange={(e) => setPlan({ ...plan, parent: e.target.value || undefined })}
                >
                  <option value="">{t("task.root")}</option>
                  {rows
                    .filter((r) => r.id !== id)
                    .map((r) => (
                      <option key={r.id} value={r.id}>
                        {r.timing.outline} {r.task.name}
                      </option>
                    ))}
                </select>
              </label>
            </>
          )}
        </div>
        {book && (
          <WorksheetPicker
            file={book.name}
            names={book.names}
            key={book.name}
            load={(i) => void read(book, i)}
            cancel={() => {
              setBook(undefined);
              setFileError(false);
            }}
          />
        )}
        {exportError && (
          <p role="alert" className="text-destructive">
            {t("task.exportError")}
          </p>
        )}
        {!pending && <p className="text-muted-foreground">{t("task.sheetHint")}</p>}
        {fileError && (
          <p role="alert" className="text-destructive">
            {t("task.fileError")}
          </p>
        )}
        {pending ? (
          <>
            <p className="break-all">
              {t("task.fileHint", { file: pending.file, count: pending.schedule.tasks.length })}
            </p>
            <div className="min-h-28 flex-1 overflow-auto border rounded-sm">
              <table className="w-full whitespace-nowrap text-left tabular-nums">
                <thead className="sticky top-0 bg-secondary">
                  <tr>
                    {["taskId", "name", "start", "end", "progress", "parent", "previous"].map(
                      (c) => (
                        <th key={c} className="px-2 py-2 font-medium">
                          {t("task." + c)}
                        </th>
                      ),
                    )}
                  </tr>
                </thead>
                <tbody>
                  {pending.schedule.tasks.map((row, i) => (
                    <tr key={i} className="border-t">
                      {[
                        row.id,
                        row.name,
                        row.start,
                        row.end,
                        row.progress + "%",
                        row.plan.parent ?? "",
                        row.plan.predecessors.join("; "),
                      ].map((value, col) => (
                        <td key={col} className="max-w-44 truncate px-2 py-2" title={value}>
                          {value}
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <Button
              size="sm"
              variant="outline"
              onClick={() => {
                setPending(undefined);
                showError(false);
              }}
            >
              {t("task.discardImport")}
            </Button>
          </>
        ) : (
          <>
            <div className="flex flex-wrap items-center gap-3 text-muted-foreground">
              {t("task.columns")}
              {columns.map((c) => (
                <label key={c} className="inline-flex items-center gap-1">
                  <input
                    type="checkbox"
                    checked={shown.includes(c)}
                    onChange={(e) =>
                      setHidden(
                        e.target.checked ? hidden.filter((name) => name !== c) : [...hidden, c],
                      )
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
                          <span className="mr-1 text-muted-foreground">{info.outline}</span>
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
              <input
                type="checkbox"
                disabled={rollup}
                checked={cascade}
                onChange={(e) => setCascade(e.target.checked)}
              />
              {t("task.cascade")}
            </label>
            <label className="inline-flex items-center gap-1">
              <input
                type="checkbox"
                disabled={cascade}
                checked={rollup}
                onChange={(e) => setRollup(e.target.checked)}
              />
              {t("task.rollup")}
            </label>
          </>
        )}
        <div className="flex items-center justify-end gap-2">
          {error && (
            <span role="alert" className="mr-auto text-destructive">
              {t("task.failed")}
            </span>
          )}
          <Button variant="outline" onClick={close}>
            {t("common.cancel")}
          </Button>
          <Button disabled={fileError || !!book} onClick={() => void save()}>
            {t("common.confirm")}
          </Button>
        </div>
      </fieldset>
    </Modal>
  );
}
