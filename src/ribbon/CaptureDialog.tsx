import { useEffect, useLayoutEffect, useRef, useState, type PointerEvent } from "react";
import { createPortal } from "react-dom";
import {
  ArrowUpRight,
  Check,
  Circle,
  Copy,
  Crop,
  Minus,
  Save,
  Square,
  Type,
  Undo2,
  X,
} from "lucide-react";
import { useTranslation } from "react-i18next";
import { Modal } from "@/components/ui/Modal";
import { Button } from "@/components/ui/button";
import { useEditorActions } from "@/lib/editorActions";
import { createFileSink } from "@/lib/export";
import { MAX_IMAGE_BYTES, readImagePick, type ImageContent } from "@/lib/imageAssets";
import colors from "@/lib/documentColors.json";
import {
  adjustedFrame,
  originalTone,
  framePng,
  lastCrop,
  pixelAt,
  region,
  renderFrame,
  type Mark,
} from "@/lib/screenCapture";

const tools = {
  crop: Crop,
  rect: Square,
  ellipse: Circle,
  arrow: ArrowUpRight,
  line: Minus,
  text: Type,
};
type Frame = HTMLCanvasElement;
type Props = {
  frame: Promise<Frame | null>;
  close: () => void;
  applyEdit?: (value: ImageContent) => Promise<void>;
};

export function CaptureDialog({ frame, close, applyEdit }: Props) {
  const { t } = useTranslation();
  const { openCapture } = useEditorActions();
  const editing = !!applyEdit;
  const [result, setResult] = useState<{ request: Props["frame"]; source?: Frame }>();
  useEffect(() => {
    let live = true;
    frame.then(
      (value) => {
        if (!live) return;
        if (value || editing) setResult({ request: frame, source: value ?? undefined });
        else close();
      },
      () => {
        if (live) setResult({ request: frame });
      },
    );
    return () => {
      live = false;
    };
  }, [frame, close, editing]);
  const source = result?.source;
  const failed = !source;
  // 当前窗口也可以成为用户选择的目标。取帧之前不在目标上加遮罩。
  if (result?.request !== frame) return null;
  return createPortal(
    failed && applyEdit ? (
      <Modal title={t("image.edit")} onClose={close} className="max-w-md">
        <p role="alert" className="p-4">
          {t("image.loadFailed")}
        </p>
      </Modal>
    ) : failed ? (
      <Modal title={t("ribbon.screenshot")} onClose={close} className="max-w-md">
        <p role="alert" className="p-4">
          {t("capture.unavailable")}
        </p>
        <div className="flex justify-end gap-2 p-4">
          <Button variant="outline" onClick={close}>
            {t("common.cancel")}
          </Button>
          <Button onClick={() => openCapture(true)}>{t("capture.fromFile")}</Button>
        </div>
      </Modal>
    ) : (
      source && <Annotate source={source} close={close} applyEdit={applyEdit} />
    ),
    document.body,
  );
}

