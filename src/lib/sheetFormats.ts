import type { TFunction } from "i18next";
import { UNIT_PT } from "./rulerUnits";
import type { LineJumpStyle } from "./types/bindings/LineJumpStyle";

export const JUMP_STYLES: readonly LineJumpStyle[] = [
  "arc",
  "gap",
  "square",
  "two_side",
  "three_side",
  "dot",
];
export const SHEET_SCALES = [1, 2, 5, 10, 20, 40, 50, 60, 80, 100, 200];

type FormatUnit = "in" | "mm" | "px";
function format(id: string, unit: FormatUnit, x: number, y: number, name = id) {
  const factor = unit === "px" ? 72 / 96 : UNIT_PT[unit];
  return { id, unit, x, y, name, width: Math.min(x, y) * factor, height: Math.max(x, y) * factor };
}
const inch = (id: string, x: number, y: number, name?: string) => format(id, "in", x, y, name);
const mm = (id: string, x: number, y: number, name?: string) => format(id, "mm", x, y, name);
const px = (id: string, x: number, y: number) => format(id, "px", x, y);
const roll = (width: number, ...lengths: number[]) =>
  lengths.map((length) => inch(width + "x" + length, width, length, ""));

// 同尺寸的预设仍保留各自标识，显示值使用原始单位，不从整数 pt 反推。
export const SHEET_FORMATS = [
  inch("Letter", 8.5, 11),
  inch("Folio", 8.5, 13),
  inch("Legal", 8.5, 14),
  inch("Executive", 7.25, 10.5),
  inch("Statement", 5.5, 8.5),
  inch("#10 Envelope", 4.125, 9.5),
  inch("Monarch Envelope", 3.875, 7.5),
  inch("Tabloid", 11, 17),
  inch("Letter Small", 8.5, 11),
  inch("C Sheet", 17, 22),
  inch("D Sheet", 22, 34),
  inch("E Sheet", 34, 44),
  mm("A3", 297, 420, "A3 sheet"),
  mm("A4", 210, 297, "A4 sheet"),
  mm("A5", 148, 210, "A5 sheet"),
  mm("B4 sheet", 250, 354),
  mm("B5 sheet", 182, 257),
  mm("DL Envelope", 110, 220),
  mm("C5 Envelope", 162, 229),
  mm("Quarto", 215, 275),
  mm("C6 Envelope", 114, 162),
  mm("B5 Envelope", 176, 250),
  mm("Italy Envelope", 110, 230),
  mm("A4 small sheet", 210, 297),
  inch("German Std Fanfold", 8.5, 12),
  inch("German Legal Fanfold", 8, 13),
  mm("PRC 16K", 146, 215),
  mm("PRC 32K", 97, 151),
  mm("Japanese Postcard", 100, 148),
  mm("Double Japanese Postcard", 148, 200),
  ...roll(22, 36),
  ...roll(24, 48, 60, 72, 84, 96, 108),
  ...roll(36, 42, 60, 72, 84, 96, 108),
  ...roll(8.5, 10),
  inch("ARCH A", 9, 12),
  inch("ARCH B", 12, 18),
  inch("ARCH C", 18, 24),
  inch("ARCH D", 24, 36),
  inch("ARCH E", 36, 48),
  inch("ARCH E1", 30, 42),
  mm("ISO A0", 841, 1189),
  mm("ISO A1", 594, 841),
  mm("ISO A2", 420, 594),
  mm("ISO B1", 707, 1000),
  mm("B0 (JIS)", 1030, 1456),
  mm("B1 (JIS)", 728, 1030),
  mm("B2 (JIS)", 515, 728),
  mm("B3 (JIS)", 364, 515),
  mm("B4 (JIS)", 257, 364),
  mm("B5 (JIS)", 182, 257),
  mm("2A", 1189, 1682),
  mm("4A", 1682, 2378),
  px("wide", 1280, 720),
  px("standard", 960, 720),
  px("mobile", 1242, 2208),
  px("poster", 900, 500),
  px("social", 1242, 1656),
  px("header", 900, 383),
  px("squareImage", 500, 500),
  px("live", 1242, 2690),
  px("video", 1242, 2208),
  mm("A6", 105, 148),
  mm("B6 (JIS)", 128, 182),
];
type Sheet = (typeof SHEET_FORMATS)[number];

export function formatLabel(t: TFunction, sheet: Sheet) {
  const { unit, name, x, y } = sheet;
  if (name === "wide" || name === "standard") return t(`sheet.${name}`);
  const suffix = unit === "px" ? t("sheet.px") : t(`ruler.unit.${unit}`);
  if (name.startsWith("ARCH ") || name.endsWith("Postcard")) return name;
  if (name.startsWith("ISO ") || name.endsWith("(JIS)") || name === "2A" || name === "4A")
    return name + " [" + x + " x " + y + " " + suffix + "]";
  const label = unit === "px" ? t(`sheet.${name}`) : name;
  return (
    (label ? label + (name === "Italy Envelope" ? " " : ", ") : "") +
    (name === "Letter Small" ? "8 1/2" : x) +
    " " +
    suffix +
    " x " +
    y +
    " " +
    suffix
  );
}

export function sheetFor(width: number, height: number, id?: string | null) {
  if (id === null) return undefined;
  const fits = (sheet: Sheet) =>
    Math.abs(sheet.width - Math.min(width, height)) <= 2 &&
    Math.abs(sheet.height - Math.max(width, height)) <= 2;
  return SHEET_FORMATS.find((sheet) => sheet.id === id && fits(sheet)) ?? SHEET_FORMATS.find(fits);
}

/** 选项里的短代号沿用旧名称，实际纸型由同一份预设目录提供。 */
export function sheetCode(id: string) {
  return id.replace(/^ISO (A[012])$/, "$1").replace(/^(B[0-6]) \(JIS\)$/, "$1");
}
