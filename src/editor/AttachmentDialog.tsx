import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { CirclePlus, FolderOpen, Trash2 } from "lucide-react";
import { isTauri } from "@tauri-apps/api/core";
import { Modal } from "@/components/ui/Modal";
import { Button } from "@/components/ui/button";
import { assetGet, fileSave } from "@/lib/ipc";
import { fileToDataUrl } from "@/lib/imageAssets";
import type { Attachment } from "@/lib/types/bindings/Attachment";
import type { AttachmentInput } from "@/lib/types/bindings/AttachmentInput";

type Draft = { name: string; existing?: Attachment; file?: File };
const filename = (row?: Draft) => row?.file?.name ?? row?.existing?.file_name ?? "";
const bytes = (row: Draft) => row.file?.size ?? row.existing?.size ?? 0;
const limit = 20 * 1024 * 1024;
async function read(row: Draft) {
  if (row.file) return row.file;
  if (!row.existing) throw new Error();
  const asset = await assetGet({ id: row.existing.asset_id });
  const raw = atob(asset.data_url.split(",")[1]);
  return new Blob([Uint8Array.from(raw, (c) => c.charCodeAt(0))], {
    type: "application/octet-stream",
  });
}
async function copy(row: Draft) {
  const file = await read(row);
  const name = filename(row);
  if (isTauri()) {
    await fileSave({
      file_name: name,
      extension: name.match(/\.([a-z0-9]{1,16})$/i)?.[1] ?? "",
      filter_name: name,
      data: Array.from(new Uint8Array(await file.arrayBuffer())),
      path: null,
    });
  } else {
    const link = document.createElement("a");
    link.download = name;
    link.href = URL.createObjectURL(file);
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 60000);
  }
}

