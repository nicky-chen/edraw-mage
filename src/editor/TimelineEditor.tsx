import { useState,useRef,useEffect } from "react";
import { ChevronDown, ChevronUp } from "lucide-react";
import { useTranslation } from "react-i18next";
import { Modal } from "@/components/ui/Modal";
import { Button } from "@/components/ui/button";
import type { TimelineData } from "@/lib/types/bindings/TimelineData";
import {
  dateSeries,
  swapEvents,
  intervals,
  pasteTimeline,
  timelineColumns,
  type Interval,
} from "./timelineDraft";

export function TimelineEditor({
  data,
  apply,
  close,
}: {
  data: TimelineData;
  apply: (data: TimelineData) => Promise<boolean>;
  close: () => void;
}) {
  const { t } = useTranslation();
  const [rows, setRows] = useState(data.rows);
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
    if (await apply({ ...data, rows })) close();
    else {
      setPending(false);
      setFailed(true);
    }
  };
  const focus=useRef<HTMLTableRowElement>(null)
  useEffect(()=>{
    if(data.focus_row===undefined)return
    focus.current?.scrollIntoView?.({block:"nearest"})
    focus.current?.querySelector("input")?.focus({preventScroll:true})
  },[data.focus_row])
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
        <table className="w-full text-left">
          <thead>
            <tr>
              <th className="w-16 px-1 font-medium">{t("timeline.order")}</th>
              {cols.map((key) => (
                <th className="p-1 font-medium" key={key}>
                  {t(`timeline.${key}`)}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((row, i) => (
              <tr key={i} ref={data.focus_row===i?focus:null} className={data.focus_row===i?"bg-accent":undefined} aria-current={data.focus_row===i?"true":undefined} title={data.focus_row===i?t("interaction.focus"):undefined}>
                <td className="whitespace-nowrap">
                  {([-1, 1] as const).map(step => {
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
                        disabled={pending || !other || (other.note === null && !!row.note) || (row.note === null && !!other.note)}
                        onClick={() => change(swapEvents(rows, i, step))}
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
                        aria-label={t(`timeline.${key}`) + " " + (i + 1)}
                        className={input + " w-full min-w-0"}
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
        <Button disabled={pending} onClick={() => void save()}>
          {t("common.confirm")}
        </Button>
      </div>
    </Modal>
  );
}
