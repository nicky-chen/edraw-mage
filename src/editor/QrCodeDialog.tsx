import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import { Button } from "@/components/ui/button";
import { Modal } from "@/components/ui/Modal";
import { NumberField } from "@/components/ui/NumberField";
import documentColors from "@/lib/documentColors.json";
import type { QrCodeDto } from "@/lib/types/bindings/QrCodeDto";

/** 符号四周的静区（模块数）：扫码器要靠它认出符号，少了容易读不出。 */
const QUIET_ZONE = 4;
/** 默认显示边长（pt）与可选范围。 */
const DEFAULT_SIZE = 120;
const MIN_SIZE = 40;
const MAX_SIZE = 600;
/** 输入停下多久再调引擎（毫秒）：边打字边编码没有意义，也免得把旧结果画上去。 */
const DEBOUNCE_MS = 250;
/** 内容色：纯黑模块 + 纯白静区（扫码对比度最大）。这是符号内容，取自文档色板，不是界面配色。 */
const INK: string = documentColors.qrcode.ink;
const PAPER: string = documentColors.qrcode.paper;

export interface QrCodeDialogProps {
  /** 调引擎编码（`qrcode_encode`）；空文本与超长文本不调，直接在界面上拦下。 */
  encode: (text: string) => Promise<QrCodeDto>;
  /** 插入：把画好的 SVG（data URL）按给定边长（pt）放进页面。 */
  insert: (dataUrl: string, sidePt: number) => Promise<void>;
  onClose: () => void;
}

/** 文字的 UTF-8 字节数：与引擎的 Byte 模式容量同一口径。 */
function utf8Bytes(text: string): number {
  let bytes = 0;
  for (const char of text) {
    const code = char.codePointAt(0) ?? 0;
    bytes += code < 0x80 ? 1 : code < 0x800 ? 2 : code < 0x10000 ? 3 : 4;
  }
  return bytes;
}

/**
 * 模块矩阵 → SVG 文本：每模块一个 `<rect>`，四周留 4 模块静区。
 * 宽高按显示边长乘以 96 / 72 写成像素（引擎按 96 DPI 换算回页面单位，插出来的就是用户选的 pt）。
 */
function svgMarkup(code: QrCodeDto, sidePt: number): string {
  const total = code.size + QUIET_ZONE * 2;
  const sidePx = Math.round((sidePt * 96) / 72);
  let modules = "";
  for (let row = 0; row < code.size; row += 1) {
    for (let col = 0; col < code.size; col += 1) {
      if (!code.modules[row * code.size + col]) continue;
      modules += `<rect x="${col + QUIET_ZONE}" y="${row + QUIET_ZONE}" width="1" height="1"/>`;
    }
  }
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" width="${sidePx}" height="${sidePx}"` +
    ` viewBox="0 0 ${total} ${total}" shape-rendering="crispEdges">` +
    `<rect width="${total}" height="${total}" fill="${PAPER}"/>` +
    `<g fill="${INK}">${modules}</g></svg>`
  );
}

/** SVG 文本 → `image_insert` 认的 base64 data URL。 */
function svgDataUrl(svg: string): string {
  return `data:image/svg+xml;base64,${btoa(svg)}`;
}

/** 预览：与插进去的 SVG 同一份矩阵，只是画在对话框里（宽高由外层容器定）。 */
function QrPreview({ code, label }: { code: QrCodeDto; label: string }) {
  const total = code.size + QUIET_ZONE * 2;
  return (
    <svg
      role="img"
      aria-label={label}
      viewBox={`0 0 ${total} ${total}`}
      shapeRendering="crispEdges"
      className="h-full w-auto"
    >
      <rect width={total} height={total} fill={PAPER} />
      {code.modules.map((dark, index) =>
        dark ? (
          <rect
            key={index}
            x={(index % code.size) + QUIET_ZONE}
            y={Math.floor(index / code.size) + QUIET_ZONE}
            width={1}
            height={1}
            fill={INK}
          />
        ) : null,
      )}
    </svg>
  );
}

/**
 * 「插入二维码」对话框：输入文字，停一下就在本地画预览（编码在引擎里做），选显示尺寸后插入。
 * 引擎那边版本 / 纠错 / 容量都由编码器定；这里只管输入、防抖、预览与插入。
 * 文本为空或超过容量时不出预览、不能插入，原因写在同一行里。
 */
