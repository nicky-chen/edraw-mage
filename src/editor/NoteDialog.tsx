import { FontFamilyCombo, FontSizeCombo, ColorMenuButton } from "@/ribbon/fontGroup";
import { RibbonMenu, RibbonMenuIconItem, type RibbonMenuTriggerProps } from "@/ribbon/RibbonMenu";
import documentColors from "@/lib/documentColors.json";
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  ChevronDown,
  Undo2,
  Redo2,
  Bold,
  Italic,
  Underline,
  Strikethrough,
  AlignLeft,
  AlignCenter,
  AlignRight,
  List,
  ListOrdered,
  IndentDecrease,
  IndentIncrease,
  Image,
  CalendarDays,
  type LucideIcon,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Modal } from "@/components/ui/Modal";
import { NOTE_MAX_LENGTH } from "@/lib/linkRules";
import { useEditorActions } from "@/lib/editorActions";
import { chooseImage, readImagePick } from "@/lib/imageAssets";
import { assetUpload } from "@/lib/ipc";
import type { NoteContent } from "@/lib/types/bindings/NoteContent";
import { restoreNote, serializeNote } from "@/lib/noteContent";

function NoteTrigger({
  label,
  open,
  toggle,
  glyph: Glyph,
  insert,
}: RibbonMenuTriggerProps & { glyph: LucideIcon; insert?: () => void }) {
  const { t } = useTranslation();
  return (
    <div className="flex h-7 items-center rounded-sm hover:bg-menu-hover">
      {insert && (
        <button
          type="button"
          title={label}
          aria-label={label}
          className="flex h-full w-5 items-center justify-center hover:bg-border"
          onClick={() => {
            if (open) toggle();
            insert();
          }}
        >
          <Glyph size={18} />
        </button>
      )}
      <button
        type="button"
        aria-expanded={open}
        aria-haspopup="menu"
        title={label}
        aria-label={insert ? t("ribbon.moreOptionsNamed", { name: label }) : label}
        onClick={toggle}
        className="flex h-full items-center justify-center rounded-sm px-0.5 aria-expanded:bg-menu-hover"
      >
        {!insert && <Glyph size={18} />}
        <ChevronDown size={10} />
      </button>
    </div>
  );
}
function dateText(date: Date) {
  const num = (n: number) => String(n).padStart(2, "0");
  return date.getFullYear() + "-" + num(date.getMonth() + 1) + "-" + num(date.getDate());
}
const tools: [string, string, LucideIcon][] = [
  ["bold", "ribbon.bold", Bold],
  ["italic", "ribbon.italic", Italic],
  ["underline", "ribbon.underline", Underline],
  ["strikeThrough", "ribbon.strike", Strikethrough],
];
const align = [
  ["justifyLeft", "left", AlignLeft],
  ["justifyCenter", "center", AlignCenter],
  ["justifyRight", "right", AlignRight],
] as const;

