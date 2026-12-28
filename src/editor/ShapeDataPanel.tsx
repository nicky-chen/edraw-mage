import { mappingKey, readMapping, saveMapping } from "./tableMapping";
import { ArrowDown, ArrowUp, Copy, Pencil, Trash2, CirclePlus } from "lucide-react";
import { useState, useCallback, useMemo } from "react";
import { createPortal } from "react-dom";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import { ContextMenu, useContextMenuAnchor } from "@/components/ui/ContextMenu";
import { Modal } from "@/components/ui/Modal";
import { cn } from "@/lib/utils";
import {
  property,
  propertyValue,
  ruleFields,
  kinds,
  listChoices,
  nextName,
  propertyKind,
} from "@/lib/shapeData";
import type { ShapeProperty } from "@/lib/types/bindings/ShapeProperty";
import type { SceneDto } from "@/lib/types/bindings/SceneDto";
import type { RenderItem } from "@/lib/types/bindings/RenderItem";
import type { ArrangeAction } from "@/lib/types/bindings/ArrangeAction";
import { CardMapping } from "./CardMapping";
import { DataRuleDialog } from "./DataRuleDialog";
import { PropertyExport } from "./PropertyExport";
import { StyleRulesDialog } from "./StyleRulesDialog";
import type { PageAction } from "@/lib/types/bindings/PageAction";

