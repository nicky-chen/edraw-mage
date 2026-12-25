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
  ["lines", "menu.selectAllConnectors", (a) => a.selectByKind(["connector"])],
  ["shapes", "menu.selectAllShapes", (a) => a.selectByKind(["shape"])],
  ["texts", "menu.selectAllTexts", (a) => a.selectByKind(["text"])],
  ["symbol", "ribbon.saveSymbol", (a) => a.saveSelectionAsSymbol()],
];
const insertion: Command[] = [
  ["page", "ribbon.blankPage", (a) => a.addPage()],
  ["image", "ribbon.image", (a) => a.insertImage()],
  ["chart", "ribbon.chart", (a) => a.openMaterials("chart")],
  ["map", "ribbon.map", (a) => a.openMap()],
  ["formula", "ribbon.formula", (a) => a.openFormula()],
  ["qr", "ribbon.qr", (a) => a.openQrCode()],
  ["timeline", "ribbon.timeline", (a) => a.openTimeline()],
  ["mermaid", "ribbon.codeDiagram", (a) => a.openMermaid()],
  ["vector", "ribbon.vectorText", (a) => a.openVectorText()],
  ["vertical", "ribbon.verticalText", (a) => a.openVertical()],
  ["comment", "ribbon.comment", (a) => a.toggleComments()],
];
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

export function HelpMenu() {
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
        else {
          const entry = [...basic, ...insertion].find(([name]) => name === id);
          if (entry) run = () => entry[2](actions);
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
  }, [doc, dialog, actions, bindings, files, show]);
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
  const [selected, select] = useState("");
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const mac = isMacPlatform();
  const label = (id: string) => t(`helpMenu.${id}`);
  const reset = () => {
    setDraft(null);
    select("");
    setError("");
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
    if (!draft) return;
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
      {label(id)}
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
  const editable = (commands: string[][]) =>
    commands.map(([id, key]) =>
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
  return (
    <Modal
      title={label(draft ? "customize" : "keys")}
      centeredTitle
      onClose={() => {
        if (!saving) {
          if (draft) reset();
          else close();
        }
      }}
      className="w-keys-width h-keys-height max-w-full max-h-full"
    >
      <div className="flex flex-wrap items-center justify-end px-6 pt-2 pb-5 gap-3">
        {draft ? (
          <>
            <div className="w-full text-xs text-muted-foreground">
              <p>{label("how")}</p>
              <p>{label("remove")}</p>
            </div>
            <Button
              size="sm"
              variant="outline"
              disabled={saving}
              onClick={() => {
                setDraft([]);
                setError("");
              }}
            >
              {label("defaults")}
            </Button>
            <Button size="sm" variant="outline" disabled={saving} onClick={reset}>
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
        {heading("basic")}
        {!draft &&
          fixed.map(([id, combo]) =>
            row(t(`qat.fileMenu.${id}`), id === "saveAs" ? ["f12", combo] : [combo]),
          )}
        {!draft && row(t("ribbon.clipboard.pasteSpecialTitle"), [PASTE_SPECIAL])}
        {!draft && group(EDITOR_SHORTCUTS)}
        {editable(basic.map(([id, key]) => [id, key]))}
        {heading("insert")}
        {editable([...insertion.map(([id, key]) => [id, key]), ["table", "ribbon.table"]])}
        {!draft && heading("slides")}
        {!draft && group(SLIDESHOW_SHORTCUTS)}
      </fieldset>
    </Modal>
  );
}
