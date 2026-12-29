import { copyPng, copySvg } from "@/lib/systemClipboard";
import {
  PRIMARY_FORMATS,
  MORE_FORMATS,
  IMAGE_FORMATS,
  canExport,
  type ExportKind,
  type BookKind,
  type ExportContext,
} from "@/lib/export";
import { exportBook } from "@/lib/exportBook";
import { readImageOptions, writeImageOptions } from "@/lib/exportOptions";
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
import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";

import { Icon } from "@/components/icons/Icon";
import { Button } from "@/components/ui/button";
import { Modal } from "@/components/ui/Modal";
import {
  IMAGE_SCALES,
  EXPORT_FORMATS,
  pageWriter,
  rasterPdfPages,
  type PaperOptions,
  imageSource,
  sheetViews,
  imagePageIndices,
  pixelSize,
  rasterizePage,
  svgPageSize,
  parseSvg,
  exportErrorMessage,
  exportSvgFile,
  exportEmfFile,
  exportDxfFile,
  type ImageExportOptions,
  DEFAULT_IMAGE_OPTIONS,
} from "@/lib/export";
import { exportPdf } from "@/lib/ipc";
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
        {
          label: t("export.pdfOptions"),
          iconNode: <PdfIcon />,
          disabled: !scene?.pages.length,
          onPick: () => openExport("pdf", "settings"),
        },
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

type ExportControls = {
  gridFor?: ImageExportOptions["gridFor"];
  onSwitch?: (kind: ExportKind) => void;
};
function FormatPicker({
  kind,
  busy,
  onSwitch,
}: ExportControls & { kind: ExportKind; busy: boolean }) {
  const { t } = useTranslation();
  if (!onSwitch) return null;
  return (
    <label className="flex items-center justify-between gap-2 text-xs">
      {t("export.destination")}
      <select
        className="h-7 min-w-32 rounded-sm border border-border bg-background px-2"
        value={kind}
        disabled={busy}
        onChange={(event) => onSwitch(event.target.value as ExportKind)}
      >
        {EXPORT_FORMATS.map((f) => (
          <option key={f.kind} value={f.kind}>
            {t(f.label)}
          </option>
        ))}
      </select>
    </label>
  );
}

