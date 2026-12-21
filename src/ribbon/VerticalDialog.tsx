import { preferences } from "@/preferences";
import { useEffect, useLayoutEffect, useRef, useState, type PointerEvent } from "react";
import { useTranslation } from "react-i18next";
import {
  Undo2,
  Redo2,
  ArrowLeftToLine,
  ArrowRightToLine,
  Bold,
  Italic,
  Underline,
  Strikethrough,
  AArrowUp,
  AArrowDown,
  MoveVertical,
  ChevronDown,
} from "lucide-react";
import { Modal } from "@/components/ui/Modal";
import { Button } from "@/components/ui/button";
import { useEditorActions } from "@/lib/editorActions";
import { renderVerticalText } from "@/lib/ipc";
import type { PickedImage } from "@/lib/types/bindings/PickedImage";
import type { VerticalDraft } from "@/lib/types/bindings/VerticalDraft";
import { changeRuns, formatAt, fullText, type RunFormat, type Span } from "@/lib/verticalDraft";
import colors from "@/lib/documentColors.json";
import { FontFamilyCombo, FontSizeCombo, ColorMenuButton } from "./fontGroup";
import { RibbonMenu, type RibbonMenuTriggerProps } from "./RibbonMenu";

const sizes = [6, 7, 8, 9, 10, 10.5, 11, 12, 14, 16, 18, 20, 22, 24, 26, 28, 36, 48, 72];
const toggles = [
  ["bold", Bold],
  ["italic", Italic],
  ["underline", Underline],
  ["strike", Strikethrough],
] as const;
const directionKey = "editor.vertical.rtl";
function defaultDraft(family: string): VerticalDraft {
  let rtl = true;
  try {
    rtl = preferences.getItem(directionKey) !== "false";
  } catch {
    /* 浏览器可能禁用偏好存储 */
  }
  return {
    width: 600,
    height: 300,
    rtl,
    runs: [
      {
        text: "",
        family,
        color: colors.vertical.ink,
        size: 12,
        background: null,
        bold: false,
        italic: false,
        underline: false,
        strike: false,
        tracking: 2,
        leading: 1.5,
      },
    ],
  };
}
function SpacingTrigger({ label, toggle, open }: RibbonMenuTriggerProps) {
  return (
    <button
      className="flex h-8 items-center rounded-md px-1 hover:bg-menu-hover aria-expanded:bg-secondary"
      type="button"
      aria-label={label}
      title={label}
      aria-expanded={open}
      aria-haspopup="menu"
      onClick={toggle}
    >
      <MoveVertical size={16} />
      <ChevronDown size={12} />
    </button>
  );
}
function SpacingField({
  label,
  value,
  min,
  max,
  unit,
  change,
}: {
  label: string;
  value: number;
  min: number;
  max: number;
  unit: string;
  change: (v: number) => void;
}) {
  const [draft, set] = useState<string>();
  return (
    <label className="flex flex-col gap-1.5 pt-3">
      {label}
      <span className="flex items-center gap-3">
        <input
          aria-label={label}
          type="range"
          min={min}
          max={max}
          step={unit === "%" ? 100 : 1}
          value={value}
          onChange={(e) => {
            set(undefined);
            change(e.currentTarget.valueAsNumber);
          }}
          className="min-w-0 flex-1 accent-primary"
        />
        <span className="flex w-20 rounded border border-border px-1 py-1 focus-within:border-primary">
          <input
            aria-label={label}
            type="number"
            className="w-full min-w-0 bg-transparent outline-none"
            min={min}
            max={max}
            value={draft ?? value}
            onChange={(e) => {
              const n = e.currentTarget.valueAsNumber;
              set(e.currentTarget.value);
              if (Number.isInteger(n) && n >= min && n <= max) change(n);
            }}
            onBlur={() => set(undefined)}
            onKeyDown={(e) => {
              if (e.key === "Enter") e.currentTarget.blur();
            }}
          />
          {unit}
        </span>
      </span>
    </label>
  );
}
function readSpan(root: HTMLElement): Span | undefined {
  const sel = window.getSelection();
  if (!sel?.rangeCount || !root.contains(sel.anchorNode) || !root.contains(sel.focusNode)) return;
  const range = sel.getRangeAt(0);
  const before = document.createRange();
  before.selectNodeContents(root);
  before.setEnd(range.startContainer, range.startOffset);
  const start = before.toString().length;
  return { start, end: start + range.toString().length };
}
function selectSpan(root: HTMLElement, span: Span) {
  const walk = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  const range = document.createRange();
  let offset = 0;
  range.selectNodeContents(root);
  range.collapse(false);
  for (let node = walk.nextNode(); node; node = walk.nextNode()) {
    const next = offset + (node.textContent?.length ?? 0);
    if (offset <= span.start && span.start <= next) range.setStart(node, span.start - offset);
    if (offset <= span.end && span.end <= next) {
      range.setEnd(node, span.end - offset);
      break;
    }
    offset = next;
  }
  const selection = window.getSelection();
  selection?.removeAllRanges();
  selection?.addRange(range);
}
const handles = [
  ["left", "-left-1 top-0 h-full w-2 cursor-ew-resize"],
  ["right", "-right-1 top-0 h-full w-2 cursor-ew-resize"],
  ["bottom", "-bottom-1 left-0 h-2 w-full cursor-ns-resize"],
  ["bottom-left", "-bottom-2 -left-2 h-4 w-4 cursor-sw-resize"],
  ["bottom-right", "-bottom-2 -right-2 h-4 w-4 cursor-se-resize"],
] as const;
function Tool({
  label,
  Icon,
  run,
  active,
  disabled,
}: {
  label: string;
  Icon: typeof Undo2;
  run: () => void;
  active?: boolean;
  disabled?: boolean;
}) {
  return (
    <button
      key={label}
      type="button"
      aria-label={label}
      title={label}
      disabled={disabled}
      aria-pressed={active}
      className="flex h-8 w-8 items-center justify-center rounded-md hover:bg-menu-hover aria-pressed:bg-secondary aria-pressed:text-primary disabled:text-disabled"
      onMouseDown={(e) => e.preventDefault()}
      onClick={run}
    >
      <Icon size={16} />
    </button>
  );
}
export function VerticalDialog({
  initial,
  close,
  save,
}: {
  initial?: VerticalDraft;
  close: () => void;
  save: (img: PickedImage) => Promise<void>;
}) {
  const { t } = useTranslation();
  const { fonts, loadFonts } = useEditorActions();
  const [doc, setDoc] = useState(() => initial ?? defaultDraft(t("vertical.family")));
  const [style, show] = useState<RunFormat>(doc.runs[0]);
  const box = useRef<HTMLDivElement>(null);
  const span = useRef<Span>({ start: 0, end: 0 });
  const composing = useRef(false);
  const [past, setPast] = useState<VerticalDraft[]>([]);
  const [future, setFuture] = useState<VerticalDraft[]>([]);
  const [busy, wait] = useState(false);
  const [failed, fail] = useState(false);
  const drag = useRef<{ edge: string; x: number; y: number; initial: VerticalDraft }>();
  const restore = useRef(false);
  function remember() {
    const root = box.current;
    if (!root || composing.current || document.activeElement !== root) return;
    const next = readSpan(root);
    if (!next) return;
    if (next.start === span.current.start && next.end === span.current.end) return;
    span.current = next;
    show(formatAt(doc, next.start === next.end ? Math.max(0, next.start - 1) : next.start));
  }
  useEffect(() => {
    document.addEventListener("selectionchange", remember);
    return () => document.removeEventListener("selectionchange", remember);
  });
  useLayoutEffect(() => {
    box.current?.focus();
  }, []);
  // 浏览器负责输入法与光标，格式化后按纯文本偏移恢复选区，不回填 HTML。
  useLayoutEffect(() => {
    const root = box.current;
    if (!root || composing.current) return;
    const focus = restore.current || document.activeElement === root;
    root.replaceChildren(
      ...doc.runs.map((r) => {
        const node = document.createElement("span");
        node.textContent = r.text;
        Object.assign(node.style, {
          fontSize: r.size + "pt",
          fontFamily: r.family,
          fontWeight: r.bold ? "bold" : "normal",
          fontStyle: r.italic ? "italic" : "normal",
          textDecoration:
            [r.underline ? "underline" : "", r.strike ? "line-through" : ""].join(" ").trim() ||
            "none",
          letterSpacing: r.tracking + "px",
          lineHeight: String(r.leading),
          color: r.color,
          backgroundColor: r.background ?? "transparent",
        });
        return node;
      }),
    );
    // 末尾换行后要有空行占位，否则 Chromium 会把插入点吸回换行符之前。
    if (doc.runs.at(-1)?.text.endsWith("\n")) root.append(document.createElement("br"));
    if (focus) {
      root.focus();
      selectSpan(root, span.current);
    }
    restore.current = false;
  }, [doc.runs]);
  function apply(next: VerticalDraft) {
    setPast([...past.slice(-99), doc]);
    setFuture([]);
    setDoc(next);
    fail(false);
  }
  function undo(redo = false) {
    const next = (redo ? future : past).at(-1);
    if (!next) return;
    setPast(redo ? [...past, doc] : past.slice(0, -1));
    setFuture(redo ? future.slice(0, -1) : [...future, doc]);
    const end = fullText(next).length;
    span.current = { start: end, end };
    show(formatAt(next, end));
    restore.current = true;
    setDoc({ ...next, runs: [...next.runs] });
  }
  function patch(fields: Partial<RunFormat>) {
    const { start, end } = span.current;
    show({ ...style, ...fields });
    if (start !== end) apply(changeRuns(doc, span.current, fields));
    else if (!fullText(doc)) apply(changeRuns(doc, span.current, fields, ""));
  }
  function insert(text: string, where = span.current) {
    const end = where.start + text.length;
    span.current = { start: end, end };
    restore.current = true;
    apply(changeRuns(doc, where, style, text));
  }
  function sync() {
    const root = box.current;
    if (!root || composing.current) return;
    const before = fullText(doc),
      after = root.textContent ?? "";
    if (before === after) return;
    let start = 0,
      tail = 0;
    const caret = readSpan(root)?.end ?? after.length;
    while (start < Math.min(caret, before.length, after.length) && before[start] === after[start])
      start++;
    while (
      tail < Math.min(before.length, after.length) - start &&
      before.at(-tail - 1) === after.at(-tail - 1)
    )
      tail++;
    insert(after.slice(start, after.length - tail), { start, end: before.length - tail });
  }
  function direction(rtl: boolean) {
    if (doc.rtl === rtl) return;
    apply({ ...doc, rtl });
    try {
      preferences.setItem(directionKey, String(rtl));
    } catch {
      /* 只在当前窗口应用 */
    }
  }
  function resize(e: PointerEvent) {
    const d = drag.current;
    if (!d) return;
    const clamp = (v: number) =>
      Math.max(d.edge.includes("-") ? 20 : 100, Math.min(8192, Math.round(v)));
    const dx = e.clientX - d.x,
      dy = e.clientY - d.y;
    setDoc({
      ...d.initial,
      width:
        d.edge === "bottom"
          ? d.initial.width
          : clamp(d.initial.width + (d.edge.includes("left") ? -dx : dx)),
      height: d.edge.includes("bottom") ? clamp(d.initial.height + dy) : d.initial.height,
    });
  }
  async function submit() {
    if (busy || composing.current) return;
    wait(true);
    fail(false);
    try {
      const image = await renderVerticalText(doc);
      if (!box.current) return;
      if (!image) {
        fail(true);
        return;
      }
      await save(image);
      close();
    } catch {
      fail(true);
    } finally {
      wait(false);
    }
  }
  const title = t("ribbon.verticalText");
  return (
    <Modal
      title={title}
      className="w-vertical-width max-h-full max-w-full"
      onClose={() => {
        if (!busy) close();
      }}
    >
      <div className="flex min-h-0 flex-col px-6 pb-6 pt-4">
        <div
          className="mb-3 flex flex-wrap items-center gap-1 text-xs"
          role="toolbar"
          aria-label={title}
        >
          <Tool label={t("qat.undo")} Icon={Undo2} run={() => undo()} disabled={!past.length} />
          <Tool
            label={t("qat.redo")}
            Icon={Redo2}
            run={() => undo(true)}
            disabled={!future.length}
          />
          <Tool
            label={t("vertical.lr")}
            Icon={ArrowRightToLine}
            run={() => direction(false)}
            active={!doc.rtl}
          />
          <Tool
            label={t("vertical.rl")}
            Icon={ArrowLeftToLine}
            run={() => direction(true)}
            active={doc.rtl}
          />
          <FontFamilyCombo
            value={style.family}
            fonts={fonts}
            onOpen={loadFonts}
            disabled={busy}
            onPick={(family) => patch({ family })}
          />
          <FontSizeCombo
            options={sizes}
            value={style.size}
            disabled={busy}
            onPick={(size) => patch({ size: Math.min(200, size) })}
          />
          <Tool
            label={t("ribbon.fontIncrease")}
            Icon={AArrowUp}
            run={() => patch({ size: Math.min(200, style.size + 1) })}
          />
          <Tool
            label={t("ribbon.fontDecrease")}
            Icon={AArrowDown}
            run={() => patch({ size: Math.max(1, style.size - 1) })}
          />
          {toggles.map(([key, Icon]) => (
            <Tool
              key={key}
              label={t(`ribbon.${key}`)}
              Icon={Icon}
              run={() => patch({ [key]: !style[key] })}
              active={style[key]}
            />
          ))}
          <ColorMenuButton
            label={t("ribbon.highlight")}
            look="swatch"
            value={style.background}
            allowNone
            disabled={busy}
            onChange={(background) => patch({ background })}
          />
          <ColorMenuButton
            label={t("ribbon.fontColor")}
            look="bar"
            value={style.color}
            disabled={busy}
            onChange={(color) => color && patch({ color })}
          />
          <RibbonMenu
            trigger={SpacingTrigger}
            label={t("vertical.spacing")}
            popupClassName="!w-vertical-spacing p-4"
            align="end"
          >
            <strong>{t("vertical.spacing")}</strong>
            <SpacingField
              label={t("vertical.leading")}
              min={0}
              max={1000}
              unit="%"
              value={Math.round(style.leading * 100)}
              change={(v) => patch({ leading: v / 100 })}
            />
            <SpacingField
              label={t("vertical.tracking")}
              min={-5}
              max={60}
              unit="px"
              value={style.tracking}
              change={(tracking) => patch({ tracking })}
            />
          </RibbonMenu>
        </div>
        <div className="mb-6 h-vertical-area min-h-0 overflow-auto rounded-lg bg-secondary px-6 py-5">
          <div
            className="relative rounded-md border border-dashed border-primary"
            style={{ width: doc.width, height: doc.height, marginLeft: doc.rtl ? "auto" : 0 }}
          >
            <div
              ref={box}
              role="textbox"
              aria-label={t("vertical.area")}
              aria-multiline
              contentEditable={busy ? false : "plaintext-only"}
              suppressContentEditableWarning
              className="h-full w-full overflow-auto whitespace-pre-wrap break-all outline-none"
              style={{
                writingMode: doc.rtl ? "vertical-rl" : "vertical-lr",
                textOrientation: "upright",
                fontFamily: style.family,
                fontSize: style.size + "pt",
                lineHeight: style.leading,
              }}
              onInput={sync}
              onCompositionStart={() => {
                composing.current = true;
              }}
              onCompositionEnd={() => {
                composing.current = false;
                sync();
              }}
              onPaste={(e) => {
                e.preventDefault();
                insert(e.clipboardData.getData("text/plain").replace(/\r\n?/g, "\n"));
              }}
              onDrop={(e) => e.preventDefault()}
              onKeyDown={(e) => {
                if (e.nativeEvent.isComposing) return;
                if (
                  (e.key === "ArrowUp" || e.key === "ArrowDown") &&
                  !e.metaKey &&
                  !e.ctrlKey &&
                  !e.altKey
                ) {
                  const sel = window.getSelection();
                  if (sel?.modify) {
                    e.preventDefault();
                    sel.modify(
                      e.shiftKey ? "extend" : "move",
                      e.key === "ArrowUp" ? "backward" : "forward",
                      "character",
                    );
                    remember();
                    return;
                  }
                }
                if (e.key === "Enter") {
                  e.preventDefault();
                  insert("\n");
                  return;
                }
                if (!e.metaKey && !e.ctrlKey) return;
                const k = e.key.toLowerCase();
                if (k === "z" || k === "y") {
                  e.preventDefault();
                  undo(k === "y" || e.shiftKey);
                }
                const key = ({ b: "bold", i: "italic", u: "underline" } as const)[
                  k as "b" | "i" | "u"
                ];
                if (key) {
                  e.preventDefault();
                  patch({ [key]: !style[key] });
                }
              }}
            />
            {handles.map(([edge, cls]) => (
              <div
                key={edge}
                data-vertical-edge={edge}
                className={"absolute " + cls}
                onPointerDown={(e) => {
                  e.preventDefault();
                  e.currentTarget.setPointerCapture(e.pointerId);
                  drag.current = { edge, x: e.clientX, y: e.clientY, initial: doc };
                }}
                onPointerMove={resize}
                onLostPointerCapture={() => {
                  drag.current = undefined;
                }}
              />
            ))}
          </div>
        </div>
        <div className="flex items-center justify-end gap-4">
          {failed && (
            <span role="alert" className="text-xs text-destructive">
              {t("vertical.invalid")}
            </span>
          )}
          <Button disabled={busy || !fullText(doc).trim()} onClick={() => void submit()}>
            {t(initial ? "vertical.update" : "vertical.add")}
          </Button>
        </div>
      </div>
    </Modal>
  );
}
