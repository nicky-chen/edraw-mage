import { useCallback, useState, useRef, useEffect, useMemo } from "react";
import { ChevronDown, ChevronUp } from "lucide-react";
import { useTranslation } from "react-i18next";
import { NumberField } from "@/components/ui/NumberField";
import type { TimelineSide } from "@/lib/types/bindings/TimelineSide";
import { Modal } from "@/components/ui/Modal";
import { Button } from "@/components/ui/button";
import { smartPreview } from "@/lib/ipc";
import type { PagePreview } from "@/lib/types/bindings/PagePreview";
import type { TimelineRole } from "@/lib/types/bindings/TimelineRole";
import { itemTransform } from "@/rendering/SvgScene";
import { PreviewPaper } from "@/rendering/PreviewPaper";
import type { TimelineData } from "@/lib/types/bindings/TimelineData";
import {
  dateSeries,
  swapEvents,
  intervals,
  pasteTimeline,
  timelineColumns,
  type Interval,
} from "./timelineDraft";

type PreviewResult = { draft: TimelineData; page: PagePreview | null; failed?: boolean };

function useTimelinePreview(draft: TimelineData) {
  const [result, setResult] = useState<PreviewResult>();
  useEffect(() => {
    let live = true;
    const timer = setTimeout(() => {
      void smartPreview({ kind: "timeline", data: draft })
        .then((page) => {
          if (live) setResult({ draft, page });
        })
        .catch(() => {
          if (live) setResult({ draft, page: null, failed: true });
        });
    }, 90);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [draft]);
  return result;
}

/** 每次只展示当前草稿的预览。等候排版时保留上帧，连续输入不会闪白。 */
function TimelinePreview({
  result,
  draft,
  active,
  focusField,
}: {
  result?: PreviewResult;
  draft: TimelineData;
  active: number;
  focusField: (index: number, column: TimelineRole) => void;
}) {
  const { t } = useTranslation();
  const [actual, setActual] = useState(false);
  const scroll = useRef<HTMLDivElement>(null);
  const page = result?.page;
  const row = draft.rows[active];
  const available = !!page;
  useEffect(() => {
    if (!actual || !available) return;
    scroll.current
      ?.querySelector(`[data-timeline-field="event"][data-index="${active}"]`)
      ?.scrollIntoView?.({
        block: "center",
        inline: "center",
      });
  }, [actual, active, available]);
  return (
    <section
      className="space-y-1"
      aria-label={t("timeline.preview")}
      aria-busy={result?.draft !== draft}
    >
      <div className="flex items-center gap-3 text-xs">
        <strong className="shrink-0 font-medium">{t("timeline.preview")}</strong>
        <span className="min-w-0 flex-1 truncate text-muted-foreground">
          {active + 1} / {draft.rows.length} · {row.date}　{row.event}
        </span>
        <Button
          variant="ghost"
          size="sm"
          disabled={!page}
          aria-pressed={actual}
          onClick={() => setActual(!actual)}
        >
          {t(actual ? "timeline.fit" : "timeline.detail")}
        </Button>
      </div>
      <div ref={scroll} className="flex h-48 overflow-auto rounded-md border bg-muted">
        {page ? (
          <div
            className="m-auto flex shrink-0 items-center justify-center"
            style={
              actual
                ? { width: page.width, height: page.height }
                : { width: "100%", height: "100%" }
            }
          >
            <PreviewPaper page={page}>
              {page.items.map((item) => {
                const field = item.timeline_field;
                if (!field || field.role === "axis" || field.role === "leader") return null;
                const column =
                  field.role === "date" || field.role === "note" ? field.role : "event";
                const selected = field.index === active && field.role === "event";
                return (
                  <rect
                    key={item.id}
                    data-timeline-field={field.role}
                    data-index={field.index}
                    transform={itemTransform(item, false)}
                    width={item.width}
                    height={item.height}
                    vectorEffect="non-scaling-stroke"
                    className={
                      "pointer-events-auto cursor-pointer fill-transparent hover:fill-primary/10 hover:stroke-primary" +
                      (selected ? " stroke-primary" : "")
                    }
                    onClick={() => focusField(field.index, column)}
                  >
                    <title>
                      {t(`timeline.${column}`)} {field.index + 1}
                    </title>
                  </rect>
                );
              })}
            </PreviewPaper>
          </div>
        ) : (
          result && (
            <span className="m-auto text-xs text-destructive" role="alert">
              {t(
                result.failed
                  ? draft.layout
                    ? "timeline.collision"
                    : "timeline.failure"
                  : "timeline.selectionChanged",
              )}
            </span>
          )
        )}
      </div>
    </section>
  );
}

export function TimelineEditor({
  data,
  role,
  apply,
  close,
}: {
  data: TimelineData;
  role?: TimelineRole;
  apply: (data: TimelineData) => Promise<boolean>;
  close: () => void;
}) {
  const { t } = useTranslation();
  const [rows, setRows] = useState(data.rows);
  const [active, setActive] = useState(data.focus_row ?? 0);
  const [layout, setLayout] = useState(data.layout);
  const draft = useMemo(
    () => ({ ...data, rows, ...(layout ? { layout } : {}) }),
    [data, rows, layout],
  );
  const result = useTimelinePreview(draft);
  const [start, setStart] = useState(/^\d{4}-\d{2}-\d{2}$/.test(rows[0].date) ? rows[0].date : "");
  const [interval, setInterval] = useState<Interval>("month");
  const [failed, setFailed] = useState(false);
  const [pending, setPending] = useState(false);
  const change = (draft: typeof rows | null) => {
    setFailed(!draft);
    if (draft) setRows(draft);
  };
  const save = async () => {
    if (pending) return;
    setPending(true);
    if (await apply(draft)) close();
    else {
      setPending(false);
      setFailed(true);
    }
  };
  const table = useRef<HTMLTableSectionElement>(null);
  const focusField = useCallback((index: number, column: TimelineRole = "event") => {
    const row = table.current?.rows[index];
    const field =
      row?.querySelector<HTMLInputElement>(`input[data-field="${column}"]`) ??
      row?.querySelector<HTMLInputElement>('input[data-field="event"]');
    field?.scrollIntoView?.({ block: "nearest" });
    field?.focus({ preventScroll: true });
  }, []);
  useEffect(() => {
    if (data.focus_row !== undefined) focusField(data.focus_row, role);
  }, [data.focus_row, role, focusField]);
  const cols = timelineColumns.filter((key) => rows.some((r) => r[key] !== null));
  const input = "h-8 rounded-sm border bg-background px-2 text-menu focus:border-primary";
  return (
    <Modal title={t("timeline.edit")} onClose={close} className="max-h-full max-w-full w-dialog-w">
      <div className="min-h-0 overflow-auto space-y-4 p-5 text-menu">
        <div className="flex flex-wrap items-center gap-2">
          <label className="flex items-center gap-2">
            {t("timeline.start")}
            <input
              type="date"
              className={input}
              value={start}
              onChange={(e) => setStart(e.target.value)}
            />
          </label>
          <select
            className={input}
            aria-label={t("timeline.interval")}
            value={interval}
            onChange={(e) => setInterval(e.target.value as Interval)}
          >
            {intervals.map((id) => (
              <option value={id} key={id}>
                {t(`timeline.${id}`)}
              </option>
            ))}
          </select>
          <Button
            variant="outline"
            size="sm"
            disabled={!start}
            onClick={() => change(dateSeries(start, interval, rows))}
          >
            {t("timeline.generate")}
          </Button>
        </div>
        {layout && (
          <div className="flex flex-wrap items-center gap-x-4 gap-y-2 border-t border-border pt-3">
            <label className="flex items-center gap-2">
              {t("timeline.side")}
              <select
                className={input}
                value={layout.side}
                onChange={(e) => setLayout({ ...layout, side: e.target.value as TimelineSide })}
              >
                <option value="keep">{t("timeline.keep")}</option>
                <option value="alternate">{t("timeline.alternate")}</option>
                <option value="before">
                  {t(layout.vertical ? "timeline.leftSide" : "timeline.above")}
                </option>
                <option value="after">
                  {t(layout.vertical ? "timeline.rightSide" : "timeline.below")}
                </option>
              </select>
            </label>
            <NumberField
              label={t("timeline.spacing")}
              value={layout.spacing}
              min={1}
              max={4096}
              suffix="pt"
              step={4}
              onCommit={(spacing) => setLayout((current) => current && { ...current, spacing })}
            />
            <NumberField
              label={t("timeline.weight")}
              value={layout.weight}
              min={0.25}
              max={64}
              suffix="pt"
              step={0.5}
              onCommit={(weight) => setLayout((current) => current && { ...current, weight })}
            />
            <Button variant="ghost" size="sm" onClick={() => setLayout(data.layout)}>
              {t("timeline.resetLayout")}
            </Button>
          </div>
        )}
        <TimelinePreview result={result} draft={draft} active={active} focusField={focusField} />
        <div className="max-h-64 overflow-auto scroll-pt-8">
          <table className="w-full text-left">
            <thead className="sticky top-0 bg-background">
              <tr>
                <th className="w-16 px-1 font-medium">{t("timeline.order")}</th>
                {cols.map((key) => (
                  <th className="p-1 font-medium" key={key}>
                    {t(`timeline.${key}`)}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody ref={table}>
              {rows.map((row, i) => (
                <tr
                  key={i}
                  onFocus={() => setActive(i)}
                  className={active === i ? "bg-accent" : undefined}
                  aria-current={active === i ? "true" : undefined}
                  title={active === i ? t("interaction.focus") : undefined}
                >
                  <td className="whitespace-nowrap">
                    {([-1, 1] as const).map((step) => {
                      const label = t(step === -1 ? "timeline.up" : "timeline.down", { n: i + 1 });
                      const Icon = step === -1 ? ChevronUp : ChevronDown;
                      const other = rows[i + step];
                      return (
                        <button
                          type="button"
                          key={step}
                          title={label}
                          aria-label={label}
                          className="inline-flex h-7 w-7 items-center justify-center rounded hover:bg-menu-hover disabled:text-disabled"
                          disabled={
                            pending ||
                            !other ||
                            (other.note === null && !!row.note) ||
                            (row.note === null && !!other.note)
                          }
                          onClick={() => {
                            const swapped = swapEvents(rows, i, step);
                            change(swapped);
                            if (swapped) focusField(i + step);
                          }}
                        >
                          <Icon size={15} />
                        </button>
                      );
                    })}
                  </td>
                  {cols.map((key, j) => (
                    <td key={key} className="p-1">
                      {row[key] !== null && (
                        <input
                          data-field={key}
                          disabled={pending}
                          aria-label={t(`timeline.${key}`) + " " + (i + 1)}
                          className={input + " w-full min-w-0 scroll-mt-8"}
                          value={row[key]}
                          maxLength={256}
                          onChange={(e) =>
                            change(
                              rows.map((r, index) =>
                                index === i ? { ...r, [key]: e.target.value } : r,
                              ),
                            )
                          }
                          onPaste={(e) => {
                            const value = e.clipboardData.getData("text/plain");
                            if (!/[\r\n\t]/.test(value)) return;
                            e.preventDefault();
                            change(pasteTimeline(rows, i, j, value));
                          }}
                        />
                      )}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <p className="text-xs text-muted-foreground">{t("timeline.help")}</p>
        {failed && (
          <p role="alert" className="text-destructive">
            {t("timeline.failure")}
          </p>
        )}
      </div>
      <div className="flex justify-end gap-2 border-t p-3">
        <Button variant="outline" onClick={close}>
          {t("common.cancel")}
        </Button>
        <Button
          disabled={pending || result?.draft !== draft || !result.page}
          onClick={() => void save()}
        >
          {t("common.confirm")}
        </Button>
      </div>
    </Modal>
  );
}
