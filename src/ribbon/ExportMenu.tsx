import { copyPng } from "@/lib/systemClipboard";
import { PRIMARY_FORMATS, MORE_FORMATS, IMAGE_FORMATS, canExport, type ExportKind, type BookKind, type ExportContext } from "@/lib/export";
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
  DraftingCompass,
  Film,
} from "lucide-react";
import { PdfIcon, PrintIcon } from "./fileMenuIcons";
import { useEffect, useMemo, useId, useRef, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";

import { Icon } from "@/components/icons/Icon";
import { Button } from "@/components/ui/button";
import { Modal } from "@/components/ui/Modal";
import {
  IMAGE_SCALES,
  imageSource,
  imagePageIndices,
  pixelSize,
  rasterizePage,
  svgPageSize,
  exportErrorMessage,
  exportSvgFile,
  exportEmfFile,
  exportDxfFile,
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
  dxf: DraftingCompass,
  gif: Film,
};

export function FormatIcon({ format }: { format: ExportKind }) {
  if (format === "image") return <FileImage size={16} strokeWidth={1.5} />;
  if (format === "pdf") return <PdfIcon />;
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
  const { openExport, print, scene } = useEditorActions();
  const row = (format: (typeof PRIMARY_FORMATS | typeof MORE_FORMATS)[number]) => ({
    label: t(format.label),
    iconNode: <FormatIcon format={format.kind} />,
    disabled: !canExport(format, scene),
    onPick: () => openExport(format.kind),
  });
  return (
    <RibbonMenu
      label={t("qat.export")}
      trigger={ExportTrigger}
      popupClassName="min-w-file-popup"
      items={[
        ...PRIMARY_FORMATS.map(row),
        { separator: true },
        ...MORE_FORMATS.map(row),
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

function ImagePreview({ options, page, currentPage }: { options: ImageExportOptions; page?: number; currentPage: number }) {
  const { scope, selection, transparent } = options;
  const { t } = useTranslation();
  const [preview, setPreview] = useState<{
    url: string;
    size: ReturnType<typeof svgPageSize>;
  } | string>();
  useEffect(() => {
    let active = true;
    let url: string | undefined;
    void imageSource({ scope, selection, transparent, scale: 1 }, page, currentPage)
      .then((svg) => {
        if (!active) return;
        const size = svgPageSize(svg);
        url = URL.createObjectURL(new Blob([svg], { type: "image/svg+xml" }));
        setPreview({ url, size });
      })
      .catch((error: unknown) => {
        if (active) setPreview(exportErrorMessage(error, (key) => t(key)));
      });
    return () => {
      active = false;
      if (url) URL.revokeObjectURL(url);
    };
  }, [scope, selection, transparent, page, currentPage, t]);
  const pixels = preview && typeof preview !== "string" && pixelSize(preview.size, options.scale);
  return (
    <div className="flex min-h-48 flex-1 flex-col items-center justify-center gap-3 bg-secondary p-4">
      {preview && typeof preview !== "string" && pixels ? (
        <>
          <img src={preview.url} alt={t("export.preview")} className="h-52 w-full object-contain" />
          <span className="text-xs text-muted-foreground">
            {pixels.width} × {pixels.height} px
          </span>
        </>
      ) : (
        <span role="status" className="text-xs">
          {typeof preview === "string" ? preview : t("rail.loading")}
        </span>
      )}
    </div>
  );
}

/**
 * 「导出为图片」配置格式、范围、清晰度和透明背景。
 * 点「导出」把整套选项交给 `onExport`（由编辑器实现：逐页取 SVG、栅格化、保存）；
 * 返回 0（用户取消了另存为）时浮层留着，可以改了选项再试。
 */
export function ExportImageDialog({
  pageCount,
  pages,
  selection,
  currentPage = 0,
  initialScope = "current",
  onExport,
  onClose,
}: {
  /** 文档的页数：给「全部页」的提示用。 */
  pageCount: number;
  pages?: PageSummary[];
  selection?: string[];
  currentPage?: number;
  initialScope?: "current" | "selection";
  /** 执行导出；返回保存的文件数（0 = 用户取消），失败抛出。 */
  onExport: (
    options: ImageExportOptions,
    onProgress: (done: number, total: number) => void,
  ) => Promise<number>;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const [options, setOptions] = useState<ImageExportOptions>({ ...DEFAULT_IMAGE_OPTIONS, scope: initialScope });
  const [picked, setPicked] = useState([currentPage]);
  const format = options.format ?? "png";
  const spec = IMAGE_FORMATS.find((item) => item.extension === format)!;
  const opaque = !spec.transparent;
  const combined = format === "tiff" || format === "ps";
  const target = useMemo<ImageExportOptions>(
    () => ({
      ...options,
      ...(opaque ? { transparent: false } : {}),
      ...(!spec.multi && options.scope !== "selection" ? { scope: "current" as const } : {}),
      ...(options.scope === "selection" ? { selection } : {}),
      ...(options.scope === "pages" && spec.multi ? { pages: picked } : {}),
    }),
    [options, opaque, spec.multi, selection, picked],
  );
  const indices = imagePageIndices(target, pageCount);
  const ready = indices.length > 0 && (target.scope !== "selection" || !!target.selection?.length);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null);

  const copy = async () => {
    if (busy || format !== "png" || indices.length !== 1) return;
    setBusy(true);
    setProgress(null);
    setError(null);
    const ok = await copyPng(async () =>
      rasterizePage(await imageSource(target, indices[0]), target.scale),
    );
    setBusy(false);
    if (ok) onClose();
    else setError(t("export.copyFailed"));
  };

  const submit = async () => {
    if (!ready || busy) return;
    setBusy(true);
    setError(null);
    setProgress(null);
    try {
      const saved = await onExport(target, (done, total) => setProgress({ done, total }));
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
      className="w-dialog-w max-w-full"
    >
      <form
        className="flex min-h-0 flex-1 flex-col"
        onSubmit={(event) => {
          event.preventDefault();
          void submit();
        }}
      >
        <div className="flex min-h-0 overflow-auto">
          <div className="flex w-80 max-w-full shrink-0 flex-col gap-3 p-4">
            <OptionRow label={t("export.fileFormat")}>
              <ChoiceChips<NonNullable<ImageExportOptions["format"]>>
                options={IMAGE_FORMATS.map(({ extension }) => ({
                  value: extension,
                  label: extension.toUpperCase(),
                }))}
                value={format}
                disabled={busy}
                onPick={(format) => setOptions((current) => ({ ...current, format }))}
              />
            </OptionRow>
            <OptionRow
              label={t("export.scope")}
              hint={
                target.scope === "all" || target.scope === "pages"
                  ? t(combined ? "export.combinedHint" : "export.pagesHint", { count: indices.length })
                  : undefined
              }
            >
              <ChoiceChips
                options={[
                  { value: "current" as const, label: t("export.scopeCurrent") },
                  ...(!spec.multi ? [] : [
                    { value: "all" as const, label: t("export.scopeAll") },
                    { value: "pages" as const, label: t("export.scopePages") },
                  ]),
                  ...(selection?.length
                    ? [{ value: "selection" as const, label: t("export.scopeSelection") }]
                    : []),
                ]}
                value={target.scope}
                disabled={busy}
                onPick={(scope) => setOptions((current) => ({ ...current, scope }))}
              />
            </OptionRow>
            {target.scope === "pages" && (
              <fieldset
                disabled={busy}
                aria-label={t("export.scopePages")}
                className="max-h-32 overflow-y-auto rounded-md border border-border p-1"
              >
                {Array.from({ length: pageCount }, (_, i) => (
                  <label
                    key={i}
                    className="flex items-center gap-2 px-2 py-1 text-xs hover:bg-secondary"
                  >
                    <input
                      type="checkbox"
                      checked={picked.includes(i)}
                      onChange={(event) => {
                        const on = event.currentTarget.checked;
                        setPicked((old) => (on ? [...old, i] : old.filter((n) => n !== i)));
                      }}
                    />
                    <span className="truncate">
                      {i + 1} · {pages?.[i]?.name}
                    </span>
                  </label>
                ))}
              </fieldset>
            )}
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
                aria-checked={target.transparent}
                disabled={busy || opaque}
                onClick={() =>
                  setOptions((current) => ({ ...current, transparent: !current.transparent }))
                }
                className="flex h-6 items-center gap-1.5 rounded-md px-1.5 text-xs text-foreground hover:bg-secondary disabled:text-disabled"
              >
                <span
                  className={cn(
                    "flex h-3.5 w-3.5 items-center justify-center rounded-sm border",
                    target.transparent
                      ? "border-primary bg-primary text-primary-foreground"
                      : "border-muted-foreground/50 bg-background",
                  )}
                >
                  {target.transparent && <Icon name="check" size={10} strokeWidth={3} />}
                </span>
                {t("export.transparent")}
              </button>
              <p className="px-1.5 text-xs text-tertiary">
                {t(format === "ps" || format === "eps" ? "export.printHint" : format === "jpg" ? "export.jpgHint" : "export.transparentHint")}
              </p>
            </div>
            {error && (
              <p role="alert" className="text-xs text-destructive">
                {error}
              </p>
            )}
            {progress && (busy || (!error && progress.done < progress.total)) && (
              <p role="status" className="text-xs text-tertiary">
                {t("export.pagesDone", { done: progress.done, total: progress.total })}
              </p>
            )}
          </div>
          {pages && ready && (
            <ImagePreview
              key={JSON.stringify([target.scope, indices[0], target.transparent, target.selection])}
              options={target}
              page={indices[0]}
              currentPage={currentPage}
            />
          )}
        </div>
        <div className="flex h-12 shrink-0 items-center justify-end gap-2 border-t border-border px-4">
          {format === "png" && indices.length === 1 && (
            <Button
              variant="outline"
              className="mr-auto"
              disabled={busy || !ready}
              onClick={() => void copy()}
            >
              {t("export.copy")}
            </Button>
          )}
          <Button variant="secondary" disabled={busy} onClick={onClose}>
            {t("common.cancel")}
          </Button>
          <Button type="submit" disabled={busy || !ready}>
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
  const [scale, setScale] = useState<1 | 2>(1);
  const [repeat, setRepeat] = useState<"loop" | "once">("loop");
  const [frameCount, setFrameCount] = useState(0);
  const count = kind === "gif" ? frameCount : kind === "svg" || kind === "dxf" ? 1 : pages.length;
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
      setFrameCount(0);
      const saved =
        kind === "gif"
          ? await (
              await import("@/lib/exportGif")
            ).exportGif(context, scale, repeat === "loop", control.signal, (frame, total) => {
              setFrameCount(total);
              setIndex(frame);
            })
          : kind === "svg" || kind === "dxf"
            ? await (
                kind === "dxf" ? exportDxfFile : format === "svg" ? exportSvgFile : exportEmfFile
              )(context, control.signal)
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
        {kind === "gif" && (
          <>
            <OptionRow label={t("export.quality")}>
              <ChoiceChips<1 | 2>
                value={scale}
                options={([1, 2] as const).map((value) => ({
                  value,
                  label: t("export.scale", { times: value }),
                }))}
                disabled={index > 0}
                onPick={(value) => {
                  setScale(value);
                  setError("");
                }}
              />
            </OptionRow>
            <OptionRow label={t("export.playback")}>
              <ChoiceChips<"loop" | "once">
                value={repeat}
                options={(["loop", "once"] as const).map((value) => ({
                  value,
                  label: t(`export.${value}`),
                }))}
                disabled={index > 0}
                onPick={setRepeat}
              />
            </OptionRow>
          </>
        )}
        {kind === "svg" && (
          <OptionRow label={t("export.fileFormat")}>
            <ChoiceChips<"svg" | "emf">
              value={format}
              options={MORE_FORMATS.find((f) => f.kind === "svg")!.extensions.map((value) => ({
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
            {count
              ? t(kind === "gif" ? "export.frameProgress" : "export.packProgress", { index, count })
              : t("export.working")}
            {count > 0 && (
              <progress className="block w-full accent-primary" value={index} max={count} />
            )}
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
