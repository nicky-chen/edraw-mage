import { MORE_FORMATS, type BookKind, type ExportContext } from "@/lib/export";
import { exportBook } from "@/lib/exportBook";
import type { PageSummary } from "@/lib/types/bindings/PageSummary";
import {
  FileImage,
  FileText,
  FileSpreadsheet,
  Presentation,
  FileOutput,
  Globe,
  Workflow,
} from "lucide-react";
import { PdfIcon, PrintIcon } from "./fileMenuIcons";
import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";

import { Icon } from "@/components/icons/Icon";
import { Button } from "@/components/ui/button";
import { Modal } from "@/components/ui/Modal";
import {
  IMAGE_SCALES,
  exportErrorMessage,
  exportSvgFile,
  exportEmfFile,
  type ImageExportOptions,
  DEFAULT_IMAGE_OPTIONS,
} from "@/lib/export";
import { useEditorActions } from "@/lib/editorActions";
import { cn } from "@/lib/utils";

import { RibbonMenu, type RibbonMenuTriggerProps } from "./RibbonMenu";

const exportGlyphs = {
  docx: FileText,
  xlsx: FileSpreadsheet,
  pptx: Presentation,
  html: Globe,
  svg: FileOutput,
  vsdx: Workflow,
};

export function FormatIcon({ format }: { format: (typeof MORE_FORMATS)[number] }) {
  const Glyph = exportGlyphs[format];
  return <Glyph size={16} strokeWidth={1.5} aria-hidden />;
}

/** 右上「导出」下拉的触发器：与快捷访问栏的文字按钮同一外观，带一个下拉箭头。 */
function ExportTrigger({ label, open, toggle }: RibbonMenuTriggerProps) {
  return (
    <button
      type="button"
      title={label}
      aria-haspopup="menu"
      aria-expanded={open}
      onClick={toggle}
      className={cn(
        "flex h-6 items-center gap-1 rounded-sm px-1.5 text-xs text-foreground hover:bg-background",
        open && "bg-background",
      )}
    >
      <Icon name="export" size={16} />
      {label}
      <Icon name="menuTriangle" size={10} className="text-tertiary" />
    </button>
  );
}

/**
 * 右上角的「导出」下拉：图片、PDF、多页文档和打印。
 * 与「文件」弹层里同一组入口是同一套动作，走的都是 `EditorActions`。
 */
export function ExportMenuButton() {
  const { t } = useTranslation();
  const { openExport, print } = useEditorActions();
  return (
    <RibbonMenu
      label={t("qat.export")}
      trigger={ExportTrigger}
      popupClassName="min-w-file-popup"
      items={[
        {
          label: t("qat.fileMenu.exportImage"),
          iconNode: <FileImage size={16} strokeWidth={1.5} />,
          onPick: () => openExport("image"),
        },
        {
          label: t("qat.fileMenu.exportPdf"),
          iconNode: <PdfIcon />,
          onPick: () => openExport("pdf"),
        },
        { separator: true },
        ...MORE_FORMATS.map((format) => ({
          label: t(`export.${format}`),
          iconNode: <FormatIcon format={format} />,
          onPick: () => openExport(format),
        })),
        { separator: true },
        { label: t("qat.fileMenu.print"), iconNode: <PrintIcon />, onPick: print },
      ]}
    />
  );
}

/** 一行设置：左侧标签（可带说明），右侧控件。 */
function OptionRow({
  label,
  hint,
  children,
}: {
  label: string;
  hint?: string;
  children: ReactNode;
}) {
  const labelId = useId();
  return (
    <div className="flex flex-col gap-1">
      <span id={labelId} className="text-xs text-foreground">
        {label}
      </span>
      <div aria-labelledby={labelId}>{children}</div>
      {hint && <p className="text-xs text-tertiary">{hint}</p>}
    </div>
  );
}

/** 互斥的几个小选项（范围 / 清晰度）：当前值高亮。 */
function ChoiceChips<T extends string | number>({
  options,
  value,
  onPick,
  disabled = false,
}: {
  options: Array<{ value: T; label: string }>;
  value: T;
  onPick: (value: T) => void;
  disabled?: boolean;
}) {
  return (
    <div role="radiogroup" className="flex flex-wrap gap-1">
      {options.map((option) => {
        const selected = option.value === value;
        return (
          <button
            key={String(option.value)}
            type="button"
            role="radio"
            aria-checked={selected}
            disabled={disabled}
            onClick={() => onPick(option.value)}
            className={cn(
              "rounded-sm border px-2 py-0.5 text-xs",
              selected
                ? "border-primary bg-accent text-primary"
                : "border-border text-foreground hover:border-primary",
              disabled && "text-disabled hover:border-border",
            )}
          >
            {option.label}
          </button>
        );
      })}
    </div>
  );
}

/**
 * 「导出为图片」的选项浮层：范围（当前页 / 全部页）、清晰度（1× / 2× / 3×）、透明背景。
 * 点「导出」把整套选项交给 `onExport`（由编辑器实现：逐页取 SVG、栅格化、保存）；
 * 返回 0（用户取消了另存为）时浮层留着，可以改了选项再试。
 */
