import { useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import { Modal } from "@/components/ui/Modal";
import { NumberField } from "@/components/ui/NumberField";
import documentColors from "@/lib/documentColors.json";
import { fileToDataUrl } from "@/lib/imageAssets";
import type { QrCodeDto } from "@/lib/types/bindings/QrCodeDto";
import type { QrCodeRequest } from "@/lib/types/bindings/QrCodeRequest";
import type { QrLevel } from "@/lib/types/bindings/QrLevel";
import { contactFields, qrContent, qrKinds, type QrKind } from "./qrContent";

import { qrMetadata, type QrPaint, type QrSpec } from "./qrSpec";

export interface QrCodeDialogProps {
  initial?: QrSpec;
  encode: (req: QrCodeRequest) => Promise<QrCodeDto>;
  insert: (dataUrl: string, sidePt: number) => Promise<void>;
  onClose: () => void;
}
const limits = { L: 2953, M: 2331, Q: 1663, H: 1273 };
const fieldClass =
  "min-w-0 w-full rounded-md border border-border bg-background px-2 py-1.5 text-sm outline-none focus:border-primary";
function qrImage(code: QrCodeDto, spec: QrSpec) {
  const { pixels, quiet, ink, paper, rotation, logo } = spec.paint;
  const total = code.size + quiet * 2;
  const center = total / 2;
  const logoWidth = code.size * 0.16;
  const pos = center - logoWidth / 2;
  // 一行连续的深色模块合成一条，缩小大版本的图像资源。
  const runs: string[] = [];
  for (let y = 0; y < code.size; y++) {
    let x = 0;
    while (x < code.size) {
      if (!code.modules[y * code.size + x]) {
        x++;
        continue;
      }
      const start = x++;
      while (x < code.size && code.modules[y * code.size + x]) x++;
      runs.push(`<rect x="${start + quiet}" y="${y + quiet}" width="${x - start}" height="1"/>`);
    }
  }
  const mark = logo
    ? `<rect x="${pos - 0.5}" y="${pos - 0.5}" width="${logoWidth + 1}" height="${logoWidth + 1}" fill="${paper}"/><image href="${logo}" x="${pos}" y="${pos}" width="${logoWidth}" height="${logoWidth}"/>`
    : "";
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${pixels}" height="${pixels}" viewBox="0 0 ${total} ${total}"><rect width="${total}" height="${total}" fill="${paper}"/><g transform="rotate(${rotation} ${center} ${center})"><g fill="${ink}" shape-rendering="crispEdges">${runs.join("")}</g>${mark}</g>${qrMetadata(spec)}</svg>`;
  return "data:image/svg+xml;base64," + btoa(svg);
}
function luminance(hex: string) {
  const linear = (i: number) => {
    const c = Number.parseInt(hex.slice(i, i + 2), 16) / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * linear(1) + 0.7152 * linear(3) + 0.0722 * linear(5);
}

export function QrCodeDialog({ initial, encode, insert, onClose }: QrCodeDialogProps) {
  const { t } = useTranslation();
  const label = (id: string) => t(`qrSettings.${id}`);
  const [kind, setKind] = useState<QrKind>(initial?.kind ?? "text");
  const [drafts, setDrafts] = useState<Partial<Record<QrKind, Record<string, string>>>>(
    initial ? { [initial.kind]: initial.fields } : {},
  );
  const fields = drafts[kind] ?? {};
  const set = (key: string, value: string) =>
    setDrafts((prev) => ({ ...prev, [kind]: { ...prev[kind], [key]: value } }));
  const [chosen, setChosen] = useState<QrLevel>(initial?.chosen ?? "M");
  const [paint, setPaint] = useState<QrPaint>(
    initial?.paint ?? {
      pixels: 160,
      quiet: 4,
      ink: documentColors.qrcode.ink,
      paper: documentColors.qrcode.paper,
      rotation: 0,
      logo: "",
    },
  );
  const patch = (values: Partial<QrPaint>) => setPaint((prev) => ({ ...prev, ...values }));
  const { pixels, quiet, ink, paper, rotation, logo } = paint;
  const level = logo ? "H" : chosen;
  const sidePt = pixels * 0.75;
  const file = useRef<HTMLInputElement>(null);
  const [loading, setLoading] = useState(false);
  const [badLogo, setBadLogo] = useState(false);
  const readLogo = async (f: File) => {
    setLoading(true);
    setBadLogo(false);
    try {
      if (f.size > 2 * 1024 * 1024 || !["image/png", "image/jpeg"].includes(f.type))
        throw new Error();
      const data = await fileToDataUrl(f);
      if (!/^data:image\/(png|jpeg);base64,[\w+/]+=*$/.test(data)) throw new Error();
      const img = new Image();
      img.src = data;
      await img.decode();
      patch({ logo: data });
    } catch {
      setBadLogo(true);
    } finally {
      setLoading(false);
    }
  };
  const { text, error: validation } = qrContent(kind, fields);
  const tooLong = new TextEncoder().encode(text).length > limits[level];
  const [result, setResult] = useState<{
    text: string;
    level: QrLevel;
    code?: QrCodeDto;
    error?: string;
  }>();
  const current = result?.text === text && result.level === level ? result : undefined;
  const code = current?.code;
  const [inserting, setInserting] = useState(false);
  const [failure, setFailure] = useState("");
  const src = useMemo(
    () => (code ? qrImage(code, { kind, fields: drafts[kind] ?? {}, chosen, paint }) : ""),
    [code, kind, drafts, chosen, paint],
  );
  useEffect(() => {
    if (!text || tooLong) return;
    let active = true;
    const id = window.setTimeout(() => {
      encode({ text, level })
        .then((next) => {
          if (active) setResult({ text, level, code: next });
        })
        .catch((reason: unknown) => {
          if (active)
            setResult({
              text,
              level,
              error: reason instanceof Error ? reason.message : String(reason),
            });
        });
    }, 250);
    return () => {
      active = false;
      window.clearTimeout(id);
    };
  }, [encode, text, level, tooLong]);
  const error = validation
    ? label(validation)
    : tooLong
      ? t("qrcode.tooLong", { max: limits[level] })
      : current?.error || failure;
  const commit = async () => {
    if (!src || inserting || loading) return;
    setInserting(true);
    try {
      await insert(src, sidePt);
      onClose();
    } catch (reason) {
      setFailure(reason instanceof Error ? reason.message : String(reason));
      setInserting(false);
    }
  };
  const field = (key: string, required = false) => (
    <label className="flex min-w-0 flex-col gap-1" key={key}>
      <span>
        {label(key)}
        {required ? " *" : ""}
      </span>
      <input
        className={fieldClass}
        aria-label={label(key)}
        autoComplete="off"
        type={key === "password" ? "password" : "text"}
        value={fields[key] ?? ""}
        onChange={(e) => set(key, e.target.value)}
      />
    </label>
  );
  const auth = fields.auth ?? "WPA";
  const warning =
    code &&
    ((luminance(paper) + 0.05) / (luminance(ink) + 0.05) < 4.5 ||
      quiet < 4 ||
      pixels < 2 * (code.size + 2 * quiet));
  return (
    <Modal
      title={t(initial ? "qrcode.edit" : "qrcode.title")}
      onClose={onClose}
      className="max-h-full w-dialog-w max-w-full"
    >
      <div
        className="grid min-h-0 grid-cols-1 gap-5 overflow-auto p-5 text-xs text-foreground sm:grid-cols-2"
        onChange={() => setFailure("")}
      >
        <div className="flex flex-col gap-3">
          <label className="flex items-center gap-3 whitespace-nowrap">
            {label("kind")}
            <select
              className={fieldClass}
              value={kind}
              onChange={(e) => setKind(e.target.value as QrKind)}
            >
              {qrKinds.map((k) => (
                <option key={k} value={k}>
                  {label(k)}
                </option>
              ))}
            </select>
          </label>
          {kind === "text" ? (
            <label className="flex flex-col gap-1">
              <span className="flex justify-between">
                {t("qrcode.text")}
                <span className="text-tertiary">{Array.from(fields.text ?? "").length}/300</span>
              </span>
              <textarea
                autoFocus
                aria-label={t("qrcode.text")}
                value={fields.text ?? ""}
                rows={4}
                placeholder={t("qrcode.placeholder")}
                className={fieldClass + " resize-none"}
                onChange={(e) => set("text", e.target.value)}
              />
            </label>
          ) : kind === "contact" ? (
            <div className="grid grid-cols-2 gap-2">{contactFields.map((k) => field(k))}</div>
          ) : kind === "wifi" ? (
            <>
              {field("ssid", true)}
              <label className="flex flex-col gap-1">
                {label("auth")}
                <select
                  className={fieldClass}
                  value={auth}
                  onChange={(e) => set("auth", e.target.value)}
                >
                  <option>WPA</option>
                  <option>WEP</option>
                  <option value="nopass">{label("open")}</option>
                </select>
              </label>
              {auth !== "nopass" && (
                <>
                  {field("password", true)}
                  <span className="text-muted-foreground">
                    {initial ? t("qrcode.reenter") : label("sensitive")}
                  </span>
                </>
              )}
            </>
          ) : (
            field(kind, true)
          )}
          <h3 className="border-t border-border pt-3 font-medium">{label("basic")}</h3>
          <div className="grid grid-cols-2 gap-3">
            <label className="flex items-center gap-2 whitespace-nowrap">
              {label("level")}
              <select
                className={fieldClass}
                value={level}
                disabled={!!logo}
                onChange={(e) => setChosen(e.target.value as QrLevel)}
              >
                {(["L", "M", "Q", "H"] as const).map((l, i) => (
                  <option key={l} value={l}>
                    {l} · {[7, 15, 25, 30][i]}%
                  </option>
                ))}
              </select>
            </label>
            <label className="flex items-center gap-2 whitespace-nowrap">
              {label("rotate")}
              <select
                className={fieldClass}
                value={rotation}
                onChange={(e) => patch({ rotation: Number(e.target.value) })}
              >
                {[0, 90, 180, 270].map((r) => (
                  <option key={r} value={r}>
                    {r}°
                  </option>
                ))}
              </select>
            </label>
            <NumberField
              label={label("quiet")}
              min={0}
              max={32}
              precision={0}
              value={quiet}
              onCommit={(n) => patch({ quiet: n })}
            />
            <NumberField
              label={label("pixels")}
              min={54}
              max={800}
              precision={0}
              value={pixels}
              onCommit={(n) => patch({ pixels: n })}
              suffix="px"
            />
          </div>
          <h3 className="border-t border-border pt-3 font-medium">{label("colors")}</h3>
          <div className="flex flex-wrap gap-4">
            {(["ink", "paper"] as const).map((k) => (
              <label key={k} className="flex items-center gap-2">
                {label(k === "ink" ? "foreground" : "background")}
                <input
                  type="color"
                  className="w-9 cursor-pointer bg-transparent"
                  value={paint[k]}
                  onChange={(e) => patch({ [k]: e.target.value })}
                />
                <span className="text-tertiary">{paint[k]}</span>
              </label>
            ))}
          </div>
        </div>
        <div className="flex flex-col items-center gap-3">
          <div className="flex aspect-square w-full max-w-xs items-center justify-center rounded-md border border-border bg-muted p-3">
            {src ? (
              <img className="w-full" src={src} alt={t("qrcode.preview")} />
            ) : (
              <span className="text-tertiary">{t("qrcode.empty")}</span>
            )}
          </div>
          {code && (
            <p className="text-tertiary">
              {t("qrcode.stats", {
                modules: code.size,
                version: (code.size - 17) / 4,
                moduleSize: (sidePt / (code.size + 2 * quiet)).toFixed(2),
              })}
            </p>
          )}
          <div className="flex flex-wrap justify-center gap-2">
            <input
              ref={file}
              hidden
              type="file"
              accept="image/png,image/jpeg"
              onChange={(e) => {
                const f = e.target.files?.[0];
                e.target.value = "";
                if (f) void readLogo(f);
              }}
            />
            <Button
              size="sm"
              variant="outline"
              disabled={loading}
              onClick={() => file.current?.click()}
            >
              {label("logo")}
            </Button>
            {logo && (
              <Button
                size="sm"
                variant="ghost"
                disabled={loading}
                onClick={() => {
                  patch({ logo: "" });
                  setBadLogo(false);
                }}
              >
                {label("remove")}
              </Button>
            )}
          </div>
          {initial ? (
            <p className="text-muted-foreground">{t("qrcode.keepSize")}</p>
          ) : (
            <NumberField
              label={t("qrcode.size")}
              value={sidePt}
              min={40}
              max={600}
              step={10}
              suffix="pt"
              onCommit={(n) => patch({ pixels: Math.round((n * 4) / 3) })}
            />
          )}
          {warning && (
            <p role="status" className="text-muted-foreground">
              {label("warning")}
            </p>
          )}
          {badLogo && (
            <p role="alert" className="text-destructive">
              {label("invalidLogo")}
            </p>
          )}
          {error && (
            <p role="alert" className="text-destructive">
              {error}
            </p>
          )}
        </div>
      </div>
      <div className="flex justify-end gap-2 border-t border-border p-3">
        <Button variant="outline" onClick={onClose}>
          {t("ribbon.dialog.cancel")}
        </Button>
        <Button disabled={!src || loading || inserting} onClick={() => void commit()}>
          {t(initial ? "common.apply" : "qrcode.insert")}
        </Button>
      </div>
    </Modal>
  );
}