const control =
  "h-6 w-full min-w-0 rounded-md border border-border bg-background px-2 text-xs focus:border-primary focus:outline-none";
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
    ...(index === fields.length ? [property(nextName(fields, d("base")))] : []),
  ]);
  const [at, setAt] = useState(index);
  const field = rows[at];
  const patch = (changes: Partial<ShapeProperty>) =>
    setRows(rows.map((v, i) => (i === at ? { ...v, ...changes } : v)));
  const numeric = field && (field.kind === "number" || field.kind === "duration");
  const format = (f: ShapeProperty) =>
    f.kind === "text"
      ? f.uppercase === undefined
        ? "@"
        : d(f.uppercase ? "upper" : "lower")
      : f.kind === "list"
        ? f.choices.join("；")
        : f.kind === "number"
          ? d(f.format)
          : d(f.kind);
  const nameRef = useCallback((node: HTMLInputElement | null) => node?.select(), []);
  return (
    <Modal
      centeredTitle
      title={d("define")}
      onClose={close}
      className="w-properties-width h-properties-height max-w-full max-h-full"
    >
      <form
        className="flex min-h-0 flex-1 flex-col px-6 pb-6 text-xs"
        onSubmit={async (e) => {
          e.preventDefault();
          if (await save(rows.map((f) => ({ ...f, name: f.name.trim() })))) close();
        }}
      >
        <div className="min-h-0 flex-1 overflow-auto">
          {field && (
            <fieldset key={at} className="flex min-w-0 gap-4 pt-2">
              <div className="min-w-0 flex-1 space-y-4">
                <label className="flex items-center">
                  <span className="w-16 shrink-0">{d("name")}</span>
                  <input
                    ref={nameRef}
                    className={control}
                    required
                    autoFocus
                    value={field.name}
                    onChange={(e) => patch({ name: e.target.value })}
                  />
                </label>
                <label className="flex items-center">
                  <span className="w-16 shrink-0">{d("type")}</span>
                  <select
                    className={control}
                    value={propertyKind(field)}
                    onChange={(e) => {
                      const kind = kinds.find((k) => k === e.target.value);
                      if (kind)
                        patch({
                          ...property(field.name, kind),
                          uppercase: undefined,
                          prompt: field.prompt,
                        });
                    }}
                  >
                    {kinds.map((k) => (
                      <option key={k} value={k}>
                        {d(k)}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="flex items-center">
                  <span className="w-16 shrink-0">{d("format")}</span>
                  {field.kind === "list" ? (
                    <input
                      aria-label={d("choices")}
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
                  ) : field.kind === "text" ? (
                    <select
                      className={control}
                      value={
                        field.uppercase === undefined
                          ? "normal"
                          : field.uppercase
                            ? "upper"
                            : "lower"
                      }
                      onChange={(e) =>
                        patch({
                          uppercase:
                            e.target.value === "normal" ? undefined : e.target.value === "upper",
                        })
                      }
                    >
                      {["normal", "upper", "lower"].map((key) => (
                        <option key={key} value={key}>
                          {key === "normal" && field.uppercase === undefined ? "@" : d(key)}
                        </option>
                      ))}
                    </select>
                  ) : (
                    <input className={control} readOnly value={format(field)} />
                  )}
                </label>
                <label className="flex items-center">
                  <span className="w-16 shrink-0">{d("value")}</span>
                  <FieldValue field={field} change={(value) => patch({ value })} />
                </label>
              </div>
              <fieldset
                className="w-2/5 min-w-0 space-y-4 disabled:text-disabled"
                disabled={!numeric}
              >
                <label className="flex h-6 items-center justify-between">
                  {d("decimals")}
                  <select
                    className={cn(control, "w-16 disabled:bg-muted")}
                    value={field.decimals}
                    onChange={(e) => patch({ decimals: Number(e.target.value) })}
                  >
                    {[0, 1, 2, 3, 4, 5, 6].map((v) => (
                      <option key={v}>{v}</option>
                    ))}
                  </select>
                </label>
                <label className="flex h-6 items-center gap-2">
                  <input
                    type="checkbox"
                    checked={field.grouping}
                    onChange={(e) => patch({ grouping: e.target.checked })}
                  />
                  {d("grouping")}
                </label>
                <label className="block">
                  <span className="mb-4 flex h-6 items-center">{d("unit")}</span>
                  <input
                    className={cn(control, "disabled:bg-muted")}
                    list="property-units"
                    value={field.unit}
                    onChange={(e) => patch({ unit: e.target.value })}
                  />
                </label>
                <datalist id="property-units">
                  {(field.format === "currency"
                    ? ["¥", "$", "€", "£", "USD", "CNY"]
                    : field.kind === "duration"
                      ? ["s", "min", "h", "d"]
                      : ["mm", "cm", "m", "km", "kg", "g", "pt"]
                  ).map((unit) => (
                    <option key={unit}>{unit}</option>
                  ))}
                </datalist>
              </fieldset>
            </fieldset>
          )}
          <div className="flex h-10 items-center pl-16 text-muted-foreground">
            {numeric && (
              <span className="truncate">
                {d("preview")}　{display(field)}
              </span>
            )}
          </div>
          {field && (
            <label className="flex items-center">
              <span className="w-16 shrink-0">{d("prompt")}</span>
              <textarea
                className={cn(control, "h-16 resize-none py-1")}
                value={field.prompt}
                onChange={(e) => patch({ prompt: e.target.value })}
              />
            </label>
          )}
          <div className="flex h-10 items-center">{d("choices")}</div>
          <div className="h-properties-list overflow-auto rounded-md border border-border">
            <table className="w-full table-fixed text-center text-xs">
              <thead className="sticky top-0 bg-background">
                <tr>
                  {["name", "type", "format", "value", "description"].map((key) => (
                    <th
                      className="h-7 border-b border-r border-border font-medium last:w-1/3 last:border-r-0"
                      key={key}
                    >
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
                    className={cn("cursor-pointer hover:bg-menu-hover", i === at && "bg-secondary")}
                  >
                    {[f.name, d(propertyKind(f)), format(f), display(f), f.prompt].map(
                      (text, j) => (
                        <td className="h-7 truncate px-1" key={j} title={text}>
                          {j === 0 ? (
                            <button
                              type="button"
                              className="block w-full truncate"
                              onClick={() => setAt(i)}
                            >
                              {text}
                            </button>
                          ) : (
                            text
                          )}
                        </td>
                      ),
                    )}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className="flex h-10 items-center gap-2">
            <Button
              variant="ghost"
              size="icon"
              title={d("new")}
              aria-label={d("new")}
              disabled={rows.length >= 128}
              onClick={() => {
                setAt(rows.length);
                setRows([...rows, property(nextName(rows, d("base")))]);
              }}
            >
              <CirclePlus size={17} />
            </Button>
            <Button
              variant="ghost"
              size="icon"
              aria-label={t("common.delete")}
              title={t("common.delete")}
              disabled={!field}
              onClick={() => {
                setRows(rows.filter((_, i) => i !== at));
                setAt(Math.max(0, at - 1));
              }}
            >
              <Trash2 size={16} />
            </Button>
          </div>
        </div>
        <footer className="flex items-center justify-end gap-4 pt-2">
          {error && (
            <span role="alert" className="mr-auto text-xs text-destructive">
              {error}
            </span>
          )}
          <Button size="sm" className="w-selection-action" variant="secondary" onClick={close}>
            {t("common.cancel")}
          </Button>
          <Button size="sm" className="w-selection-action" type="submit" disabled={busy}>
            {t("common.confirm")}
          </Button>
        </footer>
      </form>
    </Modal>
  );
}

export function ShapeDataPanel({
  scene,
  item,
  apply,
  page,
  commit,
}: {
  scene: SceneDto;
  item: RenderItem | null;
  apply: (action: ArrangeAction) => Promise<SceneDto | null>;
  /** 发页面命令（样式规则是页面属性）。 */
  page: (action: PageAction) => Promise<SceneDto | null>;
  commit: (id: string, fields: ShapeProperty[]) => Promise<void>;
}) {
  const { t, d, display } = useLabels();
  const menu = useContextMenuAnchor();
  const fields = item?.properties ?? [];
  const [selected, setSelected] = useState(0);
  const at = Math.max(0, Math.min(selected, fields.length - 1));
  const [editing, setEditing] = useState<ShapeProperty | null>(null);
  const options = useMemo(()=>ruleFields(scene.items,scene.selection?.ids ?? []),[scene.items,scene.selection]);
  const [dialog, setDialog] = useState<number | "export" | "map" | "refresh" | "rule" | "rules" | null>(null);
  const sourceKey = mappingKey(scene.doc.id, scene.page.id);
  const [source, setSource] = useState(() => readMapping(sourceKey));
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
      if (dialog === "map" || dialog === "refresh") setSource(readMapping(sourceKey));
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
    if (next && next.name === fields[at]?.name && next.value !== fields[at]?.value)
      void save(fields.map((f, i) => (i === at ? next : f)));
  };
  const actions = [
    { key: "up", icon: ArrowUp, disabled: at === 0, run: () => move(at - 1) },
    { key: "down", icon: ArrowDown, disabled: at >= fields.length - 1, run: () => move(at + 1) },
    { key: "edit", icon: Pencil, disabled: !fields.length, run: () => setDialog(at) },
    {
      // 复制 `%属性名%`：粘到任意文字里，渲染时按这个元素的属性值展开
      key: "copyPlaceholder",
      icon: Copy,
      disabled: !fields.length,
      run: () => void navigator.clipboard?.writeText(`%${fields[at].name}%`).catch(() => undefined),
    },
    {
      key: "delete",
      icon: Trash2,
      disabled: !fields.length,
      run: () => save(fields.filter((_, i) => i !== at)),
    },
  ];
  return (
    <section data-shape-data className="flex min-h-0 flex-1 flex-col text-sm">
      <header className="flex h-8 shrink-0 items-center border-b border-border px-5 font-medium">
        {d("heading")}
      </header>
      <div className="flex justify-center py-3">
        <Button
          variant={readonly ? "outline" : "default"}
          disabled={readonly}
          className="w-40 text-menu disabled:bg-secondary"
          onClick={() => setDialog(at)}
        >
          {d("title")}
        </Button>
      </div>
      {fields.length > 0 && (
        <div className="flex justify-end px-4 pb-1">
          {actions.map(({ key, icon: Icon, disabled, run }) => {
            const title =
              key === "delete" ? t("common.delete") :
              key === "copyPlaceholder" ? d("copyPlaceholderHint") : d(key);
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
      )}
      <div className="min-h-0 flex-1 overflow-auto px-5">
        {item?.locked && <p className="p-4 text-xs text-muted-foreground">{d("locked")}</p>}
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
      <footer className="space-y-2 border-t border-border px-4 py-3">
        <div className="grid grid-cols-3 gap-2">
          <Button variant="outline" size="sm" className="text-xs" disabled={busy} onClick={()=>setDialog("map")}>{t("cards.map")}</Button>
          <Button variant="outline" size="sm" className="text-xs" title={!options.names.length && !options.hasRule ? d("needFields") : undefined} disabled={busy || !options.names.length && !options.hasRule} onClick={()=>setDialog("rule")}>{d("rule")}</Button>
          <Button variant="outline" size="sm" className="text-xs" disabled={busy} onClick={()=>setDialog("rules")}>{d("styleRules")}</Button>
        </div>
        {source && (
          <div className="flex items-center gap-1">
            <Button variant="outline" size="sm" className="min-w-0 flex-1 text-xs" disabled={busy}
              title={source.file} onClick={() => setDialog("refresh")}>
              {t("cards.refresh")}
              <span className="truncate text-muted-foreground">{source.file}</span>
            </Button>
            <Button variant="ghost" size="sm" className="shrink-0 text-xs" disabled={busy}
              onClick={() => {saveMapping(sourceKey,null); setSource(null);}}>
              {t("cards.forget")}
            </Button>
          </div>
        )}
        <Button className="w-full text-xs" disabled={busy} onClick={() => setDialog("export")}>
          {d("download")}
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
          dialog === "map" || dialog === "refresh" ? (
            <CardMapping key={sourceKey} scene={scene} apply={apply} close={end} general
              refresh={dialog === "refresh" && source ? source : undefined} />
          ) :
          dialog === "rule" ? <DataRuleDialog options={options} apply={apply} close={end}/> :
          dialog === "rules" ? (
            <StyleRulesDialog page={scene.page} items={scene.items}
              apply={async (rules) => (await page({ kind: "set_style_rules", rules })) !== null}
              close={end} />
          ) :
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
