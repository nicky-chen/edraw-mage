import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import { Button } from "@/components/ui/button";
import { Modal } from "@/components/ui/Modal";
import type { MermaidParseRequest } from "@/lib/types/bindings/MermaidParseRequest";
import type { MermaidParseResult } from "@/lib/types/bindings/MermaidParseResult";
import type { PagePreview } from "@/lib/types/bindings/PagePreview";
import type { RenderItem } from "@/lib/types/bindings/RenderItem";

import { itemTransform } from "@/rendering/SvgScene";

/** 输入停下来这么久之后才去解析（打字期间不发请求）。 */
const PARSE_DELAY_MS = 300;
/** 预览里纸面四周留的空白（页面单位，按 viewBox 缩）。 */
const PREVIEW_PAD = 8;

export interface MermaidDialogProps {
  open: boolean;
  onClose: () => void;
  /** 解析：引擎只读地排版，返回问题与预览（不动文档）。 */
  parse: (req: MermaidParseRequest) => Promise<MermaidParseResult>;
  /** 插入：把图作为一步撤销放进当前页，`size` 是预览页的尺寸（图正好装在里面）。
   *  失败时抛出，消息可直接展示。 */
  source?: [string, string];
  insert: (
    code: string,
    size: { width: number; height: number },
    replace?: string,
  ) => Promise<void>;
}

/**
 * 「Mermaid绘图」对话框：左边写 Mermaid 代码（等宽字体、带行号），右边实时预览；
 * 问题（行号 + 原因）列在代码区下面，有问题时「插入」禁用。
 * 解析与插入都在引擎里做（这里是唯一的排版来源），输入停下约 300ms 才解析一次。
 */
