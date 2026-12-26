import { selectionKinds } from "./drawingTools";
import { hasSelectableKind, canSaveSymbol } from "@/lib/selectionCaps";
import { shortcutCommands } from "./commandSearch";
import { pasteAvailable, toggleBrush } from "./clipboardTools";
import { Fragment, createContext, useContext, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useTranslation } from "react-i18next";
import { Keyboard, BookOpen, Sparkles } from "lucide-react";
import { Icon } from "@/components/icons/Icon";
import { Button } from "@/components/ui/button";
import { Modal } from "@/components/ui/Modal";
import { ProjectContext } from "@/components/Projects";
import { useEditorActions, type EditorActions } from "@/lib/editorActions";
import { appSettingsGet, appSettingsSet } from "@/lib/ipc";
import {
  EDITOR_SHORTCUTS,
  PASTE_SPECIAL,
  SLIDESHOW_SHORTCUTS,
  groupShortcuts,
  formatCombo,
  isMacPlatform,
} from "@/lib/shortcuts";
import { SHORTCUTS } from "@/lib/styleOptions";
import type { AppSettings } from "@/lib/types/bindings/AppSettings";
import { RibbonMenu, type RibbonMenuTriggerProps } from "./RibbonMenu";
import { TableInsertDialog } from "./TablePicker";

type Keys = NonNullable<AppSettings["key_bindings"]>;
type Command = [string, string, (actions: EditorActions) => void];
const basic: Command[] = [
  ["brush", "ribbon.formatPainter", toggleBrush],
  ...selectionKinds.map<Command>(([kind, key]) => [
    kind === "connector" ? "lines" : kind + "s", key,
    (a) => { if (hasSelectableKind(a.scene, kind)) a.selectByKind([kind]); },
  ]),
  ["symbol", "ribbon.saveSymbol", (a) => {
    if (canSaveSymbol(a.scene)) a.saveSelectionAsSymbol();
  }],
];
// 设置库中的旧标识保持不变，新增操作直接沿用命令表标识。
const legacy: Record<string, string> = {
  "insert.blankPage": "page", "insert.picture": "image", "insert.chart": "chart",
  "insert.map": "map", "insert.formula": "formula", "insert.qr": "qr",
  "insert.timeline": "timeline", "insert.mermaid": "mermaid", "insert.text": "vector",
  "insert.vertical": "vertical", "insert.comments": "comment",
};
const extra: Command[] = [["pencil", "ribbon.pencil", (a) => a.setDrawTool("pencil")]];
const commands = new Map(shortcutCommands.map((c) => [legacy[c.id] ?? c.id, c]));
const sections = [
  "helpMenu.basic", "helpMenu.insert", "ribbon.groups.tools", "ribbon.groups.font",
  "ribbon.groups.arrange", "tabs.symbols", "tabs.view", "tabs.advanced", "qat.export",
];
type BindingRow = { id: string; labelKey: string; keywords?: string[] };
const groups = new Map(sections.map((key) => [key, [] as BindingRow[]]));
for (const [id, labelKey] of basic) groups.get("helpMenu.basic")!.push({ id, labelKey });
for (const [id, entry] of commands) {
  const group = entry.tab === "insert" ? "helpMenu.insert" :
    entry.tab === "home" ? entry.groupKey : "tabs." + entry.tab;
  groups.get(group)!.push({ id, labelKey: entry.labelKey, keywords: entry.keywords });
}
groups.get("helpMenu.insert")!.push({ id: "table", labelKey: "ribbon.table" });
for (const [id, labelKey] of extra) groups.get("ribbon.groups.tools")!.push({ id, labelKey });
const fixed = [
  ["new", "mod+n"],
  ["open", "mod+o"],
  ["save", "mod+s"],
  ["saveAs", "mod+shift+s"],
  ["closeDocument", "mod+w"],
  ["print", "mod+p"],
];
const reserved = new Set([
  ...EDITOR_SHORTCUTS.map((s) => s.combo.join("+")),
  ...fixed.map(([, combo]) => combo),
  ...Object.values(SHORTCUTS).map(
    (spec) => ("shift" in spec ? "mod+shift+" : "mod+") + spec.key.toLowerCase(),
  ),
  "mod+b",
  "mod+i",
  "mod+u",
  "mod+f",
  "mod+shift+f",
  "mod+tab",
  "mod+shift+tab",
  "f4",
  "f5",
  "shift+f5",
  "mod+q",
  "mod+t",
  "mod+shift+t",
  PASTE_SPECIAL,
]);
function keyOf(e: KeyboardEvent) {
  if (e.isComposing || e.getModifierState("AltGraph") || (e.metaKey && e.ctrlKey)) return "";
  const key = /^(Key[A-Z]|Digit\d)$/.test(e.code)
    ? e.code.replace(/^(Key|Digit)/, "").toLowerCase()
    : e.key.toLowerCase();
  if (
    !/^(f([1-9]|1[0-2])|[a-z0-9])$/.test(key) ||
    (!e.metaKey && !e.ctrlKey && !e.altKey && key.length === 1)
  )
    return "";
  return [
    e.ctrlKey || e.metaKey ? "mod" : "",
    e.altKey ? "alt" : "",
    e.shiftKey ? "shift" : "",
    key,
  ]
    .filter(Boolean)
    .join("+");
}
function Trigger({ label, toggle, open }: RibbonMenuTriggerProps) {
  return (
    <button
      className="flex items-center h-6 px-1 rounded-sm hover:bg-background aria-expanded:bg-background"
      onClick={toggle}
      aria-label={label}
      title={label}
      aria-expanded={open}
      aria-haspopup="menu"
    >
      <Icon name="help" size={16} />
      <Icon name="menuTriangle" size={10} className="text-tertiary" />
    </button>
  );
}