function Annotate({ source, close, applyEdit }: Omit<Props, "frame"> & { source: Frame }) {
  const { t } = useTranslation();
  const { insertImage } = useEditorActions();
  const canvas = useRef<Frame>(null);
  const [marks, setMarks] = useState<Mark[]>([]);
  const [kind, setKind] = useState<Mark["kind"]>("crop");
  const [color, setColor] = useState(colors.palette[16]);
  const [width, setWidth] = useState(3);
  const [draft, setDraft] = useState<Mark>();
  const [label, setLabel] = useState<Mark>();
  const [status, setStatus] = useState("");
  const [busy, setBusy] = useState(false);
  const [tone, setTone] = useState(originalTone);
  const title = t(applyEdit ? "image.edit" : "ribbon.screenshot");
  const changed =
    marks.length > 0 ||
    !!label?.text?.trim() ||
    tone.light !== 100 ||
    tone.contrast !== 100 ||
    tone.transparency !== 0;
  const crop = lastCrop(marks);
  const bounds = crop ? region(crop) : { x: 0, y: 0, w: source.width, h: source.height };
  const undo = () => {
    setDraft(undefined);
    setLabel(undefined);
    setMarks((ms) => ms.slice(0, -1));
    setStatus("");
  };
  const point = (e: PointerEvent<Frame>) => {
    const px = pixelAt(e.currentTarget, e.clientX, e.clientY);
    return { x: bounds.x + px.x, y: bounds.y + px.y };
  };
  function commitText() {
    if (label?.text?.trim()) setMarks((ms) => [...ms, label]);
    setLabel(undefined);
  }
  useLayoutEffect(() => {
    if (canvas.current) renderFrame(canvas.current, source, marks, draft ?? label);
  }, [source, marks, draft, label]);

  async function finish(action: "copy" | "save" | "insert") {
    const view = canvas.current;
    if (!view || busy || draft) return;
    setBusy(true);
    setStatus("");
    try {
      if (applyEdit && action === "insert" && !changed) {
        close();
        return;
      }
      const output = adjustedFrame(view, tone);
      if (action === "copy") {
        await navigator.clipboard.write([new ClipboardItem({ "image/png": framePng(output) })]);
        setStatus(t("capture.copied"));
        return;
      }
      const blob = await framePng(output);
      if (action === "save") {
        const sink = createFileSink({ untitled: "screenshot", filterName: () => "PNG" });
        if (
          await sink.open({
            stem: "screenshot",
            number: null,
            extension: "png",
            data: new Uint8Array(await blob.arrayBuffer()),
          })
        )
          setStatus(t("capture.saved"));
        return;
      }
      if (blob.size > MAX_IMAGE_BYTES) {
        setStatus(t("capture.large"));
        return;
      }
      const file = new File([blob], applyEdit ? "image.png" : "screenshot.png", {
        type: "image/png",
      });
      const pick = { kind: "file" as const, file };
      if (applyEdit) await applyEdit(await readImagePick(pick));
      else insertImage(pick);
      close();
    } catch {
      setStatus(t("capture.failed"));
    } finally {
      setBusy(false);
    }
  }
  const cancel = () => {
    if (!busy) close();
  };
  return (
    <Modal title={title} className="mx-3 h-5/6 w-full max-w-6xl overflow-hidden" onClose={cancel}>
      <div
        className="flex min-h-0 flex-1 flex-col"
        onKeyDown={(e) => {
          if (e.nativeEvent.isComposing || busy || e.target instanceof HTMLInputElement) return;
          if ((e.metaKey || e.ctrlKey) && !e.altKey) {
            const key = e.key.toLowerCase();
            if (["z", "s", "c"].includes(key)) {
              e.preventDefault();
              e.stopPropagation();
              if (key === "z") undo();
              else void finish(key === "s" ? "save" : "copy");
            }
          }
        }}
      >
        <div className="flex min-h-0 flex-1 items-center justify-center overflow-hidden bg-muted p-3">
          <canvas
            ref={canvas}
            tabIndex={0}
            aria-label={title}
            style={
              applyEdit
                ? {
                    filter: `brightness(${tone.light}%) contrast(${tone.contrast}%)`,
                    opacity: 1 - tone.transparency / 100,
                  }
                : undefined
            }
            className="max-h-full max-w-full cursor-crosshair touch-none outline-none"
            onPointerDown={(e) => {
              if (busy || !e.isPrimary || e.button !== 0) return;
              e.preventDefault();
              e.currentTarget.focus();
              const start = point(e);
              const mark = { kind, start, end: start, color, width };
              setStatus("");
              if (kind === "text") {
                setLabel({ ...mark, text: "" });
                return;
              }
              e.currentTarget.setPointerCapture(e.pointerId);
              setDraft(mark);
            }}
            onPointerMove={(e) => {
              if (draft && e.currentTarget.hasPointerCapture(e.pointerId))
                setDraft({ ...draft, end: point(e) });
            }}
            onPointerCancel={() => setDraft(undefined)}
            onPointerUp={(e) => {
              if (!draft || !e.currentTarget.hasPointerCapture(e.pointerId)) return;
              const mark = { ...draft, end: point(e) };
              setDraft(undefined);
              const { w, h } = region(mark);
              if (mark.kind === "line" || mark.kind === "arrow" ? w + h < 2 : w < 2 || h < 2)
                return;
              setMarks((ms) => [...ms, mark]);
              if (mark.kind === "crop") setKind("rect");
            }}
          />
        </div>
        <div className="flex min-h-8 flex-wrap items-center justify-center gap-2 px-2 text-xs text-muted-foreground">
          <span className="tabular-nums">
            {bounds.w} × {bounds.h} px
          </span>
          {label ? (
            <input
              autoFocus
              className="h-7 rounded-sm border px-2 text-foreground"
              value={label.text}
              aria-label={t("capture.text")}
              onChange={(e) => setLabel({ ...label, text: e.target.value })}
              onBlur={commitText}
              onKeyDown={(e) => {
                e.stopPropagation();
                if (e.nativeEvent.isComposing) return;
                if (e.key === "Escape") {
                  e.preventDefault();
                  setLabel(undefined);
                }
                if (e.key === "Enter") {
                  e.preventDefault();
                  canvas.current?.focus();
                }
              }}
            />
          ) : (
            <span role="status">
              {status ||
                (kind === "crop" ? t("capture.hint") : kind === "text" ? t("capture.pin") : "")}
            </span>
          )}
        </div>
        {applyEdit && (
          <fieldset
            disabled={busy}
            className="flex flex-wrap items-center justify-center gap-4 border-t p-2 text-xs"
          >
            {(["light", "contrast", "transparency"] as const).map((key) => (
              <label key={key} className="flex items-center gap-2">
                {t(`image.${key}`)}
                <input
                  type="range"
                  min={0}
                  max={key === "transparency" ? 100 : 200}
                  value={tone[key]}
                  aria-label={t(`image.${key}`)}
                  onChange={(e) => {
                    setTone({ ...tone, [key]: Number(e.target.value) });
                    setStatus("");
                  }}
                />
                <span className="w-10 tabular-nums">{tone[key]}%</span>
              </label>
            ))}
            <Button
              size="sm"
              variant="outline"
              disabled={!changed}
              onClick={() => {
                setTone(originalTone);
                setMarks([]);
                setLabel(undefined);
                setKind("crop");
                setStatus("");
              }}
            >
              {t("image.reset")}
            </Button>
          </fieldset>
        )}
        <fieldset
          disabled={busy}
          className="flex min-w-0 flex-wrap items-center justify-center gap-1 border-t p-2"
        >
          {(Object.keys(tools) as Mark["kind"][]).map((id) => {
            const Icon = tools[id];
            const name = t(`capture.${id}`);
            return (
              <Button
                key={id}
                size="icon"
                variant={kind === id ? "secondary" : "ghost"}
                aria-label={name}
                title={name}
                aria-pressed={kind === id}
                className={kind === id ? "text-primary" : ""}
                onClick={() => {
                  setKind(id);
                  setStatus("");
                }}
              >
                <Icon size={18} />
              </Button>
            );
          })}
          <input
            type="color"
            className="mx-1 h-6 w-6 cursor-pointer"
            value={color}
            aria-label={t("capture.color")}
            title={t("capture.color")}
            onChange={(e) => setColor(e.target.value)}
          />
          <select
            className="h-7 rounded-sm border bg-background text-xs"
            aria-label={t("capture.width")}
            value={width}
            onChange={(e) => setWidth(Number(e.target.value))}
          >
            {[1, 2, 3, 4, 6, 8, 12].map((n) => (
              <option key={n} value={n}>
                {n} px
              </option>
            ))}
          </select>
          <div className="mx-1 h-5 border-l" />
          <Button
            variant="ghost"
            size="icon"
            title={t("qat.undo")}
            aria-label={t("qat.undo")}
            onClick={undo}
            disabled={!marks.length && !label}
          >
            <Undo2 size={18} />
          </Button>
          <Button
            variant="ghost"
            size="icon"
            title={t("capture.copy")}
            aria-label={t("capture.copy")}
            onClick={() => void finish("copy")}
          >
            <Copy size={18} />
          </Button>
          <Button
            variant="ghost"
            size="icon"
            title={t("qat.save")}
            aria-label={t("qat.save")}
            onClick={() => void finish("save")}
          >
            <Save size={18} />
          </Button>
          <Button
            size="icon"
            variant="ghost"
            title={t("common.cancel")}
            aria-label={t("common.cancel")}
            onClick={cancel}
          >
            <X size={18} />
          </Button>
          {applyEdit && (
            <span className="mx-2 text-xs text-muted-foreground">{t("image.applyHint")}</span>
          )}
          <Button size="sm" onClick={() => void finish("insert")}>
            <Check size={16} />
            {t(applyEdit ? "common.apply" : "common.confirm")}
          </Button>
        </fieldset>
      </div>
    </Modal>
  );
}
