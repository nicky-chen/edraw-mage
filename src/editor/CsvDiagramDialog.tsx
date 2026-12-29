import { useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import { Button } from "@/components/ui/button";
import { Modal } from "@/components/ui/Modal";
import { mermaidParse } from "@/lib/ipc";
import {
  defaultMapping,
  parseCsv,
  toMermaid,
  type CsvKind,
  type CsvMapping,
} from "@/lib/csvDiagram";
import type { MermaidParseResult } from "@/lib/types/bindings/MermaidParseResult";
import type { PagePreview } from "@/lib/types/bindings/PagePreview";
import { MermaidPreview } from "./MermaidDialog";

const fieldClass =
  "min-w-0 rounded-md border border-border bg-background px-2 py-1 text-xs outline-none focus:border-primary";
type Parsed = { code: string | null; value: MermaidParseResult | null; failed: boolean };

/** 解析前等这么久（输入停下才排一次版）。 */
const PARSE_DELAY_MS = 300;

/**
 * 「CSV 转成图」：粘贴一段 CSV / TSV 或选一个文件，挑几列当节点与关系（起点 → 终点是流程图，
 * 编号 / 父节点是思维导图），右边实时预览，插入走 Mermaid 那一条（排版与落地都在引擎里）。
 */
export function CsvDiagramDialog({
  onClose,
  insert,
}: {
  onClose: () => void;
  insert: (code: string, size: { width: number; height: number }) => Promise<void>;
}) {
  const { t } = useTranslation();
  const [text, setText] = useState(() => t("csvDiagram.sample"));
  const rows = useMemo(() => parseCsv(text), [text]);
  const cols = rows?.[0].length ?? 0;
  // 改过映射之后记住；换了一张列数不同的表就回到默认映射
  const [chosen, setChosen] = useState<{ cols: number; mapping: CsvMapping } | null>(null);
  const mapping =
    chosen && chosen.cols === cols ? chosen.mapping : rows ? defaultMapping(rows) : null;
  const update = (patch: Partial<CsvMapping>) => {
    if (mapping) setChosen({ cols, mapping: { ...mapping, ...patch } });
  };
  const code = useMemo(() => (rows && mapping ? toMermaid(rows, mapping) : null), [rows, mapping]);
  // 现在的结果是哪一份代码排出来的：改过映射、新的解析还没回来时不能插入
  const [result, setResult] = useState<Parsed>({ code: null, value: null, failed: false });
  useEffect(() => {
    let alive = true;
    if (code === null) {
      setResult({ code: null, value: null, failed: false });
      return;
    }
    const timer = window.setTimeout(() => {
      mermaidParse({ code })
        .then((value) => alive && setResult({ code, value, failed: false }))
        .catch(() => alive && setResult({ code, value: null, failed: true }));
    }, PARSE_DELAY_MS);
    return () => {
      alive = false;
      window.clearTimeout(timer);
    };
  }, [code]);
  const settled = result.code === code;
  const issues = settled ? (result.value?.issues ?? []) : [];
  const preview: PagePreview | null =
    settled && !issues.length ? (result.value?.preview ?? null) : null;
  const [inserting, setInserting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const file = useRef<HTMLInputElement>(null);
  // 列的用途名；逐条写死 t() 的键，词条引用检查才看得见
  const columnLabels = {
    from: t("csvDiagram.from"),
    to: t("csvDiagram.to"),
    id: t("csvDiagram.id"),
    name: t("csvDiagram.name"),
    parent: t("csvDiagram.parent"),
  };
  const column = (value: number, onChange: (index: number) => void) => (
    <select
      className={fieldClass}
      value={value}
      onChange={(event) => onChange(Number(event.target.value))}
    >
      {Array.from({ length: cols }, (_, index) => (
        <option key={index} value={index}>
          {t("csvDiagram.column", { n: index + 1 })}
          {rows?.[0][index]?.trim() ? ` · ${rows[0][index].trim()}` : ""}
        </option>
      ))}
    </select>
  );
  return (
    <Modal
      title={t("csvDiagram.title")}
      onClose={onClose}
      className="h-dialog-h w-dialog-w max-h-full max-w-full"
    >
      <div className="flex min-h-0 flex-1 gap-3 px-4 py-3 text-xs text-foreground">
        <div className="flex w-80 shrink-0 flex-col gap-3">
          <textarea
            autoFocus
            aria-label={t("csvDiagram.input")}
            value={text}
            spellCheck={false}
            placeholder={t("csvDiagram.placeholder")}
            className="h-24 shrink-0 resize-none whitespace-pre rounded-md border border-border bg-background p-2 font-mono"
            onChange={(event) => setText(event.target.value)}
          />
          <div className="flex items-center gap-2">
            <Button size="sm" variant="outline" onClick={() => file.current?.click()}>
              {t("csvDiagram.chooseFile")}
            </Button>
            <span className="text-muted-foreground">
              {rows ? t("csvDiagram.rows", { rows: rows.length, cols }) : t("csvDiagram.notTable")}
            </span>
            <input
              ref={file}
              type="file"
              accept=".csv,.tsv,.txt"
              hidden
              onChange={(event) => void event.target.files?.[0]?.text().then(setText)}
            />
          </div>
          {mapping && (
            <div className="grid grid-cols-2 gap-2">
              <label className="flex items-center gap-2">
                {t("csvDiagram.kind")}
                <select
                  className={fieldClass}
                  value={mapping.kind}
                  onChange={(event) => update({ kind: event.target.value as CsvKind })}
                >
                  <option value="flowchart">{t("mermaid.flow")}</option>
                  <option value="mindmap">{t("mermaid.mindmap")}</option>
                </select>
              </label>
              <label className="flex items-center gap-2">
                <input
                  type="checkbox"
                  checked={mapping.header}
                  onChange={(event) => update({ header: event.target.checked })}
                />
                {t("csvDiagram.header")}
              </label>
              {(mapping.kind === "flowchart"
                ? (["from", "to", "id", "name"] as const)
                : (["id", "name", "parent"] as const)
              ).map((key) => (
                <label key={key} className="flex items-center gap-2">
                  {columnLabels[key]}
                  {column(mapping[key], (index) => update({ [key]: index }))}
                </label>
              ))}
            </div>
          )}
          <p className="text-muted-foreground">{t("csvDiagram.hint")}</p>
        </div>
        <div className="flex min-h-0 min-w-0 flex-1 flex-col gap-2">
          {preview ? (
            <div className="min-h-0 flex-1 overflow-hidden rounded-md border border-border">
              <MermaidPreview preview={preview} label={t("csvDiagram.preview")} />
            </div>
          ) : (
            <p className="text-muted-foreground">
              {result.failed && settled
                ? t("csvDiagram.failed")
                : issues.length
                  ? issues.map((issue) => `${issue.line}: ${issue.message}`).join("；")
                  : t("csvDiagram.waiting")}
            </p>
          )}
          {error && <p role="alert" className="text-xs text-destructive">{error}</p>}
        </div>
      </div>
      <div className="flex h-14 shrink-0 items-center justify-end gap-2 border-t border-border px-4">
        <Button size="lg" variant="outline" onClick={onClose}>
          {t("common.cancel")}
        </Button>
        <Button
          size="lg"
          disabled={!preview || !code || inserting}
          onClick={() => {
            if (!preview || !code) return;
            setInserting(true);
            setError(null);
            void insert(code, { width: preview.width, height: preview.height })
              .then(onClose)
              // 当前层不可编辑、落点不合法：对话框不关，原因写在行里（与 Mermaid 对话框一致）
              .catch((err: unknown) =>
                setError(err instanceof Error ? err.message : String(err)),
              )
              .finally(() => setInserting(false));
          }}
        >
          {t("csvDiagram.insert")}
        </Button>
      </div>
    </Modal>
  );
}
