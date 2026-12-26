import { useLayoutEffect, useRef, useState, type KeyboardEvent } from "react";
import {
  ArrowDown,
  ArrowLeft,
  ArrowRight,
  ArrowUp,
  Plus,
  Redo2,
  RotateCcw,
  Trash2,
  Undo2,
} from "lucide-react";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import { Modal } from "@/components/ui/Modal";
import { chartColor, isSingle, type ChartSpec } from "@/lib/chartSpec";
import {
  editGrid,
  gridActions,
  gridLimits,
  gridResult,
  resetGrid,
  setGridColor,
  writeGrid,
  type CellAddress,
  type GridDraft,
  type GridAction,
} from "@/lib/chartGridDraft";
import { readTableText } from "@/lib/parseCardRows";
import { cn } from "@/lib/utils";

const groups = [
  [
    ["addCategory", Plus],
    ["categoryUp", ArrowUp],
    ["categoryDown", ArrowDown],
    ["dropCategory", Trash2],
  ],
  [
    ["addSeries", Plus],
    ["seriesLeft", ArrowLeft],
    ["seriesRight", ArrowRight],
    ["dropSeries", Trash2],
  ],
] as const;
type Snapshot = { draft: GridDraft; at: CellAddress };
const limit = 50;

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
  const [draft, setDraft] = useState<GridDraft>({ spec, cells: initial });
  const [at, focus] = useState<CellAddress>({
    row: initial.length - 1,
    col: initial[0].length - 1,
  });
  const [past, back] = useState<Snapshot[]>([]);
  const [future, forward] = useState<Snapshot[]>([]);
  const [overflow, warn] = useState(false);
  const table = useRef<HTMLTableElement>(null);
  const pending = useRef<CellAddress>();
  const { cells } = draft;
  const single = isSingle(spec.kind);
  const enabled = gridActions(draft, at);
  const next = gridResult(draft);
  const seriesName = (index: number) => t("chartEdit.name", { index });

  function visit({ row, col }: CellAddress) {
    const input =
      table.current?.rows[row]?.cells[col]?.querySelector<HTMLInputElement>('input[type="text"]');
    input?.focus();
    input?.select();
  }
  useLayoutEffect(() => {
    if (pending.current) visit(pending.current);
    pending.current = undefined;
  });

  function restore({ draft, at }: Snapshot, moveFocus = true) {
    warn(false);
    setDraft(draft);
    focus(at);
    pending.current = moveFocus ? at : undefined;
  }
  function change(updated: GridDraft | null, target?: CellAddress) {
    if (!updated) return warn(true);
    back([...past.slice(1 - limit), { draft, at }]);
    forward([]);
    restore({ draft: updated, at: target ?? at }, !!target);
  }
  function history(redo: boolean) {
    const entry = (redo ? future : past).at(-1);
    if (!entry) return;
    back(redo ? [...past, { draft, at }] : past.slice(0, -1));
    forward(redo ? future.slice(0, -1) : [...future, { draft, at }]);
    restore(entry);
  }
  function edit(action: GridAction) {
    const updated = editGrid(draft, at, action, seriesName);
    if (updated) change(updated.draft, updated.focus);
  }
  function key(event: KeyboardEvent) {
    if (event.nativeEvent.isComposing || event.keyCode === 229 || event.altKey) return;
    if (event.metaKey || event.ctrlKey) {
      const letter = event.key.toLowerCase();
      if (letter !== "z" && letter !== "y") return;
      event.preventDefault();
      event.stopPropagation();
      history(letter === "y" || event.shiftKey);
      return;
    }
    if (!(event.target instanceof HTMLInputElement) || event.target.type !== "text") return;
    if (!["Enter", "ArrowDown", "ArrowUp"].includes(event.key)) return;
    event.preventDefault();
    event.stopPropagation();
    const delta = event.key === "ArrowUp" || (event.key === "Enter" && event.shiftKey) ? -1 : 1;
    visit({ ...at, row: at.row + delta });
  }

  return (
    <Modal
      title={t("chartEdit.sheet")}
      onClose={() => finish()}
      className="h-dialog-h w-dialog-w max-h-full max-w-full text-menu"
    >
      <div className="flex min-h-0 flex-1 flex-col" onKeyDown={key}>
        <div className="flex flex-wrap items-center gap-1 p-2">
          {groups.map((actions, i) =>
            single && i === 1 ? null : (
              <div key={i} className="flex items-center border-r pr-1">
                {actions.map(([action, Icon]) => {
                  const label = t(`chartEdit.${action}`);
                  const add = action === "addCategory" || action === "addSeries";
                  return (
                    <Button
                      key={action}
                      size={add ? "sm" : "icon"}
                      variant={add ? "outline" : "ghost"}
                      aria-label={label}
                      title={label}
                      disabled={!enabled[action]}
                      onClick={() => edit(action)}
                    >
                      <Icon size={15} />
                      {add && label}
                    </Button>
                  );
                })}
              </div>
            ),
          )}
          <div className="ml-auto flex items-center">
            <Button
              size="icon"
              variant="ghost"
              title={t("qat.undo")}
              aria-label={t("qat.undo")}
              disabled={!past.length}
              onClick={() => history(false)}
            >
              <Undo2 size={15} />
            </Button>
            <Button
              size="icon"
              variant="ghost"
              title={t("qat.redo")}
              aria-label={t("qat.redo")}
              disabled={!future.length}
              onClick={() => history(true)}
            >
              <Redo2 size={15} />
            </Button>
            <Button
              size="sm"
              variant="ghost"
              onClick={() => change(resetGrid(draft, seriesName), { row: 1, col: 1 })}
            >
              <RotateCcw size={14} />
              {t("chartEdit.sampleData")}
            </Button>
          </div>
        </div>
        <p className="px-3 pb-2 text-xs text-muted-foreground">{t("chartEdit.gridHint")}</p>
        <div className="mx-3 min-h-0 flex-1 overflow-auto rounded-md border">
          <table
            ref={table}
            className="w-full border-separate border-spacing-0 text-left tabular-nums"
          >
            <tbody>
              {cells.map((row, r) => (
                <tr key={r}>
                  {row.map((value, c) => {
                    const Cell = r === 0 || c === 0 ? "th" : "td";
                    const header = r === 0 || c === 0;
                    const active = r === at.row && c === at.col;
                    const tint = header && (r === 0 ? c === at.col : r === at.row);
                    const index = (single ? r : c) - 1;
                    const address = { row: r, col: c };
                    return (
                      <Cell
                        key={c}
                        className={cn(
                          header ? "bg-secondary" : "bg-background",
                          r === 0 && "sticky top-0 z-10",
                          c === 0 && "sticky left-0",
                          r === 0 && c === 0 && "z-20",
                          (active || tint) && "bg-accent text-primary",
                        )}
                      >
                        {r === 0 && c === 0 ? (
                          <span className="whitespace-nowrap px-2">{value}</span>
                        ) : (
                          <div className="flex items-center border-b border-r">
                            {header && index >= 0 && (
                              <input
                                type="color"
                                className="ml-1 size-5 shrink-0 cursor-pointer"
                                aria-label={
                                  t(single ? "chartEdit.categoryColor" : "chartEdit.color") +
                                  " " +
                                  (index + 1)
                                }
                                value={chartColor(draft.spec, index)}
                                onFocus={() => focus(address)}
                                onChange={(event) =>
                                  change({
                                    ...draft,
                                    spec: setGridColor(draft.spec, index, event.target.value),
                                  })
                                }
                              />
                            )}
                            <input
                              type="text"
                              aria-label={t("chartEdit.cell", { row: r + 1, col: c + 1 })}
                              className="h-8 min-w-28 w-full scroll-mt-10 bg-transparent px-2 outline-none focus:ring-2 focus:ring-inset focus:ring-primary"
                              value={value}
                              onFocus={() => focus(address)}
                              onChange={(event) =>
                                change(writeGrid(draft, address, [[event.currentTarget.value]]))
                              }
                              onPaste={(event) => {
                                const text = event.clipboardData.getData("text/plain");
                                if (!/[\t\r\n]/.test(text)) return;
                                event.preventDefault();
                                change(
                                  writeGrid(
                                    draft,
                                    address,
                                    readTableText(text, "\t", gridLimits(spec)),
                                  ),
                                );
                              }}
                            />
                          </div>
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
      </div>
    </Modal>
  );
}