function PageList({
  busy,
  pageCount,
  pages,
  picked,
  setPicked,
}: {
  busy: boolean;
  pageCount: number;
  pages?: PageSummary[];
  picked: number[];
  setPicked: (update: (old: number[]) => number[]) => void;
}) {
  const { t } = useTranslation();
  return (
    <fieldset
      disabled={busy}
      aria-label={t("export.scopePages")}
      className="max-h-32 overflow-y-auto rounded-md border border-border p-1"
    >
      {Array.from({ length: pageCount }, (_, i) => (
        <label key={i} className="flex items-center gap-2 px-2 py-1 text-xs hover:bg-secondary">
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
  );
}

function Check({
  label,
  checked,
  change,
  disabled,
}: {
  label: string;
  checked: boolean;
  change: (value: boolean) => void;
  disabled: boolean;
}) {
  return (
    <label className="flex min-h-6 cursor-pointer items-center gap-2 text-xs">
      <input
        type="checkbox"
        className="accent-primary"
        checked={checked}
        disabled={disabled}
        onChange={(e) => change(e.currentTarget.checked)}
      />
      {label}
    </label>
  );
}

/** 交给导出流程的选项里不带没用的项：没挑格式、没开分带就不写这两项。 */
function tidy(options: ImageExportOptions): ImageExportOptions {
  const next = { ...options };
  if (!next.format) delete next.format;
  if (!next.tile_oversize) delete next.tile_oversize;
  return next;
}

function usePaper(
  gridFor: ExportControls["gridFor"],
  busy: boolean,
  extras: boolean,
  canPaginate = false,
) {
  const { t } = useTranslation();
  // 纸面选项跟着具体页面走（去底 / 裁边 / 分页 / 网格），不记上次，每次从关开始
  const [omit, setOmit] = useState(false);
  const [paginate, setPaginate] = useState(false);
  const [crop, setCrop] = useState(false);
  const [grid, setGrid] = useState(false);
  const options: PaperOptions = {
    ...(omit ? { omit_background: true } : {}),
    ...(crop ? { crop: true } : {}),
    ...(canPaginate && paginate ? { paginate: true } : {}),
  };
  const forPage = (index: number) => ({
    ...options,
    ...(grid && gridFor ? { grid: gridFor(index) } : {}),
  });
  const controls = (
    <div className="flex flex-wrap gap-x-3">
      {canPaginate && (
        <div className="w-full">
          <Check
            label={t("export.paginate")}
            checked={paginate}
            change={setPaginate}
            disabled={busy}
          />
          {paginate && <p className="mb-1 text-xs text-tertiary">{t("export.paginateHint")}</p>}
        </div>
      )}
      <Check label={t("export.omitBackground")} checked={omit} change={setOmit} disabled={busy} />
      {extras && <Check label={t("export.crop")} checked={crop} change={setCrop} disabled={busy} />}
      {extras && gridFor && (
        <Check label={t("export.grid")} checked={grid} change={setGrid} disabled={busy} />
      )}
    </div>
  );
  return { controls, forPage, omit, options: { ...options, ...(grid ? { gridFor } : {}) } };
}

function ImagePreview({
  options,
  page,
  currentPage,
}: {
  options: ImageExportOptions;
  page?: number;
  currentPage: number;
}) {
  const { scope, selection, transparent, omit_background, crop, paginate } = options;
  const point = options.gridFor?.(page ?? currentPage) ?? options.grid;
  const x = point?.x,
    y = point?.y;
  const { t } = useTranslation();
  const [preview, setPreview] = useState<
    | {
        url: string;
        size: ReturnType<typeof svgPageSize>;
        count: number;
      }
    | string
  >();
  useEffect(() => {
    let active = true;
    let url: string | undefined;
    void imageSource(
      {
        scope,
        selection,
        transparent,
        scale: 1,
        omit_background,
        crop,
        paginate,
        grid: x && y ? { x, y } : undefined,
      },
      page,
      currentPage,
    )
      .then((svg) => {
        if (!active) return;
        const views = sheetViews(svg);
        const first = views.at(0);
        const size = svgPageSize(first);
        url = URL.createObjectURL(new Blob([first], { type: "image/svg+xml" }));
        setPreview({ url, size, count: views.count });
      })
      .catch((error: unknown) => {
        if (active) setPreview(exportErrorMessage(error, (key) => t(key)));
      });
    return () => {
      active = false;
      if (url) URL.revokeObjectURL(url);
    };
  }, [scope, selection, transparent, page, currentPage, t, omit_background, crop, paginate, x, y]);
  const pixels = preview && typeof preview !== "string" && pixelSize(preview.size, options.scale);
  return (
    <div className="flex min-h-48 flex-1 flex-col items-center justify-center gap-3 bg-secondary p-4">
      {preview && typeof preview !== "string" && pixels ? (
        <>
          {paginate && (
            <span className="text-xs">{t("export.sheetCount", { count: preview.count })}</span>
          )}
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
  gridFor,
  onSwitch,
}: ExportControls & {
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
  // 格式、清晰度、透明背景、分带记住上次的；范围按入口定，页清单更不记
  const [options, setOptions] = useState<ImageExportOptions>(() => ({
    ...DEFAULT_IMAGE_OPTIONS,
    ...readImageOptions(),
    scope: initialScope,
  }));
  const { format: pickedFormat, scale, transparent, tile_oversize } = options;
  useEffect(() => {
    writeImageOptions({
      format: pickedFormat,
      scale,
      transparent,
      tile_oversize,
    });
  }, [pickedFormat, scale, transparent, tile_oversize]);
  const [picked, setPicked] = useState([currentPage]);
  const format = options.format ?? "png";
  const spec = IMAGE_FORMATS.find((item) => item.extension === format)!;
  const opaque = !spec.transparent;
  const combined = format === "tiff" || format === "ps";
  const [busy, setBusy] = useState(false);
  const paper = usePaper(gridFor, busy, true, format === "png" || format === "jpg");
  // 记着的清晰度不在档位里：就是上次的「自定义」，打开时回到那一档
  const [custom, setCustom] = useState<string | null>(() => {
    const { scale } = readImageOptions();
    return scale !== undefined && Number.isFinite(scale) && !(IMAGE_SCALES as readonly number[]).includes(scale)
      ? String(scale)
      : null;
  });
  const validScale = custom === null || (Number(custom) >= 0.25 && Number(custom) <= 8);
  const target: ImageExportOptions = tidy({
    ...(options.scope === "selection" ? {} : paper.options),
    ...options,
    ...(custom !== null && validScale ? { scale: Number(custom) } : {}),
    ...(opaque ? { transparent: false } : {}),
    ...(!spec.multi && options.scope !== "selection" ? { scope: "current" as const } : {}),
    ...(options.scope === "selection" ? { selection } : {}),
    ...(options.scope === "pages" && spec.multi ? { pages: picked } : {}),
  });
  const indices = imagePageIndices(target, pageCount);
  const ready =
    validScale &&
    indices.length > 0 &&
    (target.scope !== "selection" || !!target.selection?.length);
  const [error, setError] = useState<string | null>(null);
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null);

  const copy = async () => {
    if (busy || format !== "png" || indices.length !== 1) return;
    setBusy(true);
    setProgress(null);
    setError(null);
    const ok = await copyPng(async () =>
      rasterizePage(await imageSource(target, indices[0], currentPage), target.scale),
    );
    setBusy(false);
    if (ok) onClose();
    else setError(t("export.copyFailed"));
  };

  /** 把这一页（或选区）的 SVG 写进系统剪贴板：能直接贴进支持矢量图的软件。 */
  const copyAsSvg = async () => {
    if (busy || indices.length !== 1 || target.paginate) return;
    setBusy(true);
    setProgress(null);
    setError(null);
    try {
      // 与「复制 PNG」同一个写法：取图的往返放在剪贴板写入的工厂里，写入本身仍在点击栈内发起
      const ok = await copySvg(async () => {
        const svg = await imageSource(target, indices[0], currentPage);
        // 独立 SVG 的无单位长度会被按 CSS px 读取，贴进别的软件会缩成 3/4
        const { width, height } = svgPageSize(svg);
        const root = parseSvg(svg).documentElement;
        root.setAttribute("width", width + "pt");
        root.setAttribute("height", height + "pt");
        return new TextEncoder().encode(new XMLSerializer().serializeToString(root));
      });
      setBusy(false);
      if (ok) onClose();
      else setError(t("export.copyFailed"));
    } catch (err) {
      setBusy(false);
      setError(exportErrorMessage(err, (key) => t(key)));
    }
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
      className="w-dialog-w max-w-full max-h-full"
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
            <FormatPicker kind="image" busy={busy} onSwitch={onSwitch} />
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
                !target.paginate && (target.scope === "all" || target.scope === "pages")
                  ? t(combined ? "export.combinedHint" : "export.pagesHint", {
                      count: indices.length,
                    })
                  : undefined
              }
            >
              <ChoiceChips
                options={[
                  { value: "current" as const, label: t("export.scopeCurrent") },
                  ...(!spec.multi
                    ? []
                    : [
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
              <PageList {...{ busy, pageCount, pages, picked, setPicked }} />
            )}
            <OptionRow label={t("export.quality")}>
              <ChoiceChips<number>
                options={[
                  ...IMAGE_SCALES.map((scale) => ({
                    value: scale,
                    label: t("export.scale", { times: scale }),
                  })),
                  { value: 0, label: t("export.custom") },
                ]}
                value={custom === null ? options.scale : 0}
                disabled={busy}
                onPick={(scale) => {
                  setCustom(scale ? null : String(options.scale));
                  if (scale) setOptions((current) => ({ ...current, scale }));
                }}
              />
              {custom !== null && (
                <label className="mt-1 flex items-center gap-2 text-xs">
                  {t("export.customScale")}
                  <input
                    type="number"
                    required
                    step="any"
                    min="0.25"
                    max="8"
                    value={custom}
                    disabled={busy}
                    aria-invalid={!validScale}
                    onChange={(e) => {
                      const value = e.currentTarget.value;
                      setCustom(value);
                      // 合法的自定义值同步进清晰度：记的是它，重开对话框才回得到这一档
                      const number = Number(value);
                      if (number >= 0.25 && number <= 8)
                        setOptions((current) => ({ ...current, scale: number }));
                    }}
                    className="h-7 w-20 rounded-sm border border-border bg-background px-2"
                  />
                </label>
              )}
            </OptionRow>
            {target.scope !== "selection" && paper.controls}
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
                {t(
                  format === "ps" || format === "eps"
                    ? "export.printHint"
                    : format === "jpg"
                      ? "export.jpgHint"
                      : "export.transparentHint",
                )}
              </p>
            </div>
            {(format === "png" || format === "jpg") && target.scope !== "selection" && (
              <div className="flex flex-col gap-1">
                <Check
                  label={t("export.tileOversize")}
                  checked={!!target.tile_oversize}
                  change={(on) => setOptions((current) => ({ ...current, tile_oversize: on }))}
                  disabled={busy}
                />
                <p className="px-1.5 text-xs text-tertiary">{t("export.tileHint")}</p>
              </div>
            )}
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
              key={JSON.stringify([
                target.scope,
                indices[0],
                target.transparent,
                target.selection,
                target.crop,
                target.paginate,
                target.omit_background,
                !!target.gridFor,
              ])}
              options={target}
              page={indices[0]}
              currentPage={currentPage}
            />
          )}
        </div>
        <div className="flex h-12 shrink-0 items-center justify-end gap-2 border-t border-border px-4">
          <div className="mr-auto flex gap-2">
            {format === "png" && !target.paginate && indices.length === 1 && (
              <Button variant="outline" disabled={busy || !ready} onClick={() => void copy()}>
                {t("export.copy")}
              </Button>
            )}
            {!target.paginate && indices.length === 1 && (
              <Button variant="outline" disabled={busy || !ready} onClick={() => void copyAsSvg()}>
                {t("export.copySvg")}
              </Button>
            )}
          </div>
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
  selection,
  gridFor,
  onSwitch,
}: ExportControls & {
  kind: BookKind | "pdf";
  selection?: string[];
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
  const current = context.currentPage ?? 0;
  const [scope, setScope] = useState<ImageExportOptions["scope"]>(
    kind === "dxf" || kind === "svg" || kind === "gif" ? "current" : "all",
  );
  const [picked, setPicked] = useState([current]);
  const chosen = pages.filter(
    (p) => scope === "all" || (scope === "pages" ? picked.includes(p.index) : p.index === current),
  );
  const ready = chosen.length > 0 && (scope !== "selection" || !!selection?.length);
  const busy = index > 0;
  const [pdfMode, setPdfMode] = useState<"vector" | "bitmap">("vector");
  const [split, setSplit] = useState(false);
  const [title, setTitle] = useState(true);
  const [navigation, setNavigation] = useState(true);
  const [viewer, setViewer] = useState<"scroll" | "paged">("scroll");
  const [percent, setPercent] = useState(100);
  const [ratio, setRatio] = useState<"16∶9" | "4∶3">("16∶9");
  const office = kind === "docx" || kind === "xlsx" || kind === "pptx";
  const paper = usePaper(
    gridFor,
    busy,
    kind === "html" || kind === "gif" || kind === "pdf",
    kind === "pdf",
  );
  const separate =
    kind === "svg" || kind === "gif" || (kind === "pdf" && split && chosen.length > 1);
  const count = kind === "gif" ? frameCount : chosen.length;
  const [error, setError] = useState("");
  const task = useRef<AbortController | null>(null);
  useEffect(() => () => task.current?.abort(), []);
  const close = () => {
    task.current?.abort();
    onClose();
  };
  const writeFiles = async (signal: AbortSignal) => {
    if (kind === "dxf")
      return exportDxfFile(context, signal, scope === "selection" ? selection : undefined);
    if (kind === "pdf") {
      const write = pageWriter(context, separate, signal);
      const grids = paper.options.gridFor
        ? pages.map((p) => paper.options.gridFor!(p.index))
        : undefined;
      const batches = separate ? chosen.map((p) => [p.index]) : [chosen.map((p) => p.index)];
      for (const [i, indices] of batches.entries()) {
        signal.throwIfAborted();
        setIndex(i + 1);
        const bytes =
          pdfMode === "bitmap"
            ? await rasterPdfPages(indices, paper.forPage, signal, (n) => setIndex(i + n))
            : (
                await exportPdf({
                  pages: indices,
                  grids,
                  omit_background: paper.omit,
                  crop: paper.options.crop,
                  paginate: paper.options.paginate,
                })
              ).slice();
        if (!(await write("pdf", bytes, indices[0]))) return false;
      }
      return true;
    }
    if (kind === "svg" || kind === "gif") {
      const write = pageWriter(context, scope !== "current", signal);
      for (const [i, p] of chosen.entries()) {
        signal.throwIfAborted();
        const page = p.index;
        if (kind !== "gif") setIndex(i + 1);
        let ok: boolean;
        if (kind === "gif") {
          const { exportGif } = await import("@/lib/exportGif");
          ok = await exportGif(
            context,
            scale,
            repeat === "loop",
            signal,
            (frame, total) => {
              setFrameCount(chosen.length * total);
              setIndex(i * total + frame);
            },
            { page: scope === "current" ? undefined : page, ...paper.forPage(page) },
            write,
          );
        } else {
          const req = { page: scope === "current" ? undefined : page, transparent: false };
          // 只导出一个 SVG 文件时把整份文档嵌进去（打开它就能还原）；多页逐个导出时不嵌
          ok =
            format === "svg"
              ? await exportSvgFile(context, signal, req, write, scope === "current")
              : await exportEmfFile(context, signal, req, write);
        }
        if (!ok) return false;
      }
      return true;
    }
    return exportBook(
      kind,
      context,
      chosen,
      [t("export.columnNumber"), t("export.columnText")],
      signal,
      setIndex,
      {
        title,
        navigation,
        percent,
        viewer,
        standard: ratio === "4∶3",
        omitBackground: paper.omit,
        paper: (p) => paper.forPage(p.index),
      },
    );
  };
  const save = async () => {
    if (task.current || !ready) return;
    const control = new AbortController();
    task.current = control;
    setIndex(1);
    setError("");
    try {
      setFrameCount(0);
      const saved = await writeFiles(control.signal);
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
      title={
        kind === "pdf"
          ? t("export.pdfOptions")
          : t("export.packTitle", { format: t(`export.${kind}`) })
      }
      className="w-96 max-w-full max-h-full"
      onClose={close}
    >
      <div className="flex min-h-0 flex-col gap-3 overflow-auto px-5 py-3 text-menu">
        <FormatPicker {...{ kind, busy, onSwitch }} />
        <OptionRow
          label={t("export.scope")}
          hint={
            !ready
              ? t("export.choosePages")
              : scope === "all" || scope === "pages"
                ? t(separate ? "export.pagesHint" : "export.combinedHint", { count: chosen.length })
                : undefined
          }
        >
          <ChoiceChips<ImageExportOptions["scope"]>
            options={[
              { value: "current", label: t("export.scopeCurrent") },
              ...(kind !== "dxf"
                ? [
                    { value: "all" as const, label: t("export.scopeAll") },
                    { value: "pages" as const, label: t("export.scopePages") },
                  ]
                : selection?.length
                  ? [{ value: "selection" as const, label: t("export.scopeSelection") }]
                  : []),
            ]}
            value={scope}
            disabled={busy}
            onPick={(v) => {
              setScope(v);
              setError("");
            }}
          />
        </OptionRow>
        {scope === "pages" && (
          <PageList pageCount={pages.length} {...{ busy, pages, picked, setPicked }} />
        )}
        {kind === "pdf" && (
          <OptionRow label={t("export.fileFormat")}>
            <ChoiceChips<"vector" | "bitmap">
              value={pdfMode}
              onPick={setPdfMode}
              disabled={busy}
              options={[
                { value: "vector", label: t("export.vector") },
                { value: "bitmap", label: t("export.bitmap") },
              ]}
            />
          </OptionRow>
        )}
        {kind === "pdf" && chosen.length > 1 && (
          <Check label={t("export.split")} checked={split} change={setSplit} disabled={busy} />
        )}
        {kind === "html" && (
          <>
            <OptionRow label={t("export.viewer")}>
              <ChoiceChips<"scroll" | "paged">
                value={viewer}
                onPick={setViewer}
                disabled={busy}
                options={[
                  { value: "scroll", label: t("export.viewerScroll") },
                  { value: "paged", label: t("export.viewerPaged") },
                ]}
              />
            </OptionRow>
            <div className="flex flex-wrap gap-x-3">
              <Check
                label={t("export.showTitle")}
                checked={title}
                change={setTitle}
                disabled={busy}
              />
              <Check
                label={t("export.navigation")}
                checked={navigation}
                change={setNavigation}
                disabled={busy}
              />
            </div>
          </>
        )}
        {kind === "pptx" && (
          <OptionRow label={t("export.ratio")}>
            <ChoiceChips<"16∶9" | "4∶3">
              value={ratio}
              onPick={setRatio}
              disabled={busy}
              options={[
                { value: "16∶9", label: "16∶9" },
                { value: "4∶3", label: "4∶3" },
              ]}
            />
          </OptionRow>
        )}
        {office && (
          <OptionRow label={t("export.fitScale")}>
            <ChoiceChips
              value={percent}
              disabled={busy}
              onPick={setPercent}
              options={[50, 75, 100].map((value) => ({ value, label: value + "%" }))}
            />
          </OptionRow>
        )}
        {(office || kind === "pdf" || kind === "gif" || kind === "html") && paper.controls}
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
        <p>
          {kind === "pdf" && pdfMode === "bitmap"
            ? t("export.bitmapHint")
            : t("export.detail." + (kind === "svg" ? format : kind))}
        </p>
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
      </div>
      <div className="flex h-12 shrink-0 items-center justify-end gap-3 border-t border-border px-5">
        <Button variant="secondary" size="sm" onClick={close}>
          {t("common.cancel")}
        </Button>
        <Button size="sm" disabled={busy || !ready} onClick={() => void save()}>
          {t("export.confirm")}
        </Button>
      </div>
    </Modal>
  );
}
