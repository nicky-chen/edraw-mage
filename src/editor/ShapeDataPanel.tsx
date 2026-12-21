import { ArrowDown, ArrowUp, Pencil, Trash2, X, FileOutput, ListPlus } from "lucide-react";
import { useState } from "react";
import { createPortal } from "react-dom";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import { ContextMenu, useContextMenuAnchor } from "@/components/ui/ContextMenu";
import { Modal } from "@/components/ui/Modal";
import { cn } from "@/lib/utils";
import { property, propertyValue, kinds, listChoices } from "@/lib/shapeData";
import type { ShapeProperty } from "@/lib/types/bindings/ShapeProperty";
import type { SceneDto } from "@/lib/types/bindings/SceneDto";
import type { RenderItem } from "@/lib/types/bindings/RenderItem";
import { PropertyExport } from "./PropertyExport";

const control =
  "h-8 w-full min-w-0 rounded-sm border border-border bg-background px-2 text-sm focus:border-primary focus:outline-none";
function useLabels() {
  const { t, i18n } = useTranslation();
  const d = (key: string) => t(`shapeData.${key}`);
  return { t, d, display: (f: ShapeProperty) => propertyValue(f, d, i18n.language) };
}
function FieldValue({
  field,
  change,
  inline = false,
}: {
  field: ShapeProperty;
  change: (v: string) => void;
  inline?: boolean;
}) {
  const { d } = useLabels();
  const { kind, value } = field;
  const common = {
    className: control,
    autoFocus: inline,
    "aria-label": inline ? field.name : d("value"),
    value,
  };
  if (kind === "boolean" || kind === "list")
    return (
      <select {...common} required onChange={(e) => change(e.target.value)}>
        {(kind === "boolean" ? ["true", "false"] : field.choices).map((v, i) => (
          <option key={i} value={v}>
            {kind === "boolean" ? d(v) : v}
          </option>
        ))}
      </select>
    );
  const numeric = kind === "number" || kind === "duration";
  return (
    <input
      {...common}
      type={
        numeric
          ? "number"
          : kind === "date_time"
            ? "datetime-local"
            : kind === "color"
              ? "color"
              : "text"
      }
      required={kind !== "text"}
      step={numeric ? "any" : undefined}
      min={kind === "duration" ? 0 : undefined}
      onChange={(e) => change(e.target.value)}
    />
  );
}