export function MermaidDialog({ open, onClose, parse, insert, source }: MermaidDialogProps) {
  const { t } = useTranslation();
  // 第一次打开预置一段示例；关掉再打开还是刚才的代码
  const [code, setCode] = useState(() => t("mermaid.sample"));
  const samples = [
    [t("mermaid.flow"), t("mermaid.sample")],
    [t("mermaid.sequence"), t("mermaid.sequenceSample")],
    [t("mermaid.classes"), t("mermaid.classesSample")],
    [t("mermaid.states"), t("mermaid.statesSample")],
    [t("mermaid.entities"), t("mermaid.entitiesSample")],
    [t("mermaid.mindmap"), t("mermaid.mindmapSample")],
  ] as const;
  const drafts = useRef(new Map<number, string>());
  const [editing, setEditing] = useState<string | null>(null);
  const [sample, setSample] = useState(0);
  const [result, setResult] = useState<MermaidParseResult | null>(null);
  /** 现在的结果是哪一份代码排出来的：改过代码、新的解析还没回来时不能插入。 */
  const [parsed, setParsed] = useState<string | null>(null);
  /** 后端整个失败（联调桥没起、状态锁不可用这类）：与解析问题分开显示。 */
  const [error, setError] = useState<string | null>(null);
  const [inserting, setInserting] = useState(false);
  /** 代码区的滚动位置：行号跟着滚。 */
  const [scrollTop, setScrollTop] = useState(0);
  const editor = useRef<HTMLTextAreaElement>(null);

  // 切换代码或关闭时，丢弃上一轮尚未返回的解析结果。
  useEffect(() => {
    if (!open) return;
    let active = true;
    const timer = window.setTimeout(() => {
      parse({ code })
        .then((next) => {
          if (!active) return;
          setResult(next);
          setParsed(code);
          setError(null);
        })
        .catch((err: unknown) => {
          if (!active) return;
          setResult(null);
          setParsed(null);
          setError(err instanceof Error ? err.message : String(err));
        });
    }, PARSE_DELAY_MS);
    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  }, [open, code, parse]);

  if (!open) return null;
  const issues = parsed === code ? (result?.issues ?? []) : [];
  const preview = result?.preview ?? null;
  const ready = parsed === code && issues.length === 0 && preview !== null && !inserting;

  function reset(next: string) {
    setScrollTop(0);
    setResult(null);
    setParsed(null);
    setError(null);
    setCode(next);
  }
  function close() {
    if (editing) {
      setEditing(null);
      reset(drafts.current.get(sample) ?? samples[sample][1]);
    }
    onClose();
  }
  const onInsert = (replace?: string) => {
    if (!ready || !preview) return;
    const origin = editor.current?.closest('[role="dialog"]');
    setInserting(true);
    setError(null);
    insert(code, { width: preview.width, height: preview.height }, replace)
      .then(() => {
        // 插入后下一次按键属于新图，取消才回到功能区按钮。
        if (origin?.isConnected && (document.activeElement === document.body || origin.contains(document.activeElement))) {
          document.querySelector<HTMLElement>("[data-canvas-viewport]")?.focus({ preventScroll: true });
        }
        close();
      })
      .catch((err: unknown) =>
        setError(replace ? t("mermaid.blocked") : err instanceof Error ? err.message : String(err)),
      )
      .finally(() => setInserting(false));
  };

  const rows = code.split("\n");
  const lines = rows.length;
  function locate(line: number) {
    const node = editor.current;
    if (!node || line < 1 || line > lines) return;
    let start = 0;
    for (let i = 0; i < line - 1; i++) start += rows[i].length + 1;
    node.focus();
    node.setSelectionRange(start, start + rows[line - 1].length);
    const height = parseFloat(getComputedStyle(node).lineHeight);
    if (Number.isFinite(height)) {
      node.scrollTop = Math.max(0, (line - 0.5) * height - node.clientHeight / 2);
      setScrollTop(node.scrollTop);
    }
  }
  return (
    <Modal title={t("mermaid.title")} onClose={close} className="h-dialog-h w-dialog-w">
      <div className="flex min-h-0 flex-1 gap-3 px-4 py-3">
        <div className="flex w-72 min-w-0 flex-col gap-2">
          <div className="flex items-center justify-between text-xs text-tertiary">
            {t("mermaid.code")}
            <select
              aria-label={t("mermaid.examples")}
              className="rounded-sm border border-border bg-background px-2 py-1 text-foreground"
              disabled={inserting || !!editing}
              value={editing ? -1 : sample}
              onChange={(event) => {
                const index = Number(event.currentTarget.value);
                drafts.current.set(sample, code);
                setSample(index);
                reset(drafts.current.get(index) ?? samples[index][1]);
              }}
            >
              {editing && <option value={-1}>{t("mermaid.selected")}</option>}
              {samples.map(([name], index) => (
                <option key={index} value={index}>
                  {name}
                </option>
              ))}
            </select>
          </div>
          {source && !editing && (
            <Button
              variant="outline"
              disabled={inserting}
              onClick={() => {
                drafts.current.set(sample, code);
                setEditing(source[0]);
                if (code !== source[1]) reset(source[1]);
              }}
            >
              {t("mermaid.readSource")}
            </Button>
          )}
          {editing && <p className="text-xs text-secondary-foreground">{t("mermaid.warning")}</p>}
          <div className="flex min-h-0 flex-1 overflow-hidden rounded-sm border border-border">
            {/* 行号：与代码区同一套字号与行高，跟着代码区的滚动走 */}
            <div
              aria-hidden="true"
              className="shrink-0 overflow-hidden bg-secondary px-2 py-2 text-right font-mono text-xs leading-5 text-tertiary"
            >
              <div style={{ transform: `translateY(${-scrollTop}px)` }}>
                {Array.from({ length: lines }, (_, index) => (
                  <div key={index}>{index + 1}</div>
                ))}
              </div>
            </div>
            <textarea
              key={editing ?? sample}
              ref={editor}
              disabled={inserting}
              aria-label={t("mermaid.code")}
              value={code}
              spellCheck={false}
              wrap="off"
              onChange={(event) => {
                setCode(event.currentTarget.value);
                setError(null);
              }}
              onScroll={(event) => setScrollTop(event.currentTarget.scrollTop)}
              className="min-h-0 min-w-0 flex-1 resize-none bg-background px-2 py-2 font-mono text-xs leading-5 text-foreground outline-none"
            />
          </div>
          {issues.length > 0 && (
            <ul role="alert" className="max-h-24 shrink-0 overflow-y-auto text-xs text-destructive">
              {issues.map((issue, index) => (
                <li key={`${issue.line}-${index}`}>
                  <button
                    type="button"
                    className="w-full rounded-sm px-1 py-1 text-left hover:bg-menu-hover hover:underline focus-visible:outline-primary"
                    onClick={() => locate(issue.line)}
                  >
                    {t("mermaid.issue", { line: issue.line, message: issue.message })}
                  </button>
                </li>
              ))}
            </ul>
          )}
          {parsed === code && !!result?.missing_stencils?.length && (
            // 源码里有节点引用了没装载的符号包：预览先按内置替身画，说清楚是哪几个
            <p role="status" className="shrink-0 text-xs text-muted-foreground">
              {t("ai.stencilMissing", {
                count: result.missing_stencils.length,
                list: result.missing_stencils.join(", "),
              })}
            </p>
          )}
          {error && <div className="text-xs text-destructive">{error}</div>}
        </div>
        <div className="flex min-w-0 flex-1 flex-col gap-2">
          <div className="text-xs text-tertiary">{t("mermaid.preview")}</div>
          <div className="flex min-h-0 flex-1 items-center justify-center overflow-hidden rounded-sm border border-border bg-canvas-workspace p-2">
            {preview ? (
              <MermaidPreview preview={preview} label={t("mermaid.preview")} />
            ) : (
              <div className="text-xs text-tertiary">{t("mermaid.empty")}</div>
            )}
          </div>
        </div>
      </div>
      <div className="flex h-14 shrink-0 items-center justify-end gap-2 border-t border-border px-4">
        <Button size="lg" variant="outline" onClick={close}>
          {t("common.cancel")}
        </Button>
        <Button
          size="lg"
          variant={editing ? "outline" : "default"}
          disabled={!ready}
          onClick={() => onInsert()}
        >
          {editing ? t("mermaid.copy") : t("mermaid.insert")}
        </Button>
        {editing && (
          <Button
            size="lg"
            disabled={!ready || editing !== source?.[0] || code === source[1]}
            onClick={() => onInsert(editing)}
          >
            {t("mermaid.update")}
          </Button>
        )}
      </div>
    </Modal>
  );
}

