import { useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useTranslation } from "react-i18next";
import { ArrowDownToLine, FileUp, Table2 } from "lucide-react";
import { Modal } from "@/components/ui/Modal";
import { Button } from "@/components/ui/button";
import { NumberField } from "@/components/ui/NumberField";
import type { SceneDto } from "@/lib/types/bindings/SceneDto";
import type { TableAction } from "@/lib/types/bindings/TableAction";

import type { TableAggregate } from "@/lib/types/bindings/TableAggregate";
import { useStructurePreview } from "./StructureTools";
import { TableStyles } from "./TableStyles";
import { DEFAULT_TABLE_FILL } from "@/lib/colorBand";
import { WorksheetPicker } from "@/components/WorksheetPicker";
import { readTableFile, saveTableFile, type TableSource } from "@/lib/tableFiles";

const address = (row: number, col: number) => String.fromCharCode(65 + col) + (row + 1);
const rangeLabel = (row: number, col: number, bottom: number, right: number) =>
  address(row, col) + (row === bottom && col === right ? "" : ":" + address(bottom, right));

interface Props {
  scene: SceneDto;
  group: string;
  edit: (action: TableAction) => Promise<SceneDto | null>;
  select: (ids: string[]) => Promise<SceneDto | null>;
}

export function TableTools({ scene, group, edit, select }: Props) {
  const { t } = useTranslation();
  const {hint}=useStructurePreview();
  const [styling, setStyling] = useState(false);
  const [color, setColor] = useState(DEFAULT_TABLE_FILL);
  const [open, setOpen] = useState(false);
  const [anchor, setAnchor] = useState("");
  const [extent, setExtent] = useState("");
  const [text, setText] = useState("");
  const [error, setError] = useState("");
  const [preview, setPreview] = useState<{ name: string; values: string[][] } | null>(null);
  const [scope, setScope] = useState("all");
  const [operation, setOperation] = useState<TableAggregate>("sum");
  const fileInput = useRef<HTMLInputElement>(null);
  const grid = useRef<HTMLDivElement>(null);
  const [busy, setBusy] = useState(false);
  const [book, setBook] = useState<TableSource | null>(null);
  const selection = scene.selection?.ids ?? [];
  if (scene.gesture_token || !selection.length) return null;
  const cells = scene.items.flatMap((item) =>
    item.group_id === group && item.table_cell
      ? [
          {
            ...item.table_cell,
            id: item.id,
            value: item.raw_text,
            item,
            locked: item.locked,
            rotation: item.rotation,
          },
        ]
      : [],
  );
  if (
    !cells.length ||
    cells.some((c) => c.locked || c.rotation !== cells[0].rotation) ||
    !selection.every((id) => cells.some((c) => c.id === id))
  )
    return null;
  const active =
    cells.find((c) => c.id === anchor) ?? cells.find((c) => !c.row && !c.col) ?? cells[0];
  const end = cells.find((c) => c.id === extent) ?? active;
  const rows = Math.max(...cells.map((c) => c.row + c.heights.length));
  const cols = Math.max(...cells.map((c) => c.col + c.widths.length));
  const row = Math.min(active.row, end.row),
    col = Math.min(active.col, end.col);
  const bottom = Math.max(active.row + active.heights.length, end.row + end.heights.length) - 1;
  const right = Math.max(active.col + active.widths.length, end.col + end.widths.length) - 1;
  const chosen = cells.filter(
    (c) =>
      c.row <= bottom &&
      c.col <= right &&
      c.row + c.heights.length > row &&
      c.col + c.widths.length > col,
  );
  const complete = chosen.every(
    (c) =>
      c.row >= row &&
      c.col >= col &&
      c.row + c.heights.length <= bottom + 1 &&
      c.col + c.widths.length <= right + 1,
  );
  const at = (r: number, k: number) =>
    cells.find(
      (c) =>
        c.row <= r && c.col <= k && c.row + c.heights.length > r && c.col + c.widths.length > k,
    );
  const pick = (id: string, extend: boolean) => {
    setError("");
    if (extend) setExtent(id);
    else {
      setAnchor(id);
      setExtent("");
    }
  };
  const loadFile = async (file: File | TableSource, index = 0) => {
    setBusy(true);
    setError("");
    try {
      if (!("names" in file)) setBook(null);
      const result = await readTableFile(file, index);
      if ("book" in result) {
        setBook(result.book);
        return;
      }
      const { name, values } = result;
      if (row + values.length > 20 || col + values[0].length > 20) setError(t("table.conflict"));
      else {
        setBook(null);
        setPreview({ name, values });
      }
    } catch {
      setError(t("table.badFile"));
    } finally {
      setBusy(false);
    }
  };
  const saveFile = async (extension: "csv" | "xlsx") => {
    const partial = scope === "range";
    const startRow = partial ? row : 0,
      startCol = partial ? col : 0;
    const values = Array.from({ length: partial ? bottom - row + 1 : rows }, () =>
      Array<string>(partial ? right - col + 1 : cols).fill(""),
    );
    for (const c of partial ? chosen : cells)
      values[c.row - startRow][c.col - startCol] = c.value ?? "";
    setBusy(true);
    setError("");
    try {
      await saveTableFile(extension, values, scene.doc.title, t("table.sheet"));
    } catch {
      setError(t("table.exportFailed"));
    } finally {
      setBusy(false);
    }
  };
  const run = async (action: TableAction) => {
    if (busy) return;
    setBusy(true);
    try {
      const result = await edit(action);
      setError(result ? "" : t(action.kind === "aggregate" ? "table.noNumbers" : "table.conflict"));
      if (result) {
        if (action.kind === "write" || action.kind === "delete") {
          const cellAt = (r: number, k: number) =>
            result.items.find(
              (i) =>
                i.group_id === group &&
                i.table_cell &&
                i.table_cell.row <= r &&
                i.table_cell.col <= k &&
                i.table_cell.row + i.table_cell.heights.length > r &&
                i.table_cell.col + i.table_cell.widths.length > k,
            )?.id ?? "";
          if (action.kind === "write") {
            setPreview(null);
            setAnchor(cellAt(action.row, action.col));
            setExtent(
              cellAt(action.row + action.values.length - 1, action.col + action.values[0].length - 1),
            );
          } else {
            const nextRow = !action.column && bottom === rows - 1 ? row - 1 : row;
            const nextCol = action.column && right === cols - 1 ? col - 1 : col;
            setAnchor(cellAt(nextRow, nextCol));
            setExtent("");
          }
        } else if (action.kind !== "distribute" && action.kind !== "format" && action.kind !== "size") {
          setExtent("");
        }
        if (action.kind === "paste") setText("");
        if (action.kind === "merge") {
          setAnchor(chosen.find((c) => c.row === row && c.col === col)?.id ?? "");
        }
      }
    } finally {
      setBusy(false);
    }
  };
  const close = () => {
    if (busy) return;
    if (book) {
      setBook(null);
      setError("");
    } else if (preview) {
      setPreview(null);
      setError("");
    } else setOpen(false);
  };
  if (!open) {
    const cell=selection.length===1?cells.find(c=>c.id===selection[0]):undefined;
    return (
      <div role="toolbar" aria-label={t("table.edit")} className="absolute inset-x-1 top-7 z-10 mx-auto flex w-fit max-w-full flex-wrap items-center gap-1 rounded-md border bg-background p-1">
      <Button
        variant="outline"
        size="sm"

        onClick={() => {
          setOpen(true);
          setStyling(false);
          const selected = cells.filter((c) => selection.includes(c.id));
          // 只恢复完整矩形，离散多选不能误将其间的未选格作为写入目标。
          const top = Math.min(...selected.map((c) => c.row)),
            left = Math.min(...selected.map((c) => c.col));
          const last = Math.max(...selected.map((c) => c.row + c.heights.length)) - 1;
          const far = Math.max(...selected.map((c) => c.col + c.widths.length)) - 1;
          const rectangular =
            selected.length < cells.length &&
            selected.reduce((sum, c) => sum + c.widths.length * c.heights.length, 0) ===
              (last - top + 1) * (far - left + 1);
          setAnchor(
            rectangular
              ? (at(top, left)?.id ?? "")
              : selection.length === cells.length
                ? ""
                : selection[0],
          );
          setExtent(rectangular ? (at(last, far)?.id ?? "") : "");
          setScope(rectangular ? "range" : "all");
          setError("");
        }}
      >
        <Table2 size={15} />
        {t("table.edit")}
      </Button>
      {cell&&[false,true].map(column=><Button key={String(column)} size="sm" variant="ghost"
        {...hint({kind:"insert_cell",group,column,index:column?cell.col+cell.widths.length:cell.row+cell.heights.length})}
        disabled={busy||(column?cols:rows)>=20}
        onClick={()=>void run({kind:"insert",column,index:column?cell.col+cell.widths.length:cell.row+cell.heights.length})}>
        {t(column?"table.right":"table.below")}</Button>)}
      {error&&<span role="alert" className="text-xs">{error}</span>}
      </div>
    );
  }
  const controls = (column: boolean) => {
    const parts = column ? active.widths : active.heights;
    const count = column ? cols : rows;
    const start = column ? col : row,
      end = column ? right : bottom;
    const label = t(column ? "table.width" : "table.height");
    const mixed = chosen.some(cell => {
      const offset = column ? cell.col : cell.row;
      return (column ? cell.widths : cell.heights).some((v, i) =>
        offset + i >= start && offset + i <= end && Math.abs(v - parts[0]) > 0.001);
    });
    const size = (value: number) => {
      if (mixed || Math.abs(parts[0] - value) > 0.001) {
        void run({ kind: "size", column, index: start, end, value });
      }
    };
    return (
      <div className="flex flex-wrap items-center gap-2" key={String(column)}>
        <Button
          size="sm"
          variant="outline"
          disabled={count >= 20}
          onClick={() => void run({ kind: "insert", column, index: start })}
        >
          {t(column ? "table.left" : "table.above")}
        </Button>
        <Button
          size="sm"
          variant="outline"
          disabled={count >= 20}
          onClick={() => void run({ kind: "insert", column, index: end + 1 })}
        >
          {t(column ? "table.right" : "table.below")}
        </Button>
        <Button
          size="sm"
          variant="ghost"
          disabled={end - start + 1 === count}
          onClick={() => void run({ kind: "delete", column, index: start, end })}
        >
          {t(column ? "table.deleteColumn" : "table.deleteRow")}
        </Button>
        <Button
          size="sm"
          variant="outline"
          disabled={start === end}
          onClick={() => void run({ kind: "distribute", column, start, end })}
        >
          {t(column ? "table.equalWidth" : "table.equalHeight")}
        </Button>
        <NumberField
          label={label}
          value={parts[0]}
          mixed={mixed}
          min={4}
          max={4096}
          onCommit={size}
          suffix="pt"
        />
        <input
          type="range"
          aria-label={label}
          className="min-w-0 flex-1 accent-primary"
          key={[active.id, start, end, parts[0]].join(":")}
          min={4}
          max={Math.max(column ? 400 : 200, Math.ceil(parts[0]))}
          defaultValue={parts[0]}
          onPointerUp={(e) => size(e.currentTarget.valueAsNumber)}
          onKeyUp={(e) => {
            if (["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown", "Home", "End", "PageUp", "PageDown"].includes(e.key)) {
              size(e.currentTarget.valueAsNumber);
            }
          }}
        />
      </div>
    );
  };
  const selectRange = (firstRow: number, firstCol: number, lastRow: number, lastCol: number) => {
    setError("");
    setAnchor(at(firstRow, firstCol)?.id ?? "");
    setExtent(at(lastRow, lastCol)?.id ?? "");
  };
  return createPortal(
    <Modal
      title={t("table.edit")}
      onClose={close}
      className="h-dialog-h max-h-full w-dialog-w max-w-full"
    >
      <fieldset
        disabled={busy}
        className="flex min-h-0 min-w-0 flex-1 flex-col gap-2 overflow-auto p-4 text-xs"
      >
        {preview ? (
          <>
            <div className="flex items-center justify-between gap-2">
              <strong className="truncate">{preview.name}</strong>
              <span className="shrink-0 text-primary">
                {t("table.destination", {
                  target: rangeLabel(
                    row,
                    col,
                    row + preview.values.length - 1,
                    col + preview.values[0].length - 1,
                  ),
                  rows: preview.values.length,
                  cols: preview.values[0].length,
                })}
              </span>
            </div>
            <div className="min-h-24 flex-1 overflow-auto rounded-md border">
              <table className="min-w-full border-collapse text-left">
                <thead className="sticky top-0 bg-secondary">
                  <tr>
                    <th />
                    {preview.values[0].map((_, j) => (
                      <th key={j} className="px-3 py-2">
                        {String.fromCharCode(65 + col + j)}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {preview.values.map((line, i) => (
                    <tr key={i}>
                      <th className="border bg-secondary p-2">{row + i + 1}</th>
                      {line.map((v, j) => (
                        <td
                          key={j}
                          className="min-w-20 max-w-64 whitespace-pre-wrap break-words border p-2"
                        >
                          {v}
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <p className="text-tertiary">{t("table.overwrite")}</p>
            {error && (
              <p role="alert" className="text-destructive">
                {error}
              </p>
            )}
            <div className="flex justify-end gap-2">
              <Button variant="outline" onClick={close}>
                {t("common.cancel")}
              </Button>
              <Button onClick={() => void run({ kind: "write", row, col, values: preview.values })}>
                {t("table.confirmImport")}
              </Button>
            </div>
          </>
        ) : (
          <>
            <div className="flex flex-wrap items-center gap-2">
              <div className="flex rounded-md bg-secondary p-0.5">
                {[false, true].map((style) => (
                  <Button
                    key={String(style)}
                    size="sm"
                    variant="ghost"
                    aria-pressed={styling === style}
                    className="aria-pressed:bg-background aria-pressed:text-primary"
                    onClick={() => {
                      setStyling(style);
                      setError("");
                    }}
                  >
                    {t(style ? "table.style" : "table.layout")}
                  </Button>
                ))}
              </div>
              <input
                hidden
                ref={fileInput}
                type="file"
                accept=".csv,.tsv,.xlsx"
                aria-label={t("table.importFile")}
                onChange={(e) => {
                  const file = e.currentTarget.files?.[0];
                  e.currentTarget.value = "";
                  if (file) void loadFile(file);
                }}
              />
              <Button size="sm" variant="outline" onClick={() => fileInput.current?.click()}>
                <FileUp size={14} />
                {t("table.importFile")}
              </Button>
              <select
                className="ml-auto h-7 rounded-md border bg-background px-2"
                aria-label={t("table.scope")}
                value={scope}
                onChange={(e) => setScope(e.target.value)}
              >
                <option value="all">{t("table.all")}</option>
                <option value="range">
                  {t("table.range")} {rangeLabel(row, col, bottom, right)}
                </option>
              </select>
              {(["csv", "xlsx"] as const).map((extension) => (
                <Button
                  key={extension}
                  size="sm"
                  variant="outline"
                  disabled={scope === "range" && !complete}
                  onClick={() => void saveFile(extension)}
                >
                  <ArrowDownToLine size={14} />
                  {t("table.exportFile", { format: extension.toUpperCase() })}
                </Button>
              ))}
            </div>
            {book && <WorksheetPicker file={book.name} names={book.names}
              load={index=>void loadFile(book,index)} cancel={close}/>}
            <div className="flex items-center justify-between gap-2 text-tertiary">
              <span>{t("table.hint")}</span>
              <strong className="text-primary" aria-live="polite">
                {rangeLabel(row, col, bottom, right)}
              </strong>
            </div>
            <div className="min-h-24 flex-1 overflow-auto rounded-md border bg-secondary">
              <div
                ref={grid}
                className="grid min-w-full gap-px bg-border p-px"
                style={{
                  gridTemplateColumns: "2rem repeat(" + cols + ", minmax(5rem,1fr))",
                  gridAutoRows: "2rem",
                  width: "max-content",
                }}
              >
                <button
                  type="button"
                  className="sticky left-0 top-0 z-20 bg-secondary text-tertiary hover:bg-menu-hover"
                  aria-label={t("table.all")}
                  onClick={() => selectRange(0, 0, rows - 1, cols - 1)}
                >
                  ↘
                </button>
                {Array.from({ length: cols }, (_, j) => (
                  <button
                    type="button"
                    key={j}
                    className="sticky top-0 z-10 bg-secondary text-tertiary hover:bg-menu-hover"
                    style={{ gridColumn: j + 2, gridRow: 1 }}
                    onClick={() => selectRange(0, j, rows - 1, j)}
                  >
                    {String.fromCharCode(65 + j)}
                  </button>
                ))}
                {Array.from({ length: rows }, (_, i) => (
                  <button
                    type="button"
                    key={i}
                    className="sticky left-0 z-10 bg-secondary text-tertiary hover:bg-menu-hover"
                    style={{ gridRow: i + 2, gridColumn: 1 }}
                    onClick={() => selectRange(i, 0, i, cols - 1)}
                  >
                    {i + 1}
                  </button>
                ))}
                {cells.map((c) => (
                  <button
                    key={c.id}
                    type="button"
                    aria-label={address(c.row, c.col)}
                    data-cell={c.id}
                    tabIndex={end.id === c.id ? 0 : -1}
                    onKeyDown={(event) => {
                      if (event.altKey || event.metaKey || event.ctrlKey) return;
                      const key = event.key;
                      if (!["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight"].includes(key))
                        return;
                      event.preventDefault();
                      event.stopPropagation();
                      const next = at(
                        c.row +
                          (key === "ArrowDown" ? c.heights.length : key === "ArrowUp" ? -1 : 0),
                        c.col +
                          (key === "ArrowRight" ? c.widths.length : key === "ArrowLeft" ? -1 : 0),
                      );
                      if (next) {
                        pick(next.id, event.shiftKey);
                        grid.current
                          ?.querySelector<HTMLButtonElement>(
                            '[data-cell="' + CSS.escape(next.id) + '"]',
                          )
                          ?.focus();
                      }
                    }}
                    aria-pressed={chosen.includes(c)}
                    title={c.value ?? undefined}
                    className="relative scroll-m-10 truncate bg-background px-2 text-left outline-none hover:bg-menu-hover focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-primary aria-pressed:bg-menu-hover aria-pressed:text-primary aria-pressed:ring-1 aria-pressed:ring-primary"
                    style={{
                      backgroundColor: styling ? (c.item.fill ?? undefined) : undefined,
                      fontWeight: styling && c.item.text_style?.bold ? "bold" : undefined,
                      gridRow: c.row + 2 + " / span " + c.heights.length,
                      gridColumn: c.col + 2 + " / span " + c.widths.length,
                    }}
                    onClick={(event) => pick(c.id, event.shiftKey)}
                  >
                    {styling && c.item.stroke_outline && (
                      <svg
                        aria-hidden="true"
                        className="pointer-events-none absolute inset-0 h-full w-full"
                        preserveAspectRatio="none"
                        viewBox={`0 0 ${c.item.width} ${c.item.height}`}
                      >
                        <path d={c.item.stroke_outline} fill={c.item.stroke} fillRule="evenodd" />
                      </svg>
                    )}
                    {c.value || (
                      <span className="opacity-60">
                        {String.fromCharCode(65 + c.col)}
                        {c.row + 1}
                      </span>
                    )}
                  </button>
                ))}
              </div>
            </div>
            {styling ? (
              <fieldset disabled={!complete} className="min-w-0">
                <TableStyles
                  color={color}
                  pick={setColor}
                  padding={
                    chosen.every((c) => (c.padding ?? 4) === (active.padding ?? 4))
                      ? (active.padding ?? 4)
                      : undefined
                  }
                  apply={(mode) =>
                    void run({ kind: "format", mode, row, col, bottom, right, color })
                  }
                />
                {!complete && (
                  <p role="alert" className="text-destructive">
                    {t("table.conflict")}
                  </p>
                )}
              </fieldset>
            ) : (
              <>
                {controls(false)}
                {controls(true)}
                <div className="flex flex-wrap gap-2">
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={!complete || chosen.length < 2}
                    onClick={() => void run({ kind: "merge", row, col, bottom, right })}
                  >
                    {t("table.merge")}
                  </Button>
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={
                      chosen.length !== 1 ||
                      (active.widths.length === 1 && active.heights.length === 1)
                    }
                    onClick={() => void run({ kind: "split", row, col })}
                  >
                    {t("table.split")}
                  </Button>
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() =>
                      void select(chosen.map((c) => c.id)).then((s) => {
                        if (s) close();
                      })
                    }
                  >
                    {t("table.select")}
                  </Button>
                  <select
                    className="ml-auto h-7 rounded-md border bg-background px-2"
                    aria-label={t("table.operation")}
                    value={operation}
                    onChange={(e) => setOperation(e.target.value as TableAggregate)}
                  >
                    {(["sum", "average", "min", "max"] as const).map((value) => (
                      <option key={value} value={value}>
                        {t(`table.${value}`)}
                      </option>
                    ))}
                  </select>
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={
                      rows >= 20 || chosen.some((c) => c.widths.length > 1 || c.heights.length > 1)
                    }
                    onClick={() =>
                      void run({ kind: "aggregate", row, col, bottom, right, operation })
                    }
                  >
                    {t("table.aggregate")}
                  </Button>
                </div>
                <textarea
                  rows={2}
                  className="shrink-0 resize-none rounded-sm border p-2"
                  value={text}
                  onChange={(e) => setText(e.target.value)}
                  aria-label={t("table.input")}
                  placeholder={t("table.input")}
                />
              </>
            )}
            {error && (
              <p role="alert" className="text-destructive">
                {error}
              </p>
            )}
            <div className="flex justify-end gap-2">
              {!styling && (
                <Button
                  variant="outline"
                  disabled={!text}
                  onClick={() => void run({ kind: "paste", row, col, text })}
                >
                  {t("table.paste")}
                </Button>
              )}
              <Button onClick={close}>{t("common.close")}</Button>
            </div>
          </>
        )}
      </fieldset>
    </Modal>,
    document.body,
  );
}
