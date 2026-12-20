import { useLocalAiJob } from "@/components/LocalAi";
import { ScanText, X } from "lucide-react";
import { fileToDataUrl } from "@/lib/imageAssets";
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { isTauri } from "@tauri-apps/api/core";
import { FolderOpen, Save, Settings2, Search, Trash2, Undo2, Redo2 } from "lucide-react";
import { Modal } from "@/components/ui/Modal";
import { Button } from "@/components/ui/button";
import { useEditorActions } from "@/lib/editorActions";
import { fileSave } from "@/lib/ipc";
import { equations, recognizedFormula, symbolGroups, symbolSource } from "@/lib/formulaCatalog";
import colors from "@/lib/documentColors.json";
import type { FormulaMode } from "@/lib/renderFormula";
import type { PickedImage } from "@/lib/types/bindings/PickedImage";
import { cn } from "@/lib/utils";

const limit = 4096;
const field =
  "h-7 rounded-md border border-border bg-background px-2 text-menu outline-none focus:border-primary";
const tool =
  "flex h-7 shrink-0 items-center justify-center gap-1 rounded-sm px-1.5 text-menu hover:bg-menu-hover aria-pressed:bg-accent aria-pressed:text-primary disabled:text-disabled";
const engine = () => import("@/lib/renderFormula");

async function saveSource(text: string, mode: FormulaMode) {
  const extension = mode === "tex" ? "tex" : "mml";
  const filename = "formula." + extension;
  if (isTauri()) {
    await fileSave({
      file_name: filename,
      extension,
      filter_name: mode === "tex" ? "LaTeX" : "MathML",
      data: Array.from(new TextEncoder().encode(text)),
      path: null,
    });
    return;
  }
  const link = document.createElement("a");
  link.href = URL.createObjectURL(new Blob([text], { type: "text/plain;charset=utf-8" }));
  link.download = filename;
  link.click();
  window.setTimeout(() => URL.revokeObjectURL(link.href), 1000);
}

function usePreview(
  source: string,
  mode: FormulaMode,
  size: number,
  color: string,
  inline: boolean,
) {
  const key = JSON.stringify([source, mode, size, color, inline]);
  const [result, show] = useState<{ key: string; image?: PickedImage }>();
  useEffect(() => {
    if (!source.trim()) return;
    let active = true;
    const timer = window.setTimeout(() => {
      void engine()
        .then(({ renderFormula }) => renderFormula(source, mode, size, color, inline))
        .then((image) => {
          if (active) show({ key, image });
        })
        .catch(() => {
          if (active) show({ key });
        });
    }, 120);
    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  }, [source, mode, size, color, inline, key]);
  return result?.key === key ? result : undefined;
}

function Recognition({ accept }: { accept: (text: string) => void }) {
  const { t } = useTranslation();
  const picker = useRef<HTMLInputElement>(null);
  const job = useLocalAiJob();
  const [recognized, propose] = useState("");
  async function extract(file: File) {
    propose("");
    try {
      const data = await fileToDataUrl(file);
      // 图片读取期间可能已关闭窗口，不再发起识别。
      if (!picker.current) return;
      const reply = await job.run("ocr", t("formula.prompt"), true, data);
      if (!reply) return;
      const answer = recognizedFormula(reply.answer);
      if (!answer || answer.length > limit) {
        job.setError("size");
        return;
      }
      propose(answer);
    } catch {
      job.setError("image");
    }
  }
  return (
    <>
      <input
        type="file"
        hidden
        ref={picker}
        accept="image/png,image/jpeg,image/webp,image/gif"
        onChange={(e) => {
          const file = e.target.files?.[0];
          e.target.value = "";
          if (file) void extract(file);
        }}
      />
      <button
        type="button"
        className={tool}
        title={t("formula.scope")}
        onClick={() => (job.busy ? job.stop() : picker.current?.click())}
      >
        <ScanText size={16} />
        {t(job.busy ? "ai.stop" : "formula.extract")}
      </button>
      {(job.error || recognized) && (
        <div className="order-last flex w-full items-center gap-2 overflow-hidden rounded-md bg-muted px-2 text-menu">
          {job.error ? (
            <span role="alert" className="flex-1 text-destructive">
              {t("ai.error." + job.error)}
            </span>
          ) : (
            <>
              <code className="flex-1 truncate" title={recognized}>
                {recognized}
              </code>
              <button
                className={cn(tool, "text-primary")}
                onClick={() => {
                  accept(recognized);
                  propose("");
                }}
              >
                {t("formula.recognized")}
              </button>
            </>
          )}
          <button
            aria-label={t("formula.discard")}
            className={tool}
            onClick={() => {
              job.setError("");
              propose("");
            }}
          >
            <X size={16} />
          </button>
        </div>
      )}
    </>
  );
}

