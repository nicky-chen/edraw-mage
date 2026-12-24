import { useState } from "react";
import { createPortal } from "react-dom";
import { useTranslation } from "react-i18next";
import { ArrowRight, X } from "lucide-react";

import { Modal } from "@/components/ui/Modal";
import { Button } from "@/components/ui/button";
import {
  assetIdOfHref,
  imageBatchFits,
  chooseImage,
  ImageTooLargeError,
  readImagePick,
} from "@/lib/imageAssets";
import { useImageAsset } from "@/lib/imageSources";
import { replaceImages } from "@/lib/ipc";
import type { ImageReplacement } from "@/lib/types/bindings/ImageReplacement";
import type { RenderItem } from "@/lib/types/bindings/RenderItem";
import type { SceneDto } from "@/lib/types/bindings/SceneDto";

function Original({ href }: { href: RenderItem["href"] }) {
  const asset = useImageAsset(href);
  return asset ? (
    <img className="size-12 object-contain" alt="" src={asset.data_url} />
  ) : (
    <span className="size-12 bg-muted" />
  );
}

type Props = {
  scene: SceneDto;
  items: RenderItem[];
  zoom: number;
  refresh: () => Promise<unknown>;
};

function BatchDialog({ scene, items, zoom, refresh, close }: Props & { close: () => void }) {
  const { t } = useTranslation();
  const [draft, setDraft] = useState(new Map<string, ImageReplacement>());
  const [reading, setReading] = useState<string>();
  const [saving, setSaving] = useState(false);
  const [failure, setFailure] = useState("");
  const [target] = useState<[string, string]>([scene.doc.id, scene.page.id]);
  const pick = async (item: RenderItem) => {
    const expected = assetIdOfHref(item.href);
    if (!expected || reading || saving) return;
    setFailure("");
    setReading(item.id);
    try {
      const file = await chooseImage();
      if (!file) return;
      const image = await readImagePick(file);
      const next = new Map(draft);
      next.set(item.id, { id: item.id, expected_asset: expected, ...image });
      if (!imageBatchFits(next.values())) {
        setFailure(t("image.batchLimit"));
        return;
      }
      setDraft(next);
    } catch (error) {
      setFailure(t(error instanceof ImageTooLargeError ? "image.tooLarge" : "image.loadFailed"));
    } finally {
      setReading(undefined);
    }
  };
  const apply = async () => {
    if (!draft.size || reading || saving) return;
    setSaving(true);
    try {
      await replaceImages({ zoom, target, changes: [...draft.values()] });
    } catch {
      setFailure(t("image.batchFailed"));
      setSaving(false);
      return;
    }
    close();
    await refresh();
  };
  return (
    <Modal
      title={t("image.batchTitle")}
      onClose={() => {
        if (!saving) close();
      }}
      className="h-dialog-h w-dialog-w max-h-full max-w-full"
    >
      <p className="px-5 py-3 text-xs text-muted-foreground">{t("image.batchHint")}</p>
      <ul className="mx-5 min-h-0 flex-1 divide-y overflow-y-auto rounded-md border">
        {items.map((item, index) => {
          const replacement = draft.get(item.id);
          return (
            <li key={item.id} className="flex items-center gap-3 p-3 text-xs">
              <span className="text-muted-foreground tabular-nums">
                #{item.shape_number ?? index + 1}
              </span>
              <Original href={item.href} />
              <ArrowRight aria-hidden size={15} className="text-muted-foreground" />
              {replacement && (
                <img className="size-12 object-contain" alt="" src={replacement.data_url} />
              )}
              <span className="min-w-0 flex-1 truncate" title={replacement?.name}>
                {reading === item.id ? t("image.reading") : replacement?.name}
              </span>
              <Button
                size="sm"
                variant="outline"
                disabled={!!reading || saving}
                onClick={() => void pick(item)}
              >
                {t("image.choose")}
              </Button>
              <Button
                size="icon"
                variant="ghost"
                aria-label={t("image.removeDraft")}
                title={t("image.removeDraft")}
                disabled={!replacement || !!reading || saving}
                onClick={() => {
                  const next = new Map(draft);
                  next.delete(item.id);
                  setDraft(next);
                  setFailure("");
                }}
              >
                <X size={16} />
              </Button>
            </li>
          );
        })}
      </ul>
      {failure && (
        <p className="px-5 pt-2 text-xs text-destructive" role="alert">
          {failure}
        </p>
      )}
      <footer className="flex justify-end gap-2 p-5">
        <Button variant="outline" disabled={saving} onClick={close}>
          {t("common.cancel")}
        </Button>
        <Button disabled={!draft.size || !!reading || saving} onClick={() => void apply()}>
          {t("image.batchConfirm", { n: draft.size })}
        </Button>
      </footer>
    </Modal>
  );
}

export function ImageBatch(props: Props) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  return (
    <>
      <div className="absolute inset-x-1 top-7 z-10 mx-auto w-fit max-w-full rounded-md border bg-background p-1">
        <Button size="sm" variant="ghost" onClick={() => setOpen(true)}>
          {t("image.batchTitle")}
        </Button>
      </div>
      {open && createPortal(<BatchDialog {...props} close={() => setOpen(false)} />, document.body)}
    </>
  );
}
