import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import { Modal } from "@/components/ui/Modal";
import { chartFromSheet, isRadar, isSingle, type ChartSpec } from "@/lib/chartSpec";
import { readTableText } from "@/lib/parseCardRows";

export function ChartGrid({
  spec,
  initial,
  finish,
}: {
  spec: ChartSpec;
  initial: string[][];
  finish: (next?: ChartSpec) => void;
}) {
  const { t } = useTranslation();
  const [cells, set] = useState(initial);
  const [overflow, warn] = useState(false);
  const limit = spec.kind === "gauge" ? 7 : 101;
  const min = isRadar(spec.kind) ? 4 : spec.kind === "gauge" ? 2 : 3;
  const width = cells[0].length;
  const columns = isSingle(spec.kind) ? 2 : 9;
  const next = chartFromSheet(spec, cells);
  function write(row: number, col: number, block: string[][] | null) {
    if (!block || row + block.length > limit || col + block[0].length > columns) {
      warn(true);
      return;
    }
    const w = Math.max(width, col + block[0].length);
    const h = Math.max(cells.length, row + block.length);
    change(
      Array.from({ length: h }, (_, r) =>
        Array.from({ length: w }, (_, c) => block[r - row]?.[c - col] ?? cells[r]?.[c] ?? ""),
      ),
    );
  }
  function change(data: string[][]) {
    warn(false);
    set(data);
  }
  return (
    <Modal
      title={t("chartEdit.sheet")}
      onClose={() => finish()}
      className="h-dialog-h w-dialog-w max-h-full max-w-full text-menu"
    >
      <div className="flex flex-wrap gap-2 p-3">
        <Button
          size="sm"
          variant="outline"
          disabled={cells.length >= limit}
          onClick={() =>
            change([...cells, [String(cells.length), ...Array<string>(width - 1).fill("0")]])
          }
        >
          {t("chartEdit.addCategory")}
        </Button>
        <Button
          size="sm"
          variant="outline"
          disabled={cells.length <= min}
          onClick={() => change(cells.slice(0, -1))}
        >
          {t("chartEdit.dropCategory")}
        </Button>
        {!isSingle(spec.kind) && (
          <>
            <Button
              size="sm"
              variant="outline"
              disabled={width >= columns}
              onClick={() =>
                change(
                  cells.map((row, r) => [
                    ...row,
                    r === 0 ? t("chartEdit.name", { index: width }) : "0",
                  ]),
                )
              }
            >
              {t("chartEdit.addSeries")}
            </Button>
            <Button
              size="sm"
              variant="outline"
              disabled={width <= 2}
              onClick={() => change(cells.map((row) => row.slice(0, -1)))}
            >
              {t("chartEdit.dropSeries")}
            </Button>
          </>
        )}
      </div>
      <div className="mx-3 min-h-0 flex-1 overflow-auto rounded-md border">
        <table className="w-full border-separate border-spacing-0 text-left tabular-nums">
          <tbody>
            {cells.map((row, r) => (
              <tr key={r}>
                {row.map((value, c) => {
                  const Cell = r === 0 || c === 0 ? "th" : "td";
                  return (
                    <Cell
                      key={c}
                      className={
                        r === 0
                          ? "sticky top-0 z-10 bg-secondary"
                          : c === 0
                            ? "sticky left-0 bg-secondary"
                            : "bg-background"
                      }
                    >
                      {r === 0 && c === 0 ? (
                        <span className="px-2">{value}</span>
                      ) : (
                        <input
                          aria-label={t("chartEdit.cell", { row: r + 1, col: c + 1 })}
                          className="h-8 w-full min-w-28 border-b border-r bg-transparent px-2 outline-none focus:ring-2 focus:ring-inset focus:ring-primary"
                          value={value}
                          onChange={(event) => write(r, c, [[event.currentTarget.value]])}
                          onPaste={(event) => {
                            const text = event.clipboardData.getData("text/plain");
                            if (!/[\t\r\n]/.test(text)) return;
                            event.preventDefault();
                            write(r, c, readTableText(text, "\t", { rows: limit, cols: columns }));
                          }}
                        />
                      )}
                    </Cell>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div className="flex items-center justify-end gap-2 p-3">
        {(overflow || !next) && (
          <p role="alert" className="mr-auto text-xs text-destructive">
            {t(
              overflow
                ? "chartEdit.pasteError"
                : spec.kind === "gauge"
                  ? "chartEdit.gaugeHint"
                  : "chartEdit.invalid",
            )}
          </p>
        )}
        <Button size="sm" variant="outline" onClick={() => finish()}>
          {t("common.cancel")}
        </Button>
        <Button size="sm" disabled={!next || overflow} onClick={() => next && finish(next)}>
          {t("common.apply")}
        </Button>
      </div>
    </Modal>
  );
}
