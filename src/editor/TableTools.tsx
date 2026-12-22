import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Table2 } from "lucide-react";
import { Modal } from "@/components/ui/Modal";
import { Button } from "@/components/ui/button";
import { NumberField } from "@/components/ui/NumberField";
import type { SceneDto } from "@/lib/types/bindings/SceneDto";
import type { TableAction } from "@/lib/types/bindings/TableAction";

interface Props {
  scene: SceneDto;
  group: string;
  edit: (action: TableAction) => Promise<SceneDto | null>;
  select: (ids: string[]) => Promise<SceneDto | null>;
}

export function TableTools({ scene, group, edit, select }: Props) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const [anchor, setAnchor] = useState("");
  const [extent, setExtent] = useState("");
  const [text, setText] = useState("");
  const [error, setError] = useState(false);
  const [busy, setBusy] = useState(false);
  const selection = scene.selection?.ids ?? [];
  if (scene.gesture_token || !selection.length) return null;
  const cells = scene.items.flatMap((item) =>
    item.group_id === group && item.table_cell
      ? [
          {
            ...item.table_cell,
            id: item.id,
            value: item.raw_text,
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
  const run = async (action: TableAction) => {
    if (busy) return;
    setBusy(true);
    try {
      const result = await edit(action);
      setError(!result);
      if (result) {
        setExtent("");
        if (action.kind === "paste") setText("");
        if (action.kind === "merge") {
          setAnchor(chosen.find((c) => c.row === row && c.col === col)?.id ?? "");
        }
      }
    } finally {
      setBusy(false);
    }
  };
  const close = () => setOpen(false);
  if (!open)
    return (
      <Button
        variant="outline"
        size="sm"
        className="absolute inset-x-1 top-7 z-10 mx-auto w-fit"
        onClick={() => {
          setOpen(true);
          setAnchor(selection.length === 1 ? selection[0] : "");
          setExtent("");
          setError(false);
        }}
      >
        <Table2 size={15} />
        {t("table.edit")}
      </Button>
    );
  const controls = (column: boolean) => {
    const index = column ? active.col : active.row;
    const parts = column ? active.widths : active.heights;
    const count = column ? cols : rows;
    const label = t(column ? "table.width" : "table.height");
    const size = (value: number) => {
      if (Math.abs(parts[0] - value) > 0.001) void run({ kind: "size", column, index, value });
    };
    return (
      <div className="flex flex-wrap items-center gap-2" key={String(column)}>
        <Button
          size="sm"
          variant="outline"
          disabled={count >= 20}
          onClick={() => void run({ kind: "insert", column, index })}
        >
          {t(column ? "table.left" : "table.above")}
        </Button>
        <Button
          size="sm"
          variant="outline"
          disabled={count >= 20}
          onClick={() => void run({ kind: "insert", column, index: index + parts.length })}
        >
          {t(column ? "table.right" : "table.below")}
        </Button>
        <Button
          size="sm"
          variant="ghost"
          disabled={count === 1}
          onClick={() => void run({ kind: "delete", column, index })}
        >
          {t(column ? "table.deleteColumn" : "table.deleteRow")}
        </Button>
        <NumberField
          label={label}
          value={parts[0]}
          min={4}
          max={4096}
          onCommit={size}
          suffix="pt"
        />
        <input
          type="range"
          aria-label={label}
          className="min-w-0 flex-1 accent-primary"
          key={active.id + parts[0]}
          min={4}
          max={Math.max(column ? 400 : 200, Math.ceil(parts[0]))}
          defaultValue={parts[0]}
          onPointerUp={(e) => size(e.currentTarget.valueAsNumber)}
          onKeyUp={(e) => size(e.currentTarget.valueAsNumber)}
        />
      </div>
    );
  };
  return (
    <Modal
      title={t("table.edit")}
      onClose={close}
      className="h-dialog-h max-h-full w-dialog-w max-w-full"
    >
      <fieldset
        disabled={busy}
        className="flex min-h-0 min-w-0 flex-1 flex-col gap-2 overflow-auto px-4 pb-4 text-xs"
      >
        <p className="text-tertiary">{t("table.hint")}</p>
        <div className="min-h-24 flex-1 overflow-auto rounded-md border bg-secondary p-2">
          <div
            className="grid min-w-full gap-px bg-border p-px"
            style={{
              gridTemplateColumns: "repeat(" + cols + ", minmax(5rem,1fr))",
              gridAutoRows: "2rem",
              width: "max-content",
            }}
          >
            {cells.map((c) => (
              <button
                key={c.id}
                type="button"
                aria-label={String.fromCharCode(65 + c.col) + (c.row + 1)}
                aria-pressed={chosen.includes(c)}
                title={c.value ?? undefined}
                className="truncate bg-background px-2 text-left hover:bg-menu-hover aria-pressed:bg-primary/10 aria-pressed:text-primary aria-pressed:ring-1 aria-pressed:ring-primary"
                style={{
                  gridRow: c.row + 1 + " / span " + c.heights.length,
                  gridColumn: c.col + 1 + " / span " + c.widths.length,
                }}
                onClick={(event) => {
                  setError(false);
                  if (event.shiftKey) setExtent(c.id);
                  else {
                    setAnchor(c.id);
                    setExtent("");
                  }
                }}
              >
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
        {controls(false)}
        {controls(true)}
        <div className="flex flex-wrap gap-2">
          <Button
            size="sm"
            variant="outline"
            disabled={chosen.length < 2}
            onClick={() => void run({ kind: "merge", row, col, bottom, right })}
          >
            {t("table.merge")}
          </Button>
          <Button
            size="sm"
            variant="outline"
            disabled={
              chosen.length !== 1 || (active.widths.length === 1 && active.heights.length === 1)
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
        </div>
        <textarea
          rows={2}
          className="resize-none rounded-sm border p-2"
          value={text}
          onChange={(e) => setText(e.target.value)}
          aria-label={t("table.input")}
          placeholder={t("table.input")}
        />
        {error && (
          <p role="alert" className="text-destructive">
            {t("table.conflict")}
          </p>
        )}
        <div className="flex justify-end gap-2">
          <Button
            variant="outline"
            disabled={!text}
            onClick={() => void run({ kind: "paste", row, col, text })}
          >
            {t("table.paste")}
          </Button>
          <Button onClick={close}>{t("common.close")}</Button>
        </div>
      </fieldset>
    </Modal>
  );
}
