import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { FileText, Monitor, Globe, Folder, CirclePlus, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Modal } from "@/components/ui/Modal";
import { LINK_MAX_LENGTH, linkProblem, localPageLink, pageTarget } from "@/lib/linkRules";
import { useEditorActions } from "@/lib/editorActions";
import { pagesRender } from "@/lib/ipc";
import { cn } from "@/lib/utils";
import type { LinkClick } from "@/lib/types/bindings/LinkClick";
import type { LinkAction } from "@/lib/types/bindings/LinkAction";
import type { LinkEntry } from "@/lib/types/bindings/LinkEntry";
import type { PagePreview } from "@/lib/types/bindings/PagePreview";
import { useModifier } from "./shortcuts";

const types = { document: FileText, file: Monitor, web: Globe, folder: Folder };
type Kind = keyof typeof types;
const control =
  "h-6 w-full min-w-0 rounded-md border border-border bg-background px-1.5 outline-none focus:border-primary disabled:bg-muted disabled:text-disabled";
const modes = Object.keys(types) as Kind[];
function mode(url: string): Kind {
  if (pageTarget(url)) return "document";
  if (url.startsWith("#draw?file=")) return "file";
  if (url.startsWith("#draw?folder=")) return "folder";
  return "web";
}

export function LinkDialog({
  initial,
  entries,
  actions: initialActions,
  onApply,
  onClose,
  mapping = false,
  activation,
}: {
  initial: string | null;
  entries?: LinkEntry[];
  actions?: LinkAction[];
  onApply: (
    link: string | null,
    links?: LinkEntry[],
    click?: LinkClick,
    actions?: LinkAction[],
  ) => Promise<void>;
  onClose: () => void;
  mapping?: boolean;
  activation?: LinkClick;
}) {
  const { t } = useTranslation();
  const { scene } = useEditorActions();
  const mod = useModifier();
  const fallback = (i: number) => t("link.unnamed", { n: i + 1 });
  const [list, setList] = useState<LinkEntry[]>(() =>
    entries?.length ? entries : [{ url: initial ?? "", description: fallback(0) }],
  );
  const [index, pick] = useState(() =>
    Math.max(
      0,
      list.findIndex((e) => e.url === initial),
    ),
  );
  const [click, setClick] = useState(activation);
  const [actions, setActions] = useState<LinkAction[]>(() => initialActions ?? []);
  const [actionPick, setActionPick] = useState("");
  const [main, selectMain] = useState(index);
  const [previews, load] = useState<PagePreview[]>();
  const [busy, setBusy] = useState(false);
  const [error, fail] = useState("");
  const input = useRef<HTMLInputElement>(null);
  const current = list[index];
  const type = mode(current.url);
  const target = pageTarget(current.url);
  const local = type === "file" || type === "folder";
  const address = local
    ? (new URLSearchParams(current.url.slice(6)).get(type) ?? "")
    : target
      ? ""
      : current.url;
  const items =
    target?.page === scene?.page.id
      ? scene?.items
      : previews?.find((p) => p.id === target?.page)?.items;
  const pages = scene?.pages ?? [];
  useEffect(() => {
    if (type !== "document" || previews || !scene) return;
    let live = true;
    void pagesRender()
      .then((p) => {
        if (live) load(p);
      })
      .catch((e) => {
        if (live) fail(String(e));
      });
    return () => {
      live = false;
    };
  }, [previews, scene, type]);
  useEffect(() => {
    if (type !== "document") {
      input.current?.focus();
      input.current?.select();
    }
  }, [type]);
  const update = (patch: Partial<LinkEntry>) => {
    setList(list.map((entry, i) => (i === index ? { ...entry, ...patch } : entry)));
    fail("");
  };
  function choose(kind: Kind) {
    if (type === kind) return;
    const url =
      kind === "document"
        ? localPageLink(scene?.page.id ?? "")
        : kind === "web"
          ? ""
          : "#draw?" + kind + "=";
    update({ url });
  }
  async function save(remove = false) {
    if (busy) return;
    setBusy(true);
    fail("");
    try {
      if (remove) await onApply(null);
      else {
        const links = list.map((entry, i) => ({
          description: entry.description.trim() || fallback(i),
          url: entry.url.trim(),
        }));
        const emptyUrl = links.every((entry) => !entry.url.trim());
        if (!emptyUrl) {
          for (const [i, entry] of links.entries()) {
            const kind = mode(entry.url);
            const problem = linkProblem(entry.url);
            if (
              problem ||
              ((kind === "file" || kind === "folder") &&
                !new URLSearchParams(entry.url.slice(6)).get(kind)?.trim())
            ) {
              if (actions.length === 0) pick(i);
              fail(t("link.error." + (problem ?? "empty"), { max: LINK_MAX_LENGTH }));
              return;
            }
            const ref = pageTarget(entry.url);
            if (ref && !pages.some((page) => page.id === ref.page)) {
              pick(i);
              fail(t("link.missing"));
              return;
            }
          }
        }
        if (emptyUrl && actions.length === 0) {
          pick(0);
          fail(t("link.error.empty", { max: LINK_MAX_LENGTH }));
          return;
        }
        const entries =
          emptyUrl || (links.length === 1 && links[0].description === fallback(0))
            ? undefined
            : links;
        const picked = actions.length ? actions : undefined;
        const url = emptyUrl ? "" : links[main].url;
        if (click) await onApply(url, entries, click, picked);
        else if (entries || picked) await onApply(url, entries, undefined, picked);
        else await onApply(url);
      }
      onClose();
    } catch (e) {
      fail(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }
  function remove() {
    if (list.length === 1) {
      if (initial) void save(true);
      else update({ url: "", description: fallback(0) });
      return;
    }
    setList(list.filter((_, i) => i !== index));
    selectMain(main === index ? 0 : main > index ? main - 1 : main);
    pick(Math.max(0, index - 1));
    fail("");
  }
  const footer = (
    <div className="mt-auto flex justify-end gap-4">
      <Button
        variant="secondary"
        size="sm"
        className="w-selection-action"
        disabled={busy}
        onClick={onClose}
      >
        {t("common.cancel")}
      </Button>
      <Button type="submit" size="sm" className="w-selection-action" disabled={busy}>
        {t("common.confirm")}
      </Button>
    </div>
  );
  return (
    <Modal
      title={t(mapping ? "link.mapping" : "link.title")}
      onClose={onClose}
      centeredTitle
      className={cn("max-h-full max-w-full", mapping ? "w-96" : "h-timeline-height w-link-width")}
    >
      <form
        className="flex min-h-0 flex-1 flex-col overflow-y-auto px-6 pb-6 text-xs"
        onSubmit={(e) => {
          e.preventDefault();
          void save();
        }}
      >
        {mapping ? (
          <>
            <fieldset disabled={busy} className="mb-4 border-b border-border py-3">
              <legend className="font-medium">{t("link.leftClick")}</legend>
              <div className="flex flex-wrap gap-3">
                {([undefined, "hyperlink", "shape"] as const).map((value) => (
                  <label
                    className="flex cursor-pointer items-center gap-1 py-1"
                    key={value ?? "default"}
                  >
                    <input
                      type="radio"
                      name="left-click"
                      className="accent-primary"
                      checked={click === value}
                      onChange={() => setClick(value)}
                    />
                    {t(
                      value === "hyperlink"
                        ? "link.title"
                        : value === "shape"
                          ? "link.action"
                          : "link.normal",
                    )}
                  </label>
                ))}
              </div>
              {click && (
                <p className="mt-1 text-muted-foreground">
                  {t(click === "shape" ? "link.shapeHint" : "link.clickHint")}
                </p>
              )}
            </fieldset>
            <fieldset disabled={busy} className="mb-4 flex max-h-72 flex-col gap-2 overflow-auto">
              <legend className="mb-3 text-secondary-foreground">{t("link.hint", { mod })}</legend>
              {list.map((entry, i) => (
                <label
                  key={i}
                  className="flex items-center gap-2 rounded-md p-2 hover:bg-menu-hover"
                >
                  <input
                    type="radio"
                    className="accent-primary"
                    name="primary"
                    checked={main === i}
                    onChange={() => selectMain(i)}
                  />
                  <span className="truncate">{entry.description}</span>
                </label>
              ))}
            </fieldset>
          </>
        ) : (
          <div className="flex gap-6">
            <div className="flex w-link-nav shrink-0 flex-col gap-1">
              {modes.map((kind) => {
                const Glyph = types[kind];
                return (
                  <button
                    key={kind}
                    type="button"
                    disabled={kind === "document" && !pages.length}
                    aria-pressed={kind === type}
                    onClick={() => choose(kind)}
                    className={cn(
                      "flex flex-col items-center justify-center gap-2 rounded-md py-3 hover:bg-menu-hover disabled:text-disabled",
                      kind === type && "bg-accent text-primary",
                    )}
                  >
                    <Glyph size={20} />
                    {t(`link.${kind}`)}
                  </button>
                );
              })}
            </div>
            <div className="min-w-0 flex-1">
              <div className="grid gap-4 pt-2">
                <label className="flex items-center gap-1">
                  <span className="w-16 shrink-0">{t("link.address")}</span>
                  <input
                    ref={input}
                    aria-label={t("link.url")}
                    disabled={!!target}
                    maxLength={LINK_MAX_LENGTH}
                    className={control}
                    value={address}
                    title={local ? t("link.local") : t("link.placeholder")}
                    aria-invalid={!!error}
                    onChange={(e) =>
                      update({
                        url: local
                          ? "#draw?" + new URLSearchParams({ [type]: e.target.value }).toString()
                          : e.target.value,
                      })
                    }
                  />
                  <button
                    type="button"
                    disabled
                    className="h-6 w-16 shrink-0 rounded-md border border-border text-disabled"
                  >
                    {t("link.browse")}
                  </button>
                </label>
                <label className="flex items-center gap-1">
                  <span className="w-16 shrink-0">{t("link.page")}</span>
                  <select
                    className={control}
                    disabled={!target}
                    value={target?.page ?? ""}
                    onChange={(e) =>
                      update({ url: localPageLink(e.target.value, "", target?.zoom) })
                    }
                  >
                    <option disabled value="" />
                    {pages.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.name}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="flex items-center gap-1">
                  <span className="w-16 shrink-0">{t("link.shape")}</span>
                  <select
                    className={control}
                    disabled={!target}
                    value={target?.shape ?? ""}
                    onChange={(e) =>
                      target &&
                      update({ url: localPageLink(target.page, e.target.value, target.zoom) })
                    }
                  >
                    <option value="">{target ? t("fields.none") : ""}</option>
                    {items?.map((item) => (
                      <option key={item.id} value={item.id}>
                        {item.shape_number != null &&
                          t("status.shapeId") + " " + item.shape_number + " · "}
                        {item.raw_text?.trim() ||
                          (item.shape ? t("shape." + item.shape) : t("ribbon." + item.kind))}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="flex items-center gap-1">
                  <span className="w-16 shrink-0">{t("link.zoom")}</span>
                  <select
                    className={control}
                    disabled={!target}
                    value={target?.zoom ?? ""}
                    onChange={(e) =>
                      target &&
                      update({ url: localPageLink(target.page, target.shape, e.target.value) })
                    }
                  >
                    <option value="">{t("link.normal")}</option>
                    {[50, 75, 100, 125, 150, 200, 300, 400].map((n) => (
                      <option key={n} value={n}>
                        {n}%
                      </option>
                    ))}
                  </select>
                </label>
                <label className="flex items-center gap-1">
                  <span className="w-16 shrink-0">{t("link.description")}</span>
                  <input
                    className={control}
                    value={current.description}
                    maxLength={200}
                    onChange={(e) => update({ description: e.target.value })}
                  />
                </label>
              </div>
              <div
                role="listbox"
                aria-label={t("link.targets")}
                className="mt-4 h-28 overflow-auto rounded-md border border-border p-1"
              >
                {list.map((entry, i) => (
                  <button
                    type="button"
                    role="option"
                    aria-selected={i === index}
                    key={i}
                    title={entry.url}
                    onClick={() => {
                      pick(i);
                      fail("");
                    }}
                    className={cn(
                      "block h-7 w-full truncate rounded-md px-3 text-left hover:bg-menu-hover",
                      index === i && "bg-menu-hover",
                    )}
                  >
                    {entry.description || fallback(i)}
                  </button>
                ))}
              </div>
              <div className="mt-1 flex h-7 gap-2">
                <button
                  type="button"
                  className="rounded-md px-1 hover:bg-menu-hover"
                  aria-label={t("link.add")}
                  disabled={list.length >= 64}
                  onClick={() => {
                    setList([...list, { url: "", description: fallback(list.length) }]);
                    pick(list.length);
                    fail("");
                  }}
                >
                  <CirclePlus size={18} />
                </button>
                <button
                  type="button"
                  className="rounded-md px-1 hover:bg-menu-hover"
                  aria-label={t(list.length === 1 ? "link.remove" : "link.removeRow")}
                  onClick={remove}
                >
                  <Trash2 size={17} />
                </button>
              </div>
              <div className="mt-4 border-t border-border pt-3">
                <div className="mb-1 font-medium">{t("link.actions")}</div>
                <p className="mb-2 text-muted-foreground">{t("link.actionsHint")}</p>
                {actions.length > 0 && (
                  <ul className="mb-2 flex flex-col gap-1" aria-label={t("link.actions")}>
                    {actions.map((action, i) => {
                      const layer =
                        action.kind === "show_layer"
                          ? scene?.page.layers.find((entry) => entry.id === action.layer)
                          : undefined;
                      const groups = Array.from(
                        new Set(
                          (scene?.items ?? [])
                            .map((item) => item.group_id)
                            .filter((id): id is string => !!id),
                        ),
                      );
                      const text =
                        action.kind === "show_layer"
                          ? `${t(action.visible ? "link.showLayer" : "link.hideLayer")} · ${layer?.name || t("link.defaultLayer")}`
                          : `${t(action.collapsed ? "link.collapseGroup" : "link.expandGroup")} · ${t("link.groupOption", { n: groups.indexOf(action.group) + 1 })}`;
                      return (
                        <li
                          key={i}
                          className="flex items-center gap-1 rounded-sm bg-secondary px-2 py-1"
                        >
                          <span className="min-w-0 flex-1 truncate">{text}</span>
                          <button
                            type="button"
                            aria-label={t("link.removeAction")}
                            className="rounded-sm p-0.5 hover:bg-menu-hover"
                            onClick={() => setActions(actions.filter((_, j) => j !== i))}
                          >
                            <Trash2 size={14} />
                          </button>
                        </li>
                      );
                    })}
                  </ul>
                )}
                <select
                  aria-label={t("link.addAction")}
                  className={control}
                  value={actionPick}
                  onChange={(e) => {
                    const value = e.target.value;
                    setActionPick("");
                    if (!value) return;
                    const [kind, id, flag] = value.split(":");
                    if (kind === "layer") {
                      setActions([
                        ...actions,
                        { kind: "show_layer", layer: id!, visible: flag === "show" },
                      ]);
                    } else {
                      setActions([
                        ...actions,
                        { kind: "collapse_group", group: id!, collapsed: flag === "collapse" },
                      ]);
                    }
                  }}
                >
                  <option value="">{t("link.addAction")}</option>
                  {(scene?.page.layers ?? [])
                    .filter((layer) => layer.id !== null)
                    .flatMap((layer) => [
                      <option key={`show:${layer.id}`} value={`layer:${layer.id}:show`}>
                        {t("link.showLayer")} · {layer.name}
                      </option>,
                      <option key={`hide:${layer.id}`} value={`layer:${layer.id}:hide`}>
                        {t("link.hideLayer")} · {layer.name}
                      </option>,
                    ])}
                  {Array.from(
                    new Set(
                      (scene?.items ?? [])
                        .map((item) => item.group_id)
                        .filter((id): id is string => !!id),
                    ),
                  ).flatMap((group, i) => [
                    <option key={`collapse:${group}`} value={`group:${group}:collapse`}>
                      {t("link.collapseGroup")} · {t("link.groupOption", { n: i + 1 })}
                    </option>,
                    <option key={`expand:${group}`} value={`group:${group}:expand`}>
                      {t("link.expandGroup")} · {t("link.groupOption", { n: i + 1 })}
                    </option>,
                  ])}
                </select>
              </div>
            </div>
          </div>
        )}
        {error ? (
          <p role="alert" className="text-destructive">
            {error}
          </p>
        ) : (
          local && <p className="text-muted-foreground">{t("link.local")}</p>
        )}
        {footer}
      </form>
    </Modal>
  );
}
