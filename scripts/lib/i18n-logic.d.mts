/**
 * scripts/lib/i18n-logic.mjs 的类型声明（tsc moduleResolution: bundler 下
 * 与 .mjs 文件自动配对；vitest 门禁测试从这里获得类型）。
 * 实现即真源，本文件只描述导出形状。
 */

export const BASE_LOCALE: string;
export const TARGET_LOCALES: string[];
export const PLACEHOLDER_PREFIX: string;
export const CJK_RE: RegExp;

export function parseLocaleJson(raw: string): Record<string, unknown>;
export function readLocaleFile(path: string): Record<string, unknown>;
export function serializeLocaleJson(obj: Record<string, unknown>): string;
export function writeLocaleFile(path: string, obj: Record<string, unknown>): void;
export function flattenLocale(
  obj: Record<string, unknown>,
  prefix?: string,
  out?: Map<string, string>,
): Map<string, string>;
export function interpolationVars(text: string): Set<string>;

export interface DeepSyncReport {
  added: string[];
  removed: string[];
}
export function deepSync<T extends object>(
  base: Record<string, unknown>,
  target: T,
): { tree: T; report: DeepSyncReport };

export function listSourceFiles(
  rootDir: string,
  options?: {
    ext?: RegExp;
    skip?: string[];
    cwd?: string;
  },
): string[];

export function stripComments(source: string): string;

export function collectUsedKeys(
  files: string[],
  allKeys: Set<string>,
  read?: (rel: string) => string,
): Set<string>;

export interface HardcodedCjkEntry {
  file: string;
  text: string;
}
export function scanHardcodedCjk(
  files: string[],
  read?: (rel: string) => string,
): HardcodedCjkEntry[];
export function hardcodedCjkKey(entry: HardcodedCjkEntry): string;