export function ExportImageDialog({
  pageCount,
  onExport,
  onClose,
}: {
  /** 文档的页数：给「全部页」的提示用。 */
  pageCount: number;
  /** 执行导出；返回保存的文件数（0 = 用户取消），失败抛出。 */
  onExport: (
    options: ImageExportOptions,
    onProgress: (done: number, total: number) => void,
  ) => Promise<number>;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const [options, setOptions] = useState<ImageExportOptions>(DEFAULT_IMAGE_OPTIONS);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null);

  const submit = async () => {
    setBusy(true);
    setError(null);
    setProgress(null);
    try {
      const saved = await onExport(options, (done, total) => setProgress({ done, total }));
      // 保存了至少一个文件才算完成；取消（0）留着浮层
      if (saved > 0) onClose();
    } catch (err) {
      setError(exportErrorMessage(err, (key) => t(key)));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      title={t("export.imageTitle")}
      onClose={busy ? () => undefined : onClose}
      className="w-80"
    >
      <form
        className="flex min-h-0 flex-1 flex-col"
        onSubmit={(event) => {
          event.preventDefault();
          void submit();
        }}
      >
        <div className="flex flex-col gap-3 p-4">
          <OptionRow
            label={t("export.scope")}
            hint={
              options.scope === "all"
                ? t("export.pagesHint", { count: Math.max(1, pageCount) })
                : undefined
            }
          >
            <ChoiceChips
              options={[
                { value: "current" as const, label: t("export.scopeCurrent") },
                { value: "all" as const, label: t("export.scopeAll") },
              ]}
              value={options.scope}
              disabled={busy}
              onPick={(scope) => setOptions((current) => ({ ...current, scope }))}
            />
          </OptionRow>
          <OptionRow label={t("export.quality")}>
            <ChoiceChips
              options={IMAGE_SCALES.map((scale) => ({
                value: scale,
                label: t("export.scale", { times: scale }),
              }))}
              value={options.scale}
              disabled={busy}
              onPick={(scale) => setOptions((current) => ({ ...current, scale }))}
            />
          </OptionRow>
          <div className="flex flex-col gap-1">
            <button
              type="button"
              role="checkbox"
              aria-checked={options.transparent}
              disabled={busy}
              onClick={() =>
                setOptions((current) => ({ ...current, transparent: !current.transparent }))
              }
              className="flex h-6 items-center gap-1.5 rounded-md px-1.5 text-xs text-foreground hover:bg-secondary disabled:text-disabled"
            >
              <span
                className={cn(
                  "flex h-3.5 w-3.5 items-center justify-center rounded-sm border",
                  options.transparent
                    ? "border-primary bg-primary text-primary-foreground"
                    : "border-muted-foreground/50 bg-background",
                )}
              >
                {options.transparent && <Icon name="check" size={10} strokeWidth={3} />}
              </span>
              {t("export.transparent")}
            </button>
            <p className="px-1.5 text-xs text-tertiary">{t("export.transparentHint")}</p>
          </div>
          {error && (
            <p role="alert" className="text-xs text-destructive">
              {error}
            </p>
          )}
          {busy && progress && (
            <p role="status" className="text-xs text-tertiary">
              {t("export.pagesDone", { done: progress.done, total: progress.total })}
            </p>
          )}
        </div>
        <div className="flex h-12 shrink-0 items-center justify-end gap-2 border-t border-border px-4">
          <Button variant="secondary" disabled={busy} onClick={onClose}>
            {t("common.cancel")}
          </Button>
          <Button type="submit" disabled={busy}>
            {busy ? t("export.working") : t("export.confirm")}
          </Button>
        </div>
      </form>
    </Modal>
  );
}

export function BookDialog({
  kind,
  context,
  pages,
  onClose,
}: {
  kind: BookKind;
  context: ExportContext;
  pages: PageSummary[];
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const [index, setIndex] = useState(0);
  const [format, setFormat] = useState<"svg" | "emf">("svg");
  const count = kind === "svg" ? 1 : pages.length;
  const [error, setError] = useState("");
  const task = useRef<AbortController | null>(null);
  useEffect(() => () => task.current?.abort(), []);
  const close = () => {
    task.current?.abort();
    onClose();
  };
  const save = async () => {
    if (task.current) return;
    const control = new AbortController();
    task.current = control;
    setIndex(1);
    setError("");
    try {
      const saved =
        kind === "svg"
          ? await (format === "svg" ? exportSvgFile : exportEmfFile)(context, control.signal)
          : await exportBook(
              kind,
              context,
              pages,
              [t("export.columnNumber"), t("export.columnText")],
              control.signal,
              setIndex,
            );
      if (saved && !control.signal.aborted) close();
    } catch (e) {
      if (!control.signal.aborted) setError(exportErrorMessage(e, (k) => t(k)));
    } finally {
      task.current = null;
      if (!control.signal.aborted) setIndex(0);
    }
  };
  return (
    <Modal
      centeredTitle
      title={t("export.packTitle", { format: t(`export.${kind}`) })}
      className="w-96 max-w-full"
      onClose={close}
    >
      <div className="flex flex-col gap-4 px-6 pb-5 pt-2 text-menu">
        {kind === "svg" && (
          <OptionRow label={t("export.fileFormat")}>
            <ChoiceChips<"svg" | "emf">
              value={format}
              options={(["svg", "emf"] as const).map((value) => ({
                value,
                label: value.toUpperCase(),
              }))}
              disabled={index > 0}
              onPick={(value) => {
                setFormat(value);
                setError("");
              }}
            />
          </OptionRow>
        )}
        <p>{t("export.detail." + (kind === "svg" ? format : kind))}</p>
        {index > 0 && (
          <div role="status">
            {t("export.packProgress", { index, count })}
            <progress className="block w-full accent-primary" value={index} max={count} />
          </div>
        )}
        {error && (
          <div role="alert" className="text-destructive">
            {error}
          </div>
        )}
        <div className="flex justify-end gap-3">
          <Button variant="secondary" size="sm" onClick={close}>
            {t("common.cancel")}
          </Button>
          <Button size="sm" disabled={index > 0} onClick={() => void save()}>
            {t("export.confirm")}
          </Button>
        </div>
      </div>
    </Modal>
  );
}