export function FormulaDialog({ close }: { close: () => void }) {
  const { t } = useTranslation();
  const { insertImage } = useEditorActions();
  const f = (id: string) => t(`formula.${id}`);
  const [mode, selectMode] = useState<FormulaMode>("tex");
  const [drafts, change] = useState({ tex: "", mathml: "" });
  const [group, chooseGroup] = useState(symbolGroups[0]);
  const [category, filter] = useState("all");
  const [query, search] = useState("");
  const [size, resize] = useState(24);
  const [color, paint] = useState(colors.palette[1]);
  const [inline, setInline] = useState(false);
  const [settings, configure] = useState(false);
  const [fileError, report] = useState(false);
  const [cards, setCards] = useState<Record<string, string>>({});
  const input = useRef<HTMLTextAreaElement>(null);
  const file = useRef<HTMLInputElement>(null);
  const grid = useRef<HTMLDivElement>(null);
  const text = drafts[mode];
  const preview = usePreview(text, mode, size, color, inline);
  const image = preview?.image;
  const matches = equations.filter(
    ([kind, id, tex]) =>
      (category === "all" || category === kind) &&
      [f(id), f(kind), tex].join(" ").toLowerCase().includes(query.trim().toLowerCase()),
  );
  useEffect(() => {
    let active = true;
    void engine()
      .then(async ({ renderFormula }) => {
        const result: Record<string, string> = {};
        for (const [, key, source] of equations) {
          if (!active) return;
          result[key] = (await renderFormula(source, "tex", 18)).data_url;
        }
        if (active) setCards(result);
      })
      .catch(() => {
        if (active) report(true);
      });
    return () => {
      active = false;
    };
  }, []);
  function update(next: string) {
    report(false);
    change((old) => ({ ...old, [mode]: next }));
  }
  function paste(value: string, replace = false) {
    const node = input.current;
    if (!node) return;
    node.focus();
    if (replace) node.select();
    if (node.value.length + value.length - (node.selectionEnd - node.selectionStart) > limit) {
      report(true);
      return;
    }
    // 与键入使用同一套原生撤销栈，避免点击工具按钮丢失选择范围。
    if (!document.execCommand?.(value ? "insertText" : "delete", false, value)) {
      node.setRangeText(value, node.selectionStart, node.selectionEnd, "end");
    }
    update(node.value);
  }
  async function choose(source: string, replace = false) {
    if (mode === "tex") {
      paste(source, replace);
      return;
    }
    try {
      const { toMathML } = await engine();
      const xml = toMathML(source);
      if (replace || !text.trim()) paste(xml, true);
      else {
        const fragment = xml
          .replace(/^<math[^>]*>/, "")
          .replace(/<\/math>$/, "")
          .trim();
        const node = input.current;
        if (node && node.selectionStart === node.value.length && node.value.includes("</math>")) {
          const end = node.value.lastIndexOf("</math>");
          node.setSelectionRange(end, end);
        }
        paste(fragment);
      }
    } catch {
      report(true);
    }
  }
  async function read(source: File) {
    try {
      if (source.size > 4 * limit) throw Error();
      const value = await source.text();
      if (value.length > limit) throw Error();
      const type =
        /\.(mml|mathml)$/i.test(source.name) || value.trimStart().startsWith("<math")
          ? "mathml"
          : "tex";
      selectMode(type);
      change((old) => ({ ...old, [type]: value }));
      report(false);
    } catch {
      report(true);
    }
  }
  function insert() {
    if (!image) return;
    insertImage({ kind: "picked", picked: image });
    close();
  }
  return (
    <Modal
      centeredTitle
      title={t("formula.title")}
      onClose={close}
      className="h-formula-height max-h-full w-formula-width max-w-full overflow-hidden"
    >
      <div className="flex min-h-0 flex-1 border-t border-border">
        <div className="flex min-w-0 flex-1 flex-col gap-3 overflow-auto p-4">
          <div className="flex flex-wrap items-center gap-1">
            <input
              hidden
              ref={file}
              type="file"
              accept=".txt,.tex,.mml,.mathml"
              onChange={(e) => {
                const picked = e.target.files?.[0];
                e.target.value = "";
                if (picked) void read(picked);
              }}
            />
            <button className={tool} onClick={() => file.current?.click()}>
              <FolderOpen size={16} />
              {t("formula.open")}
            </button>
            <button
              className={tool}
              disabled={!text.trim()}
              onClick={() => void saveSource(text, mode).catch(() => report(true))}
            >
              <Save size={16} />
              {t("formula.save")}
            </button>
            <button
              className={tool}
              title={t("formula.settings")}
              aria-label={t("formula.settings")}
              aria-pressed={settings}
              onClick={() => configure(!settings)}
            >
              <Settings2 size={16} />
            </button>
            {settings && (
              <label className="flex items-center gap-1 text-xs">
                <input
                  type="checkbox"
                  checked={inline}
                  onChange={(e) => setInline(e.target.checked)}
                />
                {t("formula.inline")}
              </label>
            )}
            <Recognition
              accept={(value) => {
                if (mode === "tex") paste(value, true);
                else {
                  selectMode("tex");
                  change((old) => ({ ...old, tex: value }));
                }
              }}
            />
            <div className="ml-auto flex rounded-md bg-secondary p-0.5">
              {(["mathml", "tex"] as const).map((key) => (
                <button
                  className={tool}
                  key={key}
                  aria-pressed={mode === key}
                  onClick={() => selectMode(key)}
                >
                  {key === "tex" ? "LaTeX" : "MathML"}
                </button>
              ))}
            </div>
          </div>
          <div className="shrink-0 overflow-hidden rounded-md border border-border">
            <div className="flex gap-1 overflow-x-auto border-b border-border bg-muted p-1">
              {symbolGroups.map((g) => (
                <button
                  key={g.key}
                  aria-pressed={group === g}
                  className={tool}
                  onClick={() => {
                    chooseGroup(g);
                    grid.current?.scrollTo?.(0, 0);
                  }}
                >
                  {f(g.key)}
                </button>
              ))}
            </div>
            <div
              ref={grid}
              className="formula-grid grid overflow-y-auto p-1"
              role="group"
              aria-label={f(group.key)}
            >
              {group.items.map((label) => (
                <button
                  key={label}
                  title={symbolSource(group.key, label)}
                  className="h-9 rounded-sm font-serif text-base hover:bg-menu-hover focus-visible:bg-menu-hover"
                  onClick={() => void choose(symbolSource(group.key, label))}
                >
                  {label}
                </button>
              ))}
            </div>
          </div>
          <div className="flex items-center gap-2">
            {(["undo", "redo"] as const).map((key) => {
              const Glyph = key === "undo" ? Undo2 : Redo2;
              return (
                <button
                  className={tool}
                  key={key}
                  aria-label={t("qat." + key)}
                  title={t("qat." + key)}
                  onClick={() => {
                    input.current?.focus();
                    document.execCommand(key);
                  }}
                >
                  <Glyph size={16} />
                </button>
              );
            })}
            <select
              aria-label={t("ribbon.fontSize")}
              value={size}
              onChange={(e) => resize(Number(e.target.value))}
              className={field}
            >
              {[12, 14, 16, 18, 20, 24, 28, 32, 36, 42, 48, 60, 72, 96].map((n) => (
                <option key={n}>{n}</option>
              ))}
            </select>
            <input
              type="color"
              title={t("ribbon.fontColor")}
              aria-label={t("ribbon.fontColor")}
              value={color}
              onChange={(e) => paint(e.target.value)}
              className="h-6 w-7 cursor-pointer bg-transparent"
            />
            <button
              className={cn(tool, "ml-auto")}
              disabled={!text}
              onClick={() => paste("", true)}
            >
              <Trash2 size={14} />
              {t("formula.clear")}
            </button>
          </div>
          <textarea
            key={mode}
            ref={input}
            aria-label={t("formula.input")}
            placeholder={t("formula.placeholder")}
            maxLength={limit}
            className="min-h-24 flex-1 resize-none rounded-md border border-border p-3 font-mono text-sm outline-none focus:border-primary"
            autoFocus
            spellCheck={false}
            value={text}
            onChange={(e) => update(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
                e.preventDefault();
                insert();
              }
            }}
          />
          <div
            className="flex min-h-24 flex-1 items-center justify-center overflow-auto rounded-md border border-border bg-background p-2"
            aria-live="polite"
          >
            {image ? (
              <img
                alt={t("formula.preview")}
                src={image.data_url}
                className="max-h-full max-w-full object-contain"
              />
            ) : !text.trim() ? (
              <span className="text-menu text-tertiary">{t("formula.preview")}</span>
            ) : !preview ? (
              <span className="text-menu text-muted-foreground">{t("formula.loading")}</span>
            ) : (
              <span role="alert" className="text-menu text-destructive">
                {t("formula.invalid")}
              </span>
            )}
          </div>
        </div>
        <aside className="flex w-64 shrink-0 flex-col gap-3 border-l border-border bg-muted p-3">
          <label className="flex shrink-0 items-center gap-1 rounded-md border border-border bg-background px-2 text-tertiary focus-within:border-primary">
            <Search size={14} />
            <input
              type="search"
              className="h-8 min-w-0 flex-1 bg-transparent text-menu text-foreground outline-none"
              placeholder={t("formula.search")}
              aria-label={t("formula.search")}
              value={query}
              onChange={(e) => search(e.target.value)}
            />
          </label>
          <select
            className={cn(field, "shrink-0")}
            aria-label={t("formula.categories")}
            value={category}
            onChange={(e) => filter(e.target.value)}
          >
            {["all", "algebra", "geometry", "analysis"].map((key) => (
              <option key={key} value={key}>
                {f(key)}
              </option>
            ))}
          </select>
          <div className="grid min-h-0 grid-cols-2 gap-2 overflow-y-auto">
            {matches.map(([, id, tex]) => (
              <button
                key={id}
                className="flex h-24 flex-col items-center justify-center gap-1 rounded-md border border-border bg-background px-1 text-xs hover:border-primary"
                title={tex}
                aria-label={f(id)}
                onClick={() => void choose(tex, true)}
              >
                <span className="flex h-14 max-w-full items-center justify-center">
                  {cards[id] ? (
                    <img alt="" className="max-h-full max-w-full object-contain" src={cards[id]} />
                  ) : (
                    <span className="truncate">{tex}</span>
                  )}
                </span>
                <span className="max-w-full truncate">{f(id)}</span>
              </button>
            ))}
          </div>
          {!matches.length && (
            <div className="text-center text-menu text-tertiary">{t("formula.none")}</div>
          )}
        </aside>
      </div>
      <div className="flex items-center justify-end gap-4 border-t border-border px-5 py-3">
        {fileError ? (
          <span role="alert" className="mr-auto text-xs text-destructive">
            {t("formula.fileError")}
          </span>
        ) : (
          <span className="mr-auto text-xs text-tertiary">{t("formula.output")}</span>
        )}
        <Button variant="secondary" size="sm" onClick={close}>
          {t("common.cancel")}
        </Button>
        <Button size="sm" disabled={!image} onClick={insert}>
          {t("formula.insert")}
        </Button>
      </div>
    </Modal>
  );
}