/** 预览：把引擎给的渲染项画到一张纸上（按比例缩进面板）。 */
export function MermaidPreview({ preview, label }: { preview: PagePreview; label: string }) {
  return (
    <svg
      role="img"
      aria-label={label}
      viewBox={`${-PREVIEW_PAD} ${-PREVIEW_PAD} ${preview.width + 2 * PREVIEW_PAD} ${
        preview.height + 2 * PREVIEW_PAD
      }`}
      preserveAspectRatio="xMidYMid meet"
      className="block h-full w-full"
    >
      <rect
        x={0}
        y={0}
        width={preview.width}
        height={preview.height}
        className="fill-canvas-paper stroke-border"
        vectorEffect="non-scaling-stroke"
      />
      {preview.items.map((item) => (
        <PreviewItem key={item.id} item={item} />
      ))}
    </svg>
  );
}

/** 一个渲染项：轮廓 / 细节线 / 箭头 / 文字行，与画布同一套画法（不画选中态与手柄）。 */
function PreviewItem({ item }: { item: RenderItem }) {
  const shapeTransform = itemTransform(item, true);
  const textTransform = itemTransform(item, false);
  const boxed = item.kind === "text";
  return (
    <g>
      {boxed && (
        <rect
          x={0}
          y={0}
          width={item.width}
          height={item.height}
          transform={textTransform}
          fill={item.fill ?? "none"}
          stroke={item.stroke_width > 0 ? item.stroke : "none"}
          strokeWidth={item.stroke_width > 0 ? item.stroke_width : undefined}
        />
      )}
      {item.path && (
        <path
          d={item.path}
          transform={shapeTransform}
          fill={item.fill ?? "none"}
          stroke={item.stroke}
          strokeWidth={item.stroke_width}
          strokeDasharray={item.stroke_dasharray ?? undefined}
          strokeLinejoin="round"
          strokeLinecap="round"
        />
      )}
      {item.detail_path && (
        <path
          d={item.detail_path}
          transform={shapeTransform}
          fill="none"
          stroke={item.stroke}
          strokeWidth={item.stroke_width}
          strokeDasharray={item.stroke_dasharray ?? undefined}
          strokeLinejoin="round"
          strokeLinecap="round"
        />
      )}
      {item.marker_path && (
        <path d={item.marker_path} transform={shapeTransform} fill={item.stroke} stroke="none" />
      )}
      {item.text.map((line, index) => (
        <text
          key={index}
          x={line.x}
          y={line.y}
          dy={line.baseline_shift !== 0 ? -line.baseline_shift : undefined}
          transform={textTransform}
          fontFamily={line.style.font_family}
          fontSize={line.style.font_size}
          fill={line.style.color}
          fontWeight={line.style.bold ? "bold" : undefined}
          fontStyle={line.style.italic ? "italic" : undefined}
          textAnchor="start"
          dominantBaseline="central"
        >
          {line.content}
        </text>
      ))}
    </g>
  );
}