export function AttachmentDialog({
  initial,
  onApply,
  onClose,
}: {
  initial?: Attachment[];
  onApply: (files: AttachmentInput[]) => Promise<void>;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const label = (key: string) => t(`attachments.${key}`);
  const empty = () => ({ name: label("untitled") });
  const [rows, setRows] = useState<Draft[]>(() =>
    initial?.length ? initial.map((existing) => ({ existing, name: existing.name })) : [empty()],
  );
  const [index, select] = useState(0);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [preview, setPreview] = useState<{ text?: string; image?: string }>();
  const field = useRef<HTMLInputElement>(null);
  const picker = useRef<HTMLInputElement>(null);
  const current = useRef<HTMLButtonElement>(null);
  const row = rows[index];
  const size = rows.reduce((n, r) => n + bytes(r), 0);
  const patch = (changes: Partial<Draft>) => {
    setError("");
    setRows(rows.map((r, i) => (i === index ? { ...r, ...changes } : r)));
  };
  useEffect(() => {
    if (index < rows.length) field.current?.select();
    current.current?.scrollIntoView?.({ block: "nearest" });
  }, [index, rows.length]);
  async function run(action: () => Promise<void>) {
    setBusy(true);
    setError("");
    try {
      await action();
    } catch {
      setError(label("error"));
    } finally {
      setBusy(false);
    }
  }
  async function open() {
    const blob = await read(row);
    const ext = filename(row).split(".").pop()?.toLowerCase() ?? "";
    if (["png", "jpg", "jpeg", "gif", "webp", "bmp"].includes(ext)) {
      setPreview({
        image: await fileToDataUrl(
          new File([blob], "preview", { type: "image/" + (ext === "jpg" ? "jpeg" : ext) }),
        ),
      });
    } else if (["txt", "csv", "md", "json", "log", "xml", "yaml", "yml", "tsv"].includes(ext)) {
      setPreview({ text: await blob.text() });
    } else setError(label("unsupported"));
  }
  async function save() {
    const files: AttachmentInput[] = [];
    for (const r of rows) {
      if (r.file)
        files.push({
          name: r.name,
          file_name: r.file.name,
          data: (await fileToDataUrl(r.file)).split(",")[1],
        });
      else if (r.existing)
        files.push({
          name: r.name,
          file_name: r.existing.file_name,
          asset_id: r.existing.asset_id,
        });
    }
    await onApply(files);
    onClose();
  }
  const close = () => {
    if (!busy) {
      if (preview) setPreview(undefined);
      else onClose();
    }
  };
  const columns = "grid grid-cols-[minmax(56px,1fr)_minmax(0,250px)_90px] items-center gap-4";
  return (
    <Modal
      title={preview ? filename(row) : label("title")}
      centeredTitle
      onClose={close}
      className="w-attachment-width max-w-full max-h-full text-sm"
    >
      {preview ? (
        <div className="overflow-auto px-6 pb-5">
          {preview.image ? (
            <img
              src={preview.image}
              alt={filename(row)}
              onError={() => {
                setPreview(undefined);
                setError(label("unsupported"));
              }}
            />
          ) : (
            <pre className="select-text whitespace-pre-wrap break-words">{preview.text}</pre>
          )}
        </div>
      ) : (
        <fieldset disabled={busy} className="overflow-auto px-6 pt-2 pb-6 min-w-0">
          <div className={columns}>
            <label htmlFor="attachment-name">{label("name")}</label>
            <input
              id="attachment-name"
              ref={field}
              disabled={!row}
              value={row?.name ?? ""}
              maxLength={255}
              className="min-w-0 h-8 rounded-md border border-border bg-background px-2 focus:border-primary outline-none"
              onChange={(e) => patch({ name: e.target.value })}
            />
            <Button
              variant="outline"
              className="px-1"
              disabled={!filename(row)}
              onClick={() => void run(open)}
            >
              {label("open")}
            </Button>
          </div>
          <div className={columns + " mt-4"}>
            <label htmlFor="attachment-path">{label("path")}</label>
            <div className="flex min-w-0 rounded-md border border-border h-8 items-center">
              <input
                id="attachment-path"
                readOnly
                className="flex-1 min-w-0 bg-transparent px-2 outline-none"
                value={filename(row)}
              />
              <input
                ref={picker}
                type="file"
                hidden
                onChange={(e) => {
                  const file = e.target.files?.[0];
                  e.target.value = "";
                  if (!file || !row) return;
                  if (size - bytes(row) + file.size > limit) {
                    setError(label("limit"));
                    return;
                  }
                  patch({
                    file,
                    name:
                      row.name === label("untitled") ||
                      row.name === filename(row) ||
                      !row.name.trim()
                        ? file.name
                        : row.name,
                  });
                }}
              />
              <button
                type="button"
                className="px-2 hover:text-primary"
                title={label("choose")}
                aria-label={label("choose")}
                disabled={!row}
                onClick={() => picker.current?.click()}
              >
                <FolderOpen size={16} />
              </button>
            </div>
            <Button
              variant="outline"
              className="px-1"
              disabled={!filename(row)}
              onClick={() => void run(() => copy(row))}
            >
              {label("copy")}
            </Button>
          </div>
          <div className="mt-4 h-attachment-list overflow-auto rounded-md border border-border">
            <div className="sticky top-0 grid grid-cols-[124px_1fr] items-center h-attachment-heading px-3 bg-muted">
              <span>{label("nameColumn")}</span>
              <span>{label("pathColumn")}</span>
            </div>
            <div className="px-1.5">
              {rows.map((r, i) => (
                <button
                  type="button"
                  ref={i === index ? current : undefined}
                  key={i}
                  aria-pressed={i === index}
                  onClick={() => {
                    select(i);
                    setError("");
                  }}
                  className="grid grid-cols-[124px_minmax(0,1fr)] w-full items-center text-left px-1.5 h-7 hover:bg-menu-hover aria-pressed:bg-menu-hover rounded-sm"
                >
                  <span className="truncate">{r.name}</span>
                  <span className="truncate">{filename(r)}</span>
                </button>
              ))}
            </div>
          </div>
          <div className="mt-3 flex h-5 items-center gap-3">
            <button
              type="button"
              disabled={rows.length >= 32}
              className="hover:text-primary disabled:text-disabled"
              aria-label={label("add")}
              onClick={() => {
                setRows([...rows, empty()]);
                select(rows.length);
                setError("");
                field.current?.focus();
              }}
            >
              <CirclePlus size={16} />
            </button>
            <button
              type="button"
              disabled={!row}
              aria-label={label("remove")}
              className="hover:text-primary disabled:text-disabled"
              onClick={() => {
                setRows(rows.filter((_, i) => i !== index));
                select(Math.max(0, Math.min(rows.length - 2, index)));
                setError("");
              }}
            >
              <Trash2 size={16} />
            </button>
            {error && (
              <span role="alert" className="text-xs text-destructive">
                {error}
              </span>
            )}
          </div>
          <div className="mt-4 flex justify-end gap-4">
            <Button variant="secondary" size="sm" className="w-attachment-action" onClick={close}>
              {t("common.cancel")}
            </Button>
            <Button
              size="sm"
              className="w-attachment-action"
              disabled={rows.some((r) => !filename(r) || !r.name.trim())}
              onClick={() => void run(save)}
            >
              {t("common.confirm")}
            </Button>
          </div>
        </fieldset>
      )}
    </Modal>
  );
}