export function QrCodeDialog({ encode, insert, onClose }: QrCodeDialogProps) {
  const { t } = useTranslation();
  const [text, setText] = useState("");
  const [sidePt, setSidePt] = useState(DEFAULT_SIZE);
  /** 最近一次编码的结果；`encodedText` 是它对应的文字（文字改了、还没编完时不拿旧结果插入）。 */
  const [code, setCode] = useState<QrCodeDto | null>(null);
  const [encodedText, setEncodedText] = useState<string | null>(null);
  /** 编码失败的原因，连同它对应的文字（文字一改就不算数了）。 */
  const [encodeFailure, setEncodeFailure] = useState<{ text: string; message: string } | null>(
    null,
  );
  /** 插入失败的原因，同样只对当前文字有效。 */
  const [insertFailure, setInsertFailure] = useState<{ text: string; message: string } | null>(
    null,
  );
  const [inserting, setInserting] = useState(false);
  // 先发的请求后到时不能盖掉新结果：只认最后一次
  const request = useRef(0);

  const empty = text === "";
  // 超长在本地按 UTF-8 字节数拦下：不必等引擎往返，提示也走当前语言
  const tooLong = !empty && utf8Bytes(text) > 213;
  const encodeError = tooLong
    ? t("qrcode.tooLong", { max: 213 })
    : encodeFailure?.text === text
      ? encodeFailure.message
      : null;
  // 插入失败只提示、不放掉重试：改了尺寸再点一次还是走同一条路
  const error = encodeError ?? (insertFailure?.text === text ? insertFailure.message : null);
  // 预览与插入只认「这一份文字」编出来的结果
  const shown = !empty && !tooLong && encodedText === text ? code : null;

  useEffect(() => {
    if (empty || tooLong) return;
    request.current += 1;
    const seq = request.current;
    const timer = window.setTimeout(() => {
      encode(text)
        .then((next) => {
          if (seq !== request.current) return;
          setCode(next);
          setEncodedText(text);
          setEncodeFailure(null);
        })
        .catch((reason: unknown) => {
          if (seq !== request.current) return;
          setEncodeFailure({
            text,
            message: reason instanceof Error ? reason.message : String(reason),
          });
        });
    }, DEBOUNCE_MS);
    return () => window.clearTimeout(timer);
  }, [empty, encode, text, tooLong]);

  const ready = shown !== null && !encodeError && !inserting;

  const onInsert = () => {
    if (!ready || !shown) return;
    setInserting(true);
    setInsertFailure(null);
    insert(svgDataUrl(svgMarkup(shown, sidePt)), sidePt)
      .then(onClose)
      .catch((reason: unknown) => {
        setInsertFailure({
          text,
          message: reason instanceof Error ? reason.message : String(reason),
        });
        setInserting(false);
      });
  };

  const moduleSize = shown ? sidePt / (shown.size + QUIET_ZONE * 2) : 0;
  const version = shown ? (shown.size - 17) / 4 : 0;

  return (
    <Modal title={t("qrcode.title")} onClose={onClose} className="w-96">
      <div className="flex flex-col gap-3 p-4">
        <label className="flex flex-col gap-1 text-xs text-foreground">
          <span>{t("qrcode.text")}</span>
          <textarea
            value={text}
            autoFocus
            rows={4}
            placeholder={t("qrcode.placeholder")}
            aria-label={t("qrcode.text")}
            onChange={(event) => setText(event.target.value)}
            className="w-full resize-none rounded-md border border-border bg-background px-2 py-1.5 text-sm text-foreground outline-none placeholder:text-tertiary focus:border-primary"
          />
        </label>
        <div className="flex items-center justify-between gap-2">
          <NumberField
            label={t("qrcode.size")}
            value={sidePt}
            min={MIN_SIZE}
            max={MAX_SIZE}
            step={10}
            suffix="pt"
            onCommit={setSidePt}
          />
        </div>
        <div className="flex h-48 items-center justify-center rounded-md border border-border bg-background p-2">
          {shown ? (
            <QrPreview code={shown} label={t("qrcode.preview")} />
          ) : (
            <span className="text-xs text-tertiary">{t("qrcode.empty")}</span>
          )}
        </div>
        {shown ? (
          <p className="text-xs text-tertiary">
            {t("qrcode.stats", {
              modules: shown.size,
              version,
              moduleSize: moduleSize.toFixed(2),
            })}
          </p>
        ) : null}
        {error ? (
          <p role="alert" className="text-xs text-destructive">
            {error}
          </p>
        ) : null}
      </div>
      <div className="flex justify-end gap-2 border-t border-border p-3">
        <Button variant="outline" onClick={onClose}>
          {t("ribbon.dialog.cancel")}
        </Button>
        <Button disabled={!ready} onClick={onInsert}>
          {t("qrcode.insert")}
        </Button>
      </div>
    </Modal>
  );
}
