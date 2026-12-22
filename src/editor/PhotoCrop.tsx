import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Modal } from "@/components/ui/Modal";
import { Button } from "@/components/ui/button";
import type { ImageContent } from "@/lib/imageAssets";
import type { RenderItem } from "@/lib/types/bindings/RenderItem";

export function PhotoCrop({
  source,
  item,
  close,
  apply,
}: {
  source: ImageContent;
  item: RenderItem;
  close: () => void;
  apply: (v: ImageContent) => void;
}) {
  const { t } = useTranslation();
  const canvas = useRef<HTMLCanvasElement>(null);
  const [image, ready] = useState<HTMLImageElement>();
  const [error, fail] = useState(false);
  const [values, change] = useState({ scale: 100, horizontal: 50, vertical: 50 });
  const ratio = item.timeline_field ? Math.max(0.1, Math.min(10, item.width / item.height)) : 1;
  useEffect(() => {
    const img = new Image();
    img.onload = () => ready(img);
    img.onerror = () => fail(true);
    img.src = source.data_url;
    return () => {
      img.onload = img.onerror = null;
    };
  }, [source]);
  useEffect(() => {
    const c = canvas.current;
    const ctx = c?.getContext("2d");
    if (!image || !c || !ctx) return;
    const w = (Math.min(image.naturalWidth, image.naturalHeight * ratio) * 100) / values.scale;
    const h = w / ratio;
    ctx.clearRect(0, 0, c.width, c.height);
    ctx.drawImage(
      image,
      ((image.naturalWidth - w) * values.horizontal) / 100,
      ((image.naturalHeight - h) * values.vertical) / 100,
      w,
      h,
      0,
      0,
      c.width,
      c.height,
    );
  }, [image, ratio, values]);
  return (
    <Modal title={t("structure.crop")} onClose={close} className="max-h-full max-w-full w-dialog-w">
      <div className="flex min-h-0 flex-col gap-3 overflow-auto p-5 text-menu">
        <figure className="flex items-center justify-center gap-4 rounded-md border bg-muted p-3">
          <canvas
            ref={canvas}
            width={Math.round(768 * Math.min(1, ratio))}
            height={Math.round(768 / Math.max(1, ratio))}
            className="max-h-52 max-w-64 rounded-sm"
          />
          {!item.timeline_field && (
            <figcaption className="whitespace-pre-wrap">{item.raw_text}</figcaption>
          )}
        </figure>
        {(["scale", "horizontal", "vertical"] as const).map((k) => (
          <label key={k} className="flex items-center gap-3">
            <span className="w-24">{t("structure." + k)}</span>
            <input
              type="range"
              className="flex-1 accent-primary"
              min={k === "scale" ? 100 : 0}
              max={k === "scale" ? 400 : 100}
              value={values[k]}
              onChange={(e) => change({ ...values, [k]: Number(e.target.value) })}
            />
            <span className="w-12 text-right tabular-nums">{values[k]}%</span>
          </label>
        ))}
        {error && <p role="alert">{t("cards.photoError")}</p>}
        <Button
          disabled={!image || error}
          onClick={() => {
            try {
              if (canvas.current) apply({ name: "crop.png", data_url: canvas.current.toDataURL() });
            } catch {
              fail(true);
            }
          }}
        >
          {t("structure.apply")}
        </Button>
      </div>
    </Modal>
  );
}
