import { sharedModule } from "@/lib/sharedModule";
import { useLocalAiJob } from "@/components/LocalAi";
import { ScanText, X } from "lucide-react";
import { fileToDataUrl } from "@/lib/imageAssets";
import { editFormula, formulaHistory, stepFormula } from "./formulaHistory";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { ChevronDown } from "lucide-react";
import { FolderOpen, Save, Settings2, Search, Trash2, Undo2, Redo2 } from "lucide-react";
import { Modal } from "@/components/ui/Modal";
import { Button } from "@/components/ui/button";
import { RibbonMenu, useCloseRibbonMenu, type RibbonMenuTriggerProps } from "./RibbonMenu";
import { ColorMenuButton, FontSizeCombo } from "./fontGroup";
import { mathColor, replaceMathColor, matrixSource, type FormulaSpec } from "@/lib/formulaSpec";
import { createFileSink, rasterizeJpeg, rasterizePage } from "@/lib/export";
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
const engine = sharedModule(() => import("@/lib/renderFormula"));

const formulaSizes = [8, 10, 12, 14, 16, 18, 20, 24, 28, 32, 36, 42, 48, 60, 72, 96];
type OutputFormat = "png" | "jpg" | "mml" | "tex" | "svg";
async function saveFormula(
  extension: OutputFormat,
  text: string,
  mode: FormulaMode,
  image?: PickedImage,
  color?: string,
) {
  let data: Uint8Array<ArrayBuffer>;
  if (extension === "tex" || extension === "mml") {
    let source = extension === "mml" && mode === "tex" ? (await engine()).toMathML(text) : text;
    if (extension === "mml" && color && !mathColor(source) && color !== colors.palette[1]) {
      source = source.replace(/<math\b/, '<math mathcolor="' + color + '"');
    }
    data = new TextEncoder().encode(source);
  } else {
    if (!image) throw Error("image");
    const svg = Uint8Array.from(atob(image.data_url.split(",")[1]), (b) => b.charCodeAt(0));
    const xml = new TextDecoder().decode(svg);
    data =
      extension === "png"
        ? await rasterizePage(xml, 1)
        : extension === "jpg"
          ? await rasterizeJpeg(xml)
          : svg;
  }
  const sink = createFileSink({
    untitled: "formula",
    filterName: (ext) => (ext === "tex" ? "LaTeX" : ext === "mml" ? "MathML" : ext.toUpperCase()),
  });
  await sink.open({ stem: "formula", number: null, extension, data });
}
function FormulaTrigger({ label, toggle, open, disabled }: RibbonMenuTriggerProps) {
  return (
    <button
      className={tool}
      aria-label={label}
      aria-haspopup="menu"
      aria-expanded={open}
      disabled={disabled}
      onClick={toggle}
    >
      {label}
      <ChevronDown size={12} />
    </button>
  );
}
function Matrix({ add }: { add: (rows: number, cols: number) => void }) {
  const { t } = useTranslation();
  const close = useCloseRibbonMenu();
  const [sizes, change] = useState(["2", "2"]);
  const invalid = sizes.some(
    (s) => !Number.isInteger(Number(s)) || Number(s) < 1 || Number(s) > 10,
  );
  return (
    <form
      className="flex flex-col gap-3 p-2"
      onSubmit={(e) => {
        e.preventDefault();
        if (!invalid) {
          close();
          add(Number(sizes[0]), Number(sizes[1]));
        }
      }}
    >
      <strong>{t("formulaEdit.matrix")}</strong>
      {(["row", "column"] as const).map((key, i) => (
        <label key={key} className="flex items-center justify-between gap-2">
          {t(`formulaEdit.${key}`)}
          <input
            data-autofocus={!i ? "" : undefined}
            className={cn(field, "w-28")}
            type="number"
            min={1}
            max={10}
            step={1}
            value={sizes[i]}
            onChange={(e) => {
              const value = e.target.value;
              change(
                sizes.map((old, n) =>
                  i === n ? (value ? String(Math.max(1, Math.min(10, Number(value)))) : "") : old,
                ),
              );
            }}
          />
        </label>
      ))}
      <Button type="submit" size="sm" disabled={invalid}>
        {t("common.confirm")}
      </Button>
    </form>
  );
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

export function FormulaDialog({
  close,
  initial,
  save,
}: {
  close: () => void;
  initial?: FormulaSpec;
  save: (image: PickedImage) => Promise<void>;
}) {
  const { t } = useTranslation();
  const [busy, wait] = useState(false);
  const f = (id: string) => t(`formula.${id}`);
  const [mode, selectMode] = useState<FormulaMode>(initial?.mode ?? "tex");
  const [drafts, change] = useState({
    tex: formulaHistory(initial?.mode === "tex" ? initial.text : ""),
    mathml: formulaHistory(initial?.mode === "mathml" ? initial.text : ""),
  });
  const [group, chooseGroup] = useState(symbolGroups[0]);
  const [category, filter] = useState("all");
  const [query, search] = useState("");
  const [size, resize] = useState(initial?.size ?? 24);
  const [color, paint] = useState(initial?.color ?? colors.palette[1]);
  const [inline, setInline] = useState(initial?.inline ?? false);
  const [settings, configure] = useState(false);
  const [fileError, report] = useState(false);
  const [cards, setCards] = useState<Record<string, string>>({});
  const input = useRef<HTMLTextAreaElement>(null);
  const file = useRef<HTMLInputElement>(null);
  const grid = useRef<HTMLDivElement>(null);
  const history = drafts[mode];
  const text = history.current.text;
  const before = useRef<{ start: number; end: number }>();
  const restore = useRef(false);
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
  function selection(node: HTMLTextAreaElement) {
    return { start: node.selectionStart, end: node.selectionEnd };
  }
  function apply(type: FormulaMode, next: ReturnType<typeof formulaHistory>, focus = true) {
    report(false);
    if (type === "mathml") {
      const ink = mathColor(next.current.text);
      if (ink) paint(ink);
    }
    restore.current = focus;
    change((old) => ({ ...old, [type]: next }));
  }
  function step(redo: boolean) {
    const next = stepFormula(history, redo);
    if (next !== history) apply(mode, next);
  }
  useLayoutEffect(() => {
    const node = input.current;
    if (!node || !restore.current) return;
    restore.current = false;
    node.focus();
    node.setSelectionRange(history.current.start, history.current.end);
  }, [history]);
  useEffect(() => {
    const node = input.current;
    if (!node) return;
    function capture(e: InputEvent) {
      if (e.inputType === "historyUndo" || e.inputType === "historyRedo") {
        e.preventDefault();
        step(e.inputType === "historyRedo");
      } else before.current = selection(e.currentTarget as HTMLTextAreaElement);
    }
    node.addEventListener("beforeinput", capture);
    return () => node.removeEventListener("beforeinput", capture);
  });
  function replaceDraft(type: FormulaMode, value: string) {
    const active = type === mode && input.current;
    const next = formulaHistory(value).current;
    selectMode(type);
    apply(type, editFormula(drafts[type], next, active ? selection(active) : undefined));
  }
  function paste(value: string, replace = false) {
    const node = input.current;
    if (!node) return;
    const prev = selection(node);
    const start = replace ? 0 : prev.start;
    const end = replace ? text.length : prev.end;
    const result = text.slice(0, start) + value + text.slice(end);
    if (result.length > limit) {
      report(true);
      return;
    }
    const caret = start + value.length;
    apply(mode, editFormula(history, { text: result, start: caret, end: caret }, prev));
  }
  async function choose(source: string, replace = false) {
    if (mode === "tex") {
      paste(source, replace);
      return;
    }
    try {
      const { toMathML } = await engine();
      const xml = toMathML(source);
      insertMathML(xml, replace);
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
      if (type === "mathml") paint(mathColor(value) ?? colors.palette[1]);
      replaceDraft(type, value);
    } catch {
      report(true);
    }
  }
  async function insert() {
    if (!image || busy) return;
    wait(true);
    try {
      await save(image);
      close();
    } catch {
      report(true);
    } finally {
      wait(false);
    }
  }
  function addMatrix(rows: number, cols: number) {
    const source = matrixSource(rows, cols, mode);
    if (mode === "tex" || !text.trim()) {
      paste(source);
      return;
    }
    insertMathML(source, false);
  }
  function insertMathML(source: string, replace: boolean) {
    const node = input.current;
    if (!node) return;
    const start = node.value.indexOf(">") + 1;
    const end = node.value.lastIndexOf("</math>");
    if (
      replace ||
      !text.trim() ||
      (node.selectionStart === 0 && node.selectionEnd === node.value.length)
    ) {
      paste(source, true);
      return;
    }
    // 新打开文件的光标可能落在根标签之前，追加到根节点内部。
    if (end >= start && (node.selectionStart < start || node.selectionEnd > end))
      node.setSelectionRange(end, end);
    paste(
      source
        .replace(/^<math[^>]*>/, "")
        .replace(/<\/math>$/, "")
        .trim(),
    );
  }
  return (
    <Modal
      centeredTitle
      title={t("formula.title")}
      onClose={() => {
        if (!busy) close();
      }}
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
              onClick={() =>
                void saveFormula(mode === "tex" ? "tex" : "mml", text, mode).catch(() =>
                  report(true),
                )
              }
            >
              <Save size={16} />
              {t("formula.save")}
            </button>
            <RibbonMenu
              label={t("formulaEdit.export")}
              trigger={FormulaTrigger}
              disabled={!image}
              items={(
                [
                  ["png", "PNG"],
                  ["jpg", "JPG"],
                  ["mml", "MathML"],
                  ["tex", "LaTeX"],
                  ["svg", "SVG"],
                ] as const
              ).map(([ext, label]) => ({
                label,
                disabled: ext === "tex" && mode !== "tex",
                onPick: () =>
                  void saveFormula(ext, text, mode, image, color).catch(() => report(true)),
              }))}
            />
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
                else replaceDraft("tex", value);
              }}
            />
            <div className="ml-auto flex rounded-md bg-secondary p-0.5">
              {(["mathml", "tex"] as const).map((key) => (
                <button
                  className={tool}
                  key={key}
                  aria-pressed={mode === key}
                  onClick={() => {
                    selectMode(key);
                    if (key === "mathml") paint(mathColor(drafts.mathml.current.text) ?? color);
                  }}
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
                  disabled={!(key === "undo" ? history.past : history.future).length}
                  onClick={() => step(key === "redo")}
                >
                  <Glyph size={16} />
                </button>
              );
            })}
            <FontSizeCombo
              value={size}
              disabled={busy}
              options={formulaSizes}
              onPick={(n) => resize(Math.min(96, Math.max(8, n)))}
            />
            <ColorMenuButton
              label={t("ribbon.fontColor")}
              value={color}
              look="bar"
              disabled={busy}
              onChange={(ink) => {
                if (ink) {
                  paint(ink);
                  if (mode === "mathml") replaceDraft(mode, replaceMathColor(text, ink));
                }
              }}
            />
            <RibbonMenu
              trigger={FormulaTrigger}
              label={t("formulaEdit.matrix")}
              popupClassName="!w-formula-matrix"
            >
              <Matrix add={addMatrix} />
            </RibbonMenu>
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
            onChange={(e) => {
              const node = e.currentTarget;
              const kind = (e.nativeEvent as InputEvent).inputType;
              const next = editFormula(
                history,
                { text: node.value, ...selection(node) },
                before.current,
                kind,
              );
              before.current = undefined;
              apply(mode, next, false);
            }}
            onCompositionEnd={() =>
              change((old) => ({ ...old, [mode]: { ...old[mode], group: undefined } }))
            }
            onKeyDown={(e) => {
              if (e.nativeEvent.isComposing || e.keyCode === 229) return;
              const key = e.key.toLowerCase();
              if ((e.ctrlKey || e.metaKey) && !e.altKey && (key === "z" || key === "y")) {
                e.preventDefault();
                e.stopPropagation();
                step(key === "y" || e.shiftKey);
                return;
              }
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
        <Button variant="secondary" size="sm" disabled={busy} onClick={close}>
          {t("common.cancel")}
        </Button>
        <Button size="sm" disabled={!image || busy} onClick={() => void insert()}>
          {t(initial ? "formulaEdit.update" : "formula.insert")}
        </Button>
      </div>
    </Modal>
  );
}