type Save = (fields: ShapeProperty[]) => Promise<boolean>;
function Definition({
  fields,
  index,
  save,
  close,
  error,
  busy,
}: {
  fields: ShapeProperty[];
  index: number;
  save: Save;
  close: () => void;
  error: string;
  busy: boolean;
}) {
  const { t, d, display } = useLabels();
  const [rows, setRows] = useState(() => [
    ...fields,
    ...(index === fields.length ? [property("")] : []),
  ]);
  const [at, setAt] = useState(index);
  const field = rows[at];
  const patch = (changes: Partial<ShapeProperty>) =>
    setRows(rows.map((v, i) => (i === at ? { ...v, ...changes } : v)));
  const numeric = field && (field.kind === "number" || field.kind === "duration");
  return (
    <Modal title={d("define")} onClose={close} className="w-dialog-w max-w-full max-h-full">
      <form
        className="flex min-h-0 flex-col text-sm"
        onSubmit={async (e) => {
          e.preventDefault();
          if (await save(rows.map((f) => ({ ...f, name: f.name.trim() })))) close();
        }}
      >
        <div className="flex min-h-0 flex-col gap-3 overflow-auto p-5">
          <div className="h-40 shrink-0 overflow-auto border border-border">
            <table className="w-full table-fixed text-left text-xs">
              <thead className="sticky top-0 bg-secondary">
                <tr>
                  {["name", "type", "value", "prompt"].map((key) => (
                    <th className="px-3 py-2 font-medium" key={key}>
                      {d(key)}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {rows.map((f, i) => (
                  <tr
                    key={i}
                    aria-selected={at === i}
                    onClick={() => setAt(i)}
                    className={cn(
                      "cursor-pointer border-t border-border hover:bg-menu-hover",
                      i === at && "bg-accent text-primary",
                    )}
                  >
                    {[f.name || d("new"), d(f.kind), display(f), f.prompt].map((text, j) => (
                      <td className="truncate px-3 py-1.5" key={j} title={text}>
                        {j === 0 ? (
                          <button
                            type="button"
                            className="block w-full truncate text-left"
                            onClick={() => setAt(i)}
                          >
                            {text}
                          </button>
                        ) : (
                          text
                        )}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className="flex gap-2">
            <Button
              variant="outline"
              size="sm"
              disabled={rows.length >= 128}
              onClick={() => {
                setAt(rows.length);
                setRows([...rows, property("")]);
              }}
            >
              {d("new")}
            </Button>
            <Button
              variant="outline"
              size="sm"
              disabled={!field}
              onClick={() => {
                setRows(rows.filter((_, i) => i !== at));
                setAt(Math.max(0, at - 1));
              }}
            >
              {t("common.delete")}
            </Button>
          </div>
          {field && (
            <fieldset
              key={at}
              className="grid min-w-0 grid-cols-2 gap-x-6 gap-y-3 border-t border-border pt-3"
            >
              <label className="flex flex-col gap-1">
                {d("name")}
                <input
                  className={control}
                  required
                  autoFocus={!field.name}
                  value={field.name}
                  onChange={(e) => patch({ name: e.target.value })}
                />
              </label>
              <label className="flex flex-col gap-1">
                {d("type")}
                <select
                  className={control}
                  value={field.kind}
                  onChange={(e) => {
                    const kind = kinds.find((k) => k === e.target.value);
                    if (kind) patch({ ...property(field.name, kind), prompt: field.prompt });
                  }}
                >
                  {kinds.map((k) => (
                    <option key={k} value={k}>
                      {d(k)}
                    </option>
                  ))}
                </select>
              </label>
              {field.kind === "list" && (
                <label className="col-span-2 flex flex-col gap-1">
                  {d("choices")}
                  <input
                    className={control}
                    required
                    placeholder={d("example")}
                    defaultValue={field.choices.join("；")}
                    onChange={(e) => {
                      const choices = listChoices(e.target.value);
                      patch({
                        choices,
                        value: choices.includes(field.value) ? field.value : (choices[0] ?? ""),
                      });
                    }}
                  />
                </label>
              )}
              <label className="flex min-w-0 flex-col gap-1">
                {d("value")}
                <FieldValue field={field} change={(value) => patch({ value })} />
              </label>
              <label className="flex flex-col gap-1">
                {d("prompt")}
                <input
                  className={control}
                  value={field.prompt}
                  onChange={(e) => patch({ prompt: e.target.value })}
                />
              </label>
              {numeric && (
                <>
                  <label className="flex flex-col gap-1">
                    {d("format")}
                    <select
                      className={control}
                      value={field.format}
                      onChange={(e) => patch({ format: e.target.value as ShapeProperty["format"] })}
                    >
                      {["decimal", "currency", "percent", "scientific"].map((k) => (
                        <option value={k} key={k}>
                          {d(k)}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label className="flex flex-col gap-1">
                    {d("unit")}
                    <input
                      className={control}
                      value={field.unit}
                      onChange={(e) => patch({ unit: e.target.value })}
                    />
                  </label>
                  <div className="flex items-center gap-3">
                    <label className="flex-1">
                      {d("decimals")}
                      <select
                        className={control}
                        value={field.decimals}
                        onChange={(e) => patch({ decimals: Number(e.target.value) })}
                      >
                        {[0, 1, 2, 3, 4, 5, 6].map((v) => (
                          <option key={v}>{v}</option>
                        ))}
                      </select>
                    </label>
                    <label className="flex items-center gap-2">
                      <input
                        type="checkbox"
                        checked={field.grouping}
                        onChange={(e) => patch({ grouping: e.target.checked })}
                      />
                      {d("grouping")}
                    </label>
                  </div>
                  <div className="truncate text-muted-foreground">
                    {d("preview")}
                    <div className="truncate py-1 text-foreground">{display(field)}</div>
                  </div>
                </>
              )}
            </fieldset>
          )}
        </div>
        <footer className="flex items-center justify-end gap-3 border-t border-border px-5 py-3">
          {error && (
            <span role="alert" className="mr-auto text-xs text-destructive">
              {error}
            </span>
          )}
          <Button type="submit" disabled={busy}>
            {t("common.confirm")}
          </Button>
          <Button variant="outline" onClick={close}>
            {t("common.cancel")}
          </Button>
        </footer>
      </form>
    </Modal>
  );
}

export function ShapeDataPanel({
  scene,
  item,
  commit,
  close,
}: {
  scene: SceneDto;
  item: RenderItem | null;
  commit: (id: string, fields: ShapeProperty[]) => Promise<void>;
  close: () => void;
}) {
  const { t, d, display } = useLabels();
  const menu = useContextMenuAnchor();
  const fields = item?.properties ?? [];
  const [selected, setSelected] = useState(0);
  const at = Math.max(0, Math.min(selected, fields.length - 1));
  const [editing, setEditing] = useState<ShapeProperty | null>(null);
  const [dialog, setDialog] = useState<number | "export" | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const readonly = !item || item.locked || busy;
  const save: Save = async (rows) => {
    if (readonly) return false;
    setBusy(true);
    setError("");
    try {
      await commit(item.id, rows);
      return true;
    } catch {
      setError(d("invalid"));
      return false;
    } finally {
      setBusy(false);
    }
  };
  const end = () => {
    if (!busy) {
      setDialog(null);
      setError("");
    }
  };
  const move = async (to: number) => {
    const rows = fields.slice();
    rows.splice(to, 0, ...rows.splice(at, 1));
    if (await save(rows)) setSelected(to);
  };
  const finishEdit = () => {
    const next = editing;
    setEditing(null);
    if (next && next.value !== fields[at]?.value)
      void save(fields.map((f, i) => (i === at ? next : f)));
  };
  const actions = [
    { key: "up", icon: ArrowUp, disabled: at === 0, run: () => move(at - 1) },
    { key: "down", icon: ArrowDown, disabled: at >= fields.length - 1, run: () => move(at + 1) },
    { key: "edit", icon: Pencil, disabled: !fields.length, run: () => setDialog(at) },
    {
      key: "delete",
      icon: Trash2,
      disabled: !fields.length,
      run: () => save(fields.filter((_, i) => i !== at)),
    },
  ];
  return (
    <section data-shape-data className="flex min-h-0 flex-1 flex-col text-sm">
      <header className="flex items-center justify-between border-b border-border px-3 py-2">
        <h2 className="font-medium">{d("title")}</h2>
        <Button size="icon" variant="ghost" aria-label={t("common.close")} onClick={close}>
          <X size={16} />
        </Button>
      </header>
      <div className="flex items-center px-2 py-1">
        <Button
          size="sm"
          variant="ghost"
          disabled={readonly}
          onClick={() => setDialog(fields.length ? at : 0)}
        >
          <ListPlus size={16} />
          {d("define")}
        </Button>
        <div className="ml-auto flex">
          {actions.map(({ key, icon: Icon, disabled, run }) => {
            const title = key === "delete" ? t("common.delete") : d(key);
            return (
              <Button
                key={key}
                variant="ghost"
                size="icon"
                title={title}
                aria-label={title}
                disabled={disabled || readonly}
                onClick={() => void run()}
              >
                <Icon size={15} />
              </Button>
            );
          })}
        </div>
      </div>
      <div className="min-h-0 flex-1 overflow-auto border-t border-border">
        {(!item || item.locked || !fields.length) && (
          <p className="p-4 text-xs text-muted-foreground">
            {d(!item ? "choose" : item.locked ? "locked" : "empty")}
          </p>
        )}
        {fields.map((f, i) => (
          <div
            key={f.name}
            className={cn(
              "flex items-stretch border-b border-border text-xs",
              at === i && "bg-accent",
            )}
            onContextMenu={(e) => {
              e.preventDefault();
              if (readonly || editing) return;
              setSelected(i);
              menu.openAt({ x: e.clientX, y: e.clientY });
            }}
            title={f.prompt}
          >
            <button
              className="w-1/3 shrink-0 truncate border-r border-border px-3 py-2 text-left"
              onClick={() => setSelected(i)}
              onDoubleClick={() => {
                if (!readonly) setDialog(i);
              }}
            >
              {f.name}
            </button>
            {editing && at === i ? (
              <div
                className="min-w-0 flex-1"
                onBlur={finishEdit}
                onKeyDown={(e) => {
                  if (e.nativeEvent.isComposing) return;
                  if (e.key === "Escape") setEditing(null);
                  if (e.key === "Enter") finishEdit();
                }}
              >
                <FieldValue
                  field={editing}
                  inline
                  change={(value) => setEditing({ ...editing, value })}
                />
              </div>
            ) : (
              <button
                className="flex min-w-0 flex-1 items-center gap-2 bg-background px-2 text-left hover:bg-menu-hover"
                disabled={readonly}
                aria-label={f.name}
                onClick={() => {
                  setSelected(i);
                  setEditing(f);
                }}
              >
                {f.kind === "color" && (
                  <span
                    className="h-4 w-4 rounded-sm border border-border"
                    style={{ backgroundColor: f.value }}
                  />
                )}
                <span className="truncate">{display(f)}</span>
              </button>
            )}
          </div>
        ))}
      </div>
      {fields[at]?.prompt && (
        <p className="break-words border-t border-border p-3 text-xs text-muted-foreground">
          {fields[at].prompt}
        </p>
      )}
      {error && dialog === null && (
        <p role="alert" className="px-3 py-2 text-xs text-destructive">
          {error}
        </p>
      )}
      <footer className="border-t border-border p-3">
        <Button size="sm" variant="outline" disabled={busy} onClick={() => setDialog("export")}>
          <FileOutput size={15} />
          {d("export")}
        </Button>
      </footer>
      {menu.anchor && (
        <ContextMenu
          label={d("title")}
          anchor={menu.anchor}
          onClose={menu.close}
          items={actions.map(({ key, disabled, run }) => ({
            kind: "item",
            id: key,
            label: key === "delete" ? t("common.delete") : d(key),
            disabled: disabled || readonly,
            onPick: () => void run(),
          }))}
        />
      )}
      {dialog !== null &&
        createPortal(
          dialog === "export" ? (
            <PropertyExport scene={scene} display={display} close={end} />
          ) : (
            <Definition
              fields={fields}
              index={dialog}
              save={save}
              close={end}
              error={error}
              busy={busy}
            />
          ),
          document.body,
        )}
    </section>
  );
}
