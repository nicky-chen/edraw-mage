import type { QrLevel } from "@/lib/types/bindings/QrLevel";
import { contactFields, qrKinds, type QrKind } from "./qrContent";

export type QrPaint = {
  pixels: number;
  quiet: number;
  ink: string;
  paper: string;
  rotation: number;
  logo: string;
};
export type QrSpec = {
  kind: QrKind;
  fields: Record<string, string>;
  chosen: QrLevel;
  paint: QrPaint;
};

// 只保存当前类型的输入，Wi-Fi 密码不在可编辑字段中另存一份。
function activeFields(kind: QrKind, fields: Record<string, string>) {
  const keys = kind === "contact" ? contactFields : kind === "wifi" ? ["ssid", "auth"] : [kind];
  return Object.fromEntries(
    keys.filter((k) => typeof fields[k] === "string").map((k) => [k, fields[k]]),
  );
}

export function qrMetadata({ kind, fields, chosen, paint }: QrSpec): string {
  const { pixels, quiet, ink, paper, rotation, logo } = paint;
  const json = JSON.stringify({
    kind,
    chosen,
    fields: activeFields(kind, fields),
    pixels,
    quiet,
    ink,
    paper,
    rotation,
    hasLogo: !!logo,
  });
  const bytes = new TextEncoder().encode(json);
  if (bytes.length > 32768) return "";
  return '<metadata id="local-qr-v1">' + btoa(String.fromCharCode(...bytes)) + "</metadata>";
}

const prefix = "data:image/svg+xml;base64,";
export function readQrSpec(url: string): QrSpec | undefined {
  if (!url.startsWith(prefix) || url.length > 8_000_000) return;
  try {
    const svg = atob(url.slice(prefix.length));
    const match = /<metadata id="local-qr-v1">([A-Za-z0-9+/=]+)<\/metadata>/.exec(svg);
    if (!match || match[1].length > 45000) return;
    const json = new TextDecoder("utf-8", { fatal: true }).decode(
      Uint8Array.from(atob(match[1]), (c) => c.charCodeAt(0)),
    );
    const { kind, fields, chosen, pixels, quiet, ink, paper, rotation, hasLogo } = JSON.parse(json);
    if (
      !qrKinds.includes(kind) ||
      !fields ||
      typeof fields !== "object" ||
      Array.isArray(fields) ||
      !["L", "M", "Q", "H"].includes(chosen) ||
      !Number.isInteger(pixels) ||
      pixels < 53 ||
      pixels > 800 ||
      !Number.isInteger(quiet) ||
      quiet < 0 ||
      quiet > 32 ||
      ![0, 90, 180, 270].includes(rotation) ||
      typeof hasLogo !== "boolean" ||
      ![ink, paper].every((c) => typeof c === "string" && /^#[a-f0-9]{6}$/i.test(c))
    )
      return;
    const values = activeFields(kind, fields);
    if (values.auth && !["WPA", "WEP", "nopass"].includes(values.auth)) return;
    // Logo 复用图像内的实际数据，只接受与上传控件相同的内嵌位图。
    const logo = hasLogo
      ? /<image href="(data:image\/(?:png|jpeg);base64,[\w+/]+=*)"/.exec(svg)?.[1]
      : "";
    if (logo === undefined || logo.length > 2_800_000) return;
    return { kind, fields: values, chosen, paint: { pixels, quiet, ink, paper, rotation, logo } };
  } catch {
    return;
  }
}