export function NoteDialog({
  initial,
  content,
  onApply,
  onClose,
}: {
  initial: string | null;
  content?: NoteContent;
  onApply: (note: string | null, content?: NoteContent) => Promise<void>;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const { fonts, loadFonts } = useEditorActions();
  const box = useRef<HTMLDivElement>(null);
  const selection = useRef<Range | null>(null);
  const [error, fail] = useState("");
  const [busy, wait] = useState(false);
  const [active, mark] = useState<string[]>([]);
  const [history, setHistory] = useState({ undo: false, redo: false });
  const [ink, setInk] = useState<string | null>(null);
  const [highlight, setHighlight] = useState<string | null>(null);
  function updateHistory() {
    setHistory({
      undo: document.queryCommandEnabled?.("undo") ?? false,
      redo: document.queryCommandEnabled?.("redo") ?? false,
    });
  }
  const [font, setFont] = useState("Microsoft YaHei UI");
  const [size, setSize] = useState(10.5);
  const [original] = useState({ content, initial });
  const alt = t("note.picture");
  const missing = t("note.imageError");
  useEffect(() => {
    const root = box.current;
    if (!root) return;
    restoreNote(root, original.initial ?? "", original.content, alt, () => fail(missing));
    root.focus();
    const end = document.createRange();
    end.selectNodeContents(root);
    end.collapse(false);
    const sel = window.getSelection();
    sel?.removeAllRanges();
    sel?.addRange(end);
    function remember() {
      const current = window.getSelection();
      if (
        !current?.rangeCount ||
        !root?.contains(current.anchorNode) ||
        !root.contains(current.focusNode)
      )
        return;
      selection.current = current.getRangeAt(0).cloneRange();
      mark(tools.map(([cmd]) => cmd).filter((cmd) => document.queryCommandState?.(cmd)));
    }
    remember();
    document.addEventListener("selectionchange", remember);
    return () => document.removeEventListener("selectionchange", remember);
  }, [original, alt, missing]);
  function command(cmd: string, value?: string) {
    if (cmd === "picture") return void addImage();
    const root = box.current;
    if (!root) return;
    const range = selection.current;
    root.focus();
    if (range && root.contains(range.commonAncestorContainer)) {
      const sel = window.getSelection();
      sel?.removeAllRanges();
      sel?.addRange(range);
    }
    document.execCommand(cmd, false, value);
    if (cmd === "fontSize") applySize();
    const sel = window.getSelection();
    if (sel?.rangeCount && root.contains(sel.anchorNode))
      selection.current = sel.getRangeAt(0).cloneRange();
    mark(tools.map(([key]) => key).filter((key) => document.queryCommandState(key)));
    updateHistory();
  }
  const sizeRef = useRef(size);
  function applySize() {
    box.current?.querySelectorAll<HTMLElement>('font[size="7"]').forEach((el) => {
      el.removeAttribute("size");
      el.style.fontSize = sizeRef.current + "pt";
    });
  }
  async function addImage() {
    try {
      wait(true);
      const image = await chooseImage();
      if (!image || !box.current) return;
      const data = await readImagePick(image);
      const uploaded = await assetUpload(data);
      const node = document.createElement("img");
      node.dataset.asset = uploaded.id;
      node.src = data.data_url;
      node.alt = alt;
      command("insertHTML", node.outerHTML);
    } catch (e) {
      fail(String(e));
    } finally {
      wait(false);
    }
  }
  async function submit(remove = false) {
    if (!box.current || busy) return;
    const root = box.current;
    const rich = serializeNote(root);
    const note = remove
      ? ""
      : (root.innerText ?? root.textContent ?? "").trim() || (rich.pictures.length ? alt : "");
    if (!remove && ([...note].length > NOTE_MAX_LENGTH || rich.pictures.length > 32)) {
      fail(t("note.limit"));
      return;
    }
    wait(true);
    try {
      if (note && root.querySelector("*")) await onApply(note, rich);
      else await onApply(note || null);
      onClose();
    } catch (e) {
      fail(String(e));
    } finally {
      wait(false);
    }
  }
  function tool(cmd: string, label: string, Glyph: LucideIcon) {
    return (
      <button
        key={cmd}
        type="button"
        title={label}
        aria-label={label}
        aria-pressed={active.includes(cmd)}
        disabled={
          cmd === "undo"
            ? !history.undo
            : cmd === "redo"
              ? !history.redo
              : cmd === "picture" && busy
        }
        className="flex h-7 w-7 shrink-0 items-center justify-center rounded-sm hover:bg-menu-hover aria-pressed:bg-accent aria-pressed:text-primary disabled:text-disabled"
        onMouseDown={(e) => e.preventDefault()}
        onClick={() => command(cmd)}
      >
        <Glyph size={18} />
      </button>
    );
  }
  const [today, setToday] = useState(() => new Date());
  const dates = [...new Set([dateText(today), today.toLocaleDateString(), today.toLocaleString()])];
  return (
    <Modal
      centeredTitle
      title={t(initial ? "note.edit" : "note.insert")}
      className="h-note-height max-h-full w-note-width max-w-full"
      onClose={onClose}
    >
      <div className="flex min-h-0 flex-1 flex-col px-6 pb-6">
        <div
          title={t("note.title")}
          role="toolbar"
          aria-label={t("note.toolbar")}
          className="note-toolbar mb-4 flex shrink-0 flex-wrap items-center justify-between gap-y-1 pt-1 text-xs"
        >
          {tool("undo", t("qat.undo"), Undo2)}
          {tool("redo", t("qat.redo"), Redo2)}
          <div className="w-32">
            <FontFamilyCombo
              value={font}
              fonts={fonts}
              onOpen={loadFonts}
              disabled={false}
              onPick={(f) => {
                setFont(f);
                command("fontName", f);
              }}
            />
          </div>
          <FontSizeCombo
            value={size}
            disabled={false}
            onPick={(s) => {
              setSize(s);
              sizeRef.current = s;
              command("fontSize", "7");
            }}
          />
          {tools.map(([cmd, key, Glyph]) => tool(cmd, t(key), Glyph))}
          <ColorMenuButton
            label={t("ribbon.fontColor")}
            look="bar"
            disabled={false}
            value={ink}
            onChange={(c) => {
              if (c) {
                setInk(c);
                command("foreColor", c);
              }
            }}
          />
          <RibbonMenu
            trigger={NoteTrigger}
            triggerProps={{ glyph: AlignLeft }}
            label={t("ribbon.textAlign")}
          >
            {align.map(([cmd, key, Glyph]) => (
              <RibbonMenuIconItem
                key={cmd}
                iconNode={<Glyph size={16} />}
                label={t("fields." + key)}
                onPick={() => command(cmd)}
              />
            ))}
          </RibbonMenu>
          <RibbonMenu
            trigger={NoteTrigger}
            triggerProps={{ glyph: List }}
            label={t("ribbon.listStyle")}
          >
            <RibbonMenuIconItem
              iconNode={<List size={16} />}
              label={t("ribbon.bullets")}
              onPick={() => command("insertUnorderedList")}
            />
            <RibbonMenuIconItem
              iconNode={<ListOrdered size={16} />}
              label={t("ribbon.numbering")}
              onPick={() => command("insertOrderedList")}
            />
          </RibbonMenu>
          {tool("outdent", t("note.outdent"), IndentDecrease)}
          {tool("indent", t("note.indent"), IndentIncrease)}
          <ColorMenuButton
            label={t("ribbon.highlight")}
            look="swatch"
            value={highlight}
            disabled={false}
            allowNone
            noneLabel={t("ribbon.menu.noHighlight")}
            themeColors={documentColors.highlight.theme}
            standardColors={documentColors.highlight.presets}
            onChange={(c) => {
              setHighlight(c);
              command("hiliteColor", c ?? "transparent");
            }}
          />
          {tool("picture", alt, Image)}
          <RibbonMenu
            label={t("note.today")}
            trigger={NoteTrigger}
            triggerProps={{
              glyph: CalendarDays,
              insert: () => command("insertText", dateText(new Date())),
            }}
            onOpen={() => setToday(new Date())}
          >
            {dates.map((date) => (
              <RibbonMenuIconItem
                label={date}
                key={date}
                onPick={() => command("insertText", date)}
              />
            ))}
          </RibbonMenu>
        </div>
        <div
          ref={box}
          role="textbox"
          aria-label={t("note.content")}
          aria-multiline="true"
          aria-placeholder={t("note.placeholder")}
          title={t("note.hint")}
          contentEditable
          suppressContentEditableWarning
          onInput={() => {
            applySize();
            fail("");
            updateHistory();
          }}
          onDrop={(e) => e.preventDefault()}
          onPaste={(e) => {
            e.preventDefault();
            document.execCommand("insertText", false, e.clipboardData.getData("text/plain"));
          }}
          className="note-editor min-h-0 flex-1 overflow-auto whitespace-pre-wrap break-words rounded-md border border-border p-2 text-sm outline-none"
        />
        {error && (
          <p role="alert" className="text-xs text-destructive">
            {error}
          </p>
        )}
        <div className="mt-6 flex justify-end gap-4">
          {initial && (
            <Button
              size="sm"
              variant="secondary"
              className="mr-auto"
              disabled={busy}
              onClick={() => void submit(true)}
            >
              {t("note.remove")}
            </Button>
          )}
          <Button size="sm" variant="secondary" className="w-selection-action" onClick={onClose}>
            {t("common.cancel")}
          </Button>
          <Button
            size="sm"
            className="w-selection-action"
            disabled={busy}
            onClick={() => void submit()}
          >
            {t("common.confirm")}
          </Button>
        </div>
      </div>
    </Modal>
  );
}