type HelpDialog = "keys" | "news" | "table" | null;
export const HelpDialogContext = createContext<{
  dialog: HelpDialog;
  show: (next: HelpDialog) => void;
} | null>(null);

export function HelpMenu({ goHome, openSettings }: {
  goHome: () => void;
  openSettings?: () => void;
}) {
  const { t } = useTranslation();
  const files = useContext(ProjectContext);
  const actions = useEditorActions();
  const [localDialog, setLocalDialog] = useState<HelpDialog>(null);
  const { dialog, show } = useContext(HelpDialogContext) ?? { dialog: localDialog, show: setLocalDialog };
  const [bindings, setBindings] = useState<Keys>([]);
  const [loaded, setLoaded] = useState(false);
  const request = useRef(0);
  const close = () => show(null);
  const doc = actions.scene?.doc.id;
  useEffect(() => {
    if (!doc) return;
    let live = true;
    const generation = ++request.current;
    appSettingsGet()
      .then((settings) => {
        if (live && request.current === generation) {
          setBindings(settings.key_bindings ?? []);
          setLoaded(true);
        }
      })
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [doc]);
  useEffect(() => {
    if (!doc || dialog) return;
    function handle(e: KeyboardEvent) {
      if (
        e.defaultPrevented ||
        e.isComposing || e.keyCode === 229 ||
        (e.target instanceof Element &&
          e.target.closest("input,textarea,select,[contenteditable],[role=dialog],[role=menu]")) ||
        document.querySelector("[aria-modal=true],[role=menu],[data-context-menu],[data-slideshow]")
      )
        return;
      const combo = keyOf(e);
      if (!combo) return;
      let run: (() => void) | undefined;
      if (combo === "mod+n") run = actions.newDocument;
      else if (combo === "mod+o") run = actions.openDocument ?? undefined;
      else if (combo === "mod+p") run = actions.print;
      else if (combo === "f12" && files) run = () => files.save(true);
      else if (combo === PASTE_SPECIAL && pasteAvailable(actions)) run = actions.openPasteSpecial;
      else if (!reserved.has(combo)) {
        const id = bindings.find(([, key]) => key === combo)?.[0];
        if (id === "table") run = () => show("table");
        else if (id) {
          const command = commands.get(id);
          if (command) {
            run = () => {
              if (!command.available || command.available(actions, files))
                command.run?.({ actions, files, goHome, openSettings: () => openSettings?.() });
            };
          } else {
            const entry = [...basic, ...extra].find(([name]) => name === id);
            if (entry) run = () => entry[2](actions);
          }
        }
      }
      if (run) {
        e.preventDefault();
        e.stopImmediatePropagation();
        if (!e.repeat) run();
      }
    }
    window.addEventListener("keydown", handle, true);
    return () => window.removeEventListener("keydown", handle, true);
  }, [doc, dialog, actions, bindings, files, show, goHome, openSettings]);
  return (
    <>
      <RibbonMenu
        label={t("helpMenu.title")}
        align="end"
        trigger={Trigger}
        items={[
          {
            iconNode: <Keyboard size={16} />,
            label: t("helpMenu.keys"),
            onPick: () => show("keys"),
          },
          {
            iconNode: <BookOpen size={16} />,
            label: t("helpMenu.guide"),
            onPick: () => actions.openPanel("guide"),
          },
          {
            iconNode: <Sparkles size={16} />,
            label: t("helpMenu.news"),
            onPick: () => show("news"),
          },
        ]}
      />
      {dialog === "news" && createPortal(
        <Modal
          title={t("helpMenu.news")}
          onClose={close}
          centeredTitle
          className="w-96 max-w-full max-h-full"
        >
          <div className="space-y-4 overflow-auto px-6 pb-6 text-sm">
            {["newBody", "toolsBody", "aiBody"].map((id) => (
              <p key={id}>{t(`helpMenu.${id}`)}</p>
            ))}
          </div>
        </Modal>,
        document.body,
      )}
      {dialog === "keys" && createPortal(
        <KeysDialog
          close={close}
          initial={bindings}
          ready={loaded}
          reload={async () => {
            const generation = ++request.current;
            const settings = await appSettingsGet();
            const next = settings.key_bindings ?? [];
            if (request.current === generation) {
              setBindings(next);
              setLoaded(true);
            }
            return next;
          }}
          save={async (keys) => {
            const settings = await appSettingsGet();
            const updated = await appSettingsSet({ ...settings, key_bindings: keys });
            setBindings(updated.key_bindings ?? []);
          }}
        />,
        document.body,
      )}
      {dialog === "table" && (
        <TableInsertDialog
          open
          onClose={close}
          onInsert={(rows, cols, header) => {
            close();
            actions.insertTable(rows, cols, header);
          }}
        />
      )}
    </>
  );
}

function KeysDialog({
  initial,
  ready,
  save,
  close,
  reload,
}: {
  initial: Keys;
  ready: boolean;
  save: (keys: Keys) => Promise<void>;
  close: () => void;
  reload: () => Promise<Keys>;
}) {
  const { t } = useTranslation();
  const [draft, setDraft] = useState<Keys | null>(null);
  const [question, ask] = useState<"defaults" | "leave" | null>(null);
  const [query, setQuery] = useState("");
  const [selected, select] = useState("");
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const mac = isMacPlatform();
  const label = (id: string) => t(`helpMenu.${id}`);
  const reset = () => {
    ask(null);
    setQuery("");
    setDraft(null);
    select("");
    setError("");
  };
  const leave = () => {
    if (saving) return;
    if (!draft) return close();
    const bindings = (keys: Keys) => keys.map(([id, key]) => JSON.stringify([id, key])).sort();
    const saved = bindings(initial);
    if (initial.length !== draft.length || bindings(draft).some((pair, i) => saved[i] !== pair))
      ask("leave");
    else reset();
  };
  async function customize() {
    setError("");
    if (ready) {
      setDraft(initial);
      return;
    }
    setSaving(true);
    try {
      setDraft(await reload());
    } catch {
      setError("error");
    } finally {
      setSaving(false);
    }
  }
  async function commit() {
    if (!draft || saving) return;
    ask(null);
    setSaving(true);
    try {
      await save(draft);
      reset();
    } catch {
      setError("error");
    } finally {
      setSaving(false);
    }
  }
  const heading = (id: string) => (
    <h3 className="flex items-center gap-2 h-10 my-2 text-sm font-bold before:block before:w-1 before:h-3 before:rounded-sm before:bg-primary">
      {t(id)}
    </h3>
  );
  const row = (name: string, combos: readonly string[], id?: string) => {
    const record = !!draft && !!id;
    const content = (
      <>
        <span className="flex items-center gap-3 min-w-0 w-1/2 pr-6">
          <span className="truncate">{name}</span>
          <span className="flex-1 border-t border-dashed border-border" />
        </span>
        <span className="-ml-3 flex flex-1 flex-wrap items-center gap-1.5">
          {combos.map((combo, index) => (
            <Fragment key={combo}>
              {index > 0 && (
                <span aria-hidden className="px-1">
                  /
                </span>
              )}
              {formatCombo(combo.split("+"), mac)
                .split(" ")
                .map((key, i) => (
                  <kbd
                    key={i}
                    className="inline-flex items-center justify-center rounded-md border border-border bg-background text-foreground h-6 min-w-6 px-1 font-sans"
                  >
                    {key}
                  </kbd>
                ))}
            </Fragment>
          ))}
        </span>
      </>
    );
    const cls = "flex items-center text-xs min-h-9 py-1 px-2.5 w-full";
    return record ? (
      <button
        key={id}
        type="button"
        aria-label={name}
        aria-pressed={id === selected}
        onFocus={() => {
          select(id);
          setError("");
        }}
        // WebKit 点击按钮默认不聚焦，录制的按键必须交给当前行。
        onClick={(event) => event.currentTarget.focus({ preventScroll: true })}
        className={
          cls + " rounded-md hover:bg-menu-hover aria-pressed:bg-accent aria-pressed:text-primary"
        }
        onKeyDown={(e) => {
          if (
            e.nativeEvent.isComposing ||
            ["Tab", "Escape", "Control", "Meta", "Alt", "Shift"].includes(e.key)
          )
            return;
          e.preventDefault();
          e.stopPropagation();
          const combo = keyOf(e.nativeEvent);
          const rest = draft.filter(([key]) => key !== id);
          if (e.key === "Backspace") {
            setDraft(rest);
            setError("");
            return;
          }
          if (!combo) {
            setError("invalid");
            return;
          }
          if (reserved.has(combo) || combo === "f12" || rest.some(([, key]) => key === combo)) {
            setError("conflict");
            return;
          }
          setDraft([...rest, [id, combo]]);
          setError("");
        }}
      >
        {content}
      </button>
    ) : (
      <div key={id ?? name} className={cls}>
        {content}
      </div>
    );
  };
  const needle = query.trim().toLowerCase();
  const matching = [...groups].map(([title, rows]) => ({
    title,
    rows: rows.filter(({ labelKey, keywords }) =>
      !needle || [t(title), t(labelKey), ...(keywords ?? [])].join(" ").toLowerCase().includes(needle)),
  })).filter(({ rows }) => rows.length);
  const editable = (rows: BindingRow[]) =>
    rows.map(({ id, labelKey: key }) =>
      row(
        t(key),
        (draft ?? initial).filter(([name]) => name === id).map(([, combo]) => combo),
        id,
      ),
    );
  const group = (commands: typeof EDITOR_SHORTCUTS) =>
    groupShortcuts(commands).map((r) =>
      row(
        t(`panel.shortcut.${r.id}`),
        r.combos.map((combo) => combo.join("+")),
      ),
    );
  const editor = (
    <Modal
      title={label(draft ? "customize" : "keys")}
      centeredTitle
      onClose={leave}
      className="w-keys-width h-keys-height max-w-full max-h-full"
    >
      <div className="flex flex-wrap items-center justify-end px-6 pt-2 pb-5 gap-3">
        {draft ? (
          <>
            <div className="w-full text-xs text-muted-foreground">
              <p>{label("how")}</p>
              <p>{label("remove")}</p>
            </div>
            <input type="search" aria-label={label("search")} placeholder={label("search")}
              value={query} disabled={saving}
              onChange={(e) => { setQuery(e.target.value); select(""); setError(""); }}
              className="h-8 flex-1 min-w-32 rounded-md border border-border bg-background px-2 text-xs" />
            <Button
              size="sm"
              variant="outline"
              disabled={saving || draft.length === 0}
              onClick={() => ask("defaults")}
            >
              {label("defaults")}
            </Button>
            <Button size="sm" variant="outline" disabled={saving} onClick={leave}>
              {label("back")}
            </Button>
            <Button size="sm" disabled={saving} onClick={() => void commit()}>
              {label("save")}
            </Button>
          </>
        ) : (
          <Button
            size="sm"
            variant="outline"
            disabled={saving}
            onClick={() => void customize()}
          >
            {label("customize")}
          </Button>
        )}
        {error && (
          <span role="alert" className="text-destructive text-xs">
            {label(error)}
          </span>
        )}
      </div>
      <fieldset
        key={draft ? "edit" : "view"}
        disabled={saving}
        className="min-h-0 flex-1 overflow-auto overscroll-contain px-6 pb-6"
      >
        {matching.map(({ title, rows }) => (
          <Fragment key={title}>
            {heading(title)}
            {!draft && title === "helpMenu.basic" && (
              <>
                {fixed.map(([id, combo]) =>
                  row(t(`qat.fileMenu.${id}`), id === "saveAs" ? ["f12", combo] : [combo]),
                )}
                {row(t("ribbon.clipboard.pasteSpecialTitle"), [PASTE_SPECIAL])}
                {group(EDITOR_SHORTCUTS)}
              </>
            )}
            {editable(rows)}
          </Fragment>
        ))}
        {!matching.length && <p role="status" className="text-xs text-muted-foreground">{t("qat.searchNone")}</p>}
        {!draft && heading("helpMenu.slides")}
        {!draft && group(SLIDESHOW_SHORTCUTS)}
      </fieldset>
    </Modal>
  );
  return (
    <>
      {editor}
      {question && (
        <Modal
          title={label(question === "defaults" ? "resetTitle" : "saveChanges")}
          onClose={() => ask(null)}
          className="w-dialog-w max-w-full"
        >
          {question === "defaults" && <p className="px-6 pb-4 text-sm">{label("resetHint")}</p>}
          <div className="flex flex-wrap justify-end gap-2 px-6 pb-5">
            <Button size="sm" variant="outline" onClick={() => ask(null)}>
              {t("common.cancel")}
            </Button>
            {question === "defaults" ? (
              <Button
                size="sm"
                onClick={() => {
                  ask(null);
                  setDraft([]);
                  setError("");
                  select("");
                }}
              >
                {label("defaults")}
              </Button>
            ) : (
              <>
                <Button size="sm" variant="outline" onClick={reset}>{label("discard")}</Button>
                <Button size="sm" onClick={() => void commit()}>{label("save")}</Button>
              </>
            )}
          </div>
        </Modal>
      )}
    </>
  );
}
