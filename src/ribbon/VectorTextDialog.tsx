import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Bold, Italic, Underline, Superscript, Subscript } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Modal } from "@/components/ui/Modal";
import { useEditorActions } from "@/lib/editorActions";
import { renderVectorText } from "@/lib/ipc";
import type { VectorTextRun } from "@/lib/types/bindings/VectorTextRun";
import { FontFamilyCombo, FontSizeCombo } from "./fontGroup";

const tools = [
  ["bold", Bold],
  ["italic", Italic],
  ["underline", Underline],
  ["superscript", Superscript],
  ["subscript", Subscript],
] as const;

// 只传文本和格式。字形、换行基线、路径和成品边界统一在引擎计算。
function runsOf(root: HTMLElement, range?: Range) {
  const runs: VectorTextRun[] = [];
  function visit(el: HTMLElement, style: VectorTextRun) {
    const tag = el.tagName;
    const current = { ...style };
    if (tag === "FONT" && el.hasAttribute("face")) current.family = el.getAttribute("face")!;
    if (el.style.fontSize.endsWith("pt")) current.size = parseFloat(el.style.fontSize);
    if (tag === "B" || tag === "STRONG" || el.style.fontWeight === "bold") current.bold = true;
    if (tag === "I" || tag === "EM" || el.style.fontStyle === "italic") current.italic = true;
    if (tag === "U" || el.style.textDecorationLine.includes("underline")) current.underline = true;
    if (tag === "SUP") current.script = "superscript";
    if (tag === "SUB") current.script = "subscript";
    for (const node of el.childNodes) {
      if (range && !range.intersectsNode(node)) continue;
      if (
        range &&
        !range.collapsed &&
        ((node === range.startContainer && range.startOffset === node.textContent?.length) ||
          (node === range.endContainer && range.endOffset === 0))
      )
        continue;
      if (node.nodeType === Node.TEXT_NODE) runs.push({ ...current, text: node.textContent ?? "" });
      else if (node instanceof HTMLElement) {
        if (node.tagName === "BR") {
          if (node.nextSibling) runs.push({ ...current, text: "\n" });
        } else {
          if (node.previousSibling && ["DIV", "P"].includes(node.tagName))
            runs.push({ ...current, text: "\n" });
          visit(node, current);
        }
      }
    }
  }
  visit(root, {
    text: "",
    family: root.style.fontFamily.replaceAll('"', ""),
    size: 36,
    bold: false,
    italic: false,
    underline: false,
    script: "none",
  });
  return runs;
}

export function VectorTextDialog({ close }: { close: () => void }) {
  const { t } = useTranslation();
  const { fonts, loadFonts, insertImage } = useEditorActions();
  const box = useRef<HTMLDivElement>(null);
  const saved = useRef<Range | null>(null);
  const [active, mark] = useState<string[]>([]);
  const [family, setFamily] = useState("Arial");
  const [size, setSize] = useState(36);
  const pendingSize = useRef(36);
  const [error, fail] = useState("");
  const [busy, wait] = useState(false);
  const remember = useCallback(() => {
    const root = box.current;
    const sel = window.getSelection();
    if (
      !root ||
      !sel?.rangeCount ||
      !root.contains(sel.anchorNode) ||
      !root.contains(sel.focusNode)
    )
      return;
    saved.current = sel.getRangeAt(0).cloneRange();
    const range = saved.current;
    const selected = runsOf(root, range).filter((r) => r.text !== "\n");
    const first = selected[0];
    if (first) {
      setFamily(first.family);
      setSize(first.size);
    }
    mark(
      tools
        .map(([id]) => id)
        .filter((id) =>
          range.collapsed || !first
            ? document.queryCommandState?.(id)
            : selected.every((r) =>
                id === "subscript" || id === "superscript" ? r.script === id : r[id],
              ),
        ),
    );
  }, []);
  useEffect(() => {
    box.current?.focus();
    document.addEventListener("selectionchange", remember);
    return () => document.removeEventListener("selectionchange", remember);
  }, [remember]);
  function convertSizes() {
    box.current?.querySelectorAll<HTMLElement>('font[size="7"]').forEach((el) => {
      el.removeAttribute("size");
      el.style.fontSize = pendingSize.current + "pt";
    });
  }
  function format(key: string, value?: string) {
    const root = box.current;
    if (!root) return;
    const range = saved.current;
    root.focus();
    if (range && root.contains(range.commonAncestorContainer)) {
      const sel = window.getSelection();
      sel?.removeAllRanges();
      sel?.addRange(range);
    }
    document.execCommand("styleWithCSS", false, "false");
    document.execCommand(key, false, value);
    convertSizes();
    remember();
  }
  async function submit() {
    const root = box.current;
    if (!root || busy) return;
    if (!root.textContent?.trim()) {
      root.focus();
      return;
    }
    if ([...root.textContent].length > 2048) {
      fail(t("vector.limit"));
      return;
    }
    wait(true);
    fail("");
    try {
      const picked = await renderVectorText(runsOf(root));
      if (!box.current) return;
      if (!picked) {
        fail(t("vector.missing"));
        return;
      }
      insertImage({ kind: "picked", picked });
      close();
    } catch (e) {
      fail(String(e));
    } finally {
      wait(false);
    }
  }
  const label = t("vector.add");
  return (
    <Modal
      title={t("vector.title")}
      centeredTitle
      className="w-vector-width h-vector-height max-w-full max-h-full"
      onClose={close}
    >
      <div className="flex min-h-0 flex-1 flex-col px-6 pb-6">
        <span className="mb-2 mt-1 block h-5 text-xs leading-5">{label}</span>
        <div
          role="textbox"
          aria-label={label}
          aria-multiline
          contentEditable={!busy}
          ref={box}
          suppressContentEditableWarning
          className="min-h-0 flex-1 overflow-auto whitespace-pre-wrap break-words rounded-md border border-border px-2.5 py-1 text-foreground outline-none focus:border-primary"
          style={{ fontFamily: "Arial", fontSize: "36pt", lineHeight: "normal" }}
          onDrop={(e) => e.preventDefault()}
          onPaste={(e) => {
            e.preventDefault();
            document.execCommand("insertText", false, e.clipboardData.getData("text/plain"));
          }}
          onInput={() => {
            convertSizes();
            fail("");
          }}
        />
        <div className="mt-4 flex h-6 items-center gap-2">
          <FontFamilyCombo
            value={family}
            fonts={fonts}
            onOpen={loadFonts}
            disabled={busy}
            onPick={(name) => {
              setFamily(name);
              format("fontName", name);
            }}
          />
          <FontSizeCombo
            value={size}
            disabled={busy}
            onPick={(value) => {
              pendingSize.current = value;
              setSize(value);
              format("fontSize", "7");
            }}
          />
          {tools.map(([id, Glyph]) => (
            <button
              type="button"
              key={id}
              disabled={busy}
              title={t("ribbon." + id)}
              aria-label={t("ribbon." + id)}
              aria-pressed={active.includes(id)}
              className="flex size-6 items-center justify-center rounded-sm text-ribbon-ink hover:bg-menu-hover aria-pressed:bg-accent"
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => format(id)}
            >
              <Glyph size={18} />
            </button>
          ))}
        </div>
        <div className="mt-6 flex items-center justify-end gap-4">
          {error && (
            <div className="min-w-0 flex-1 text-xs text-destructive" role="alert">
              {error}
            </div>
          )}
          <Button variant="secondary" size="sm" className="w-vector-action" onClick={close}>
            {t("common.cancel")}
          </Button>
          <Button
            size="sm"
            className="w-vector-action"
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
