/**
 * i18n 校验共享逻辑 — 供 node 脚本（scripts/i18n-*.mjs）与 vitest 门禁
 * （src/i18n/*.test.ts）共用，保证脚本与测试的判定规则永远同源。
 *
 * 契约：
 *   - locale 为嵌套 JSON，key 以点分路径展开（i18next keySeparator "."）；
 *   - 基准语言 zh；占位符格式 `[待翻译]:<zh 原文>`（sync 写入，integrity 拦截）；
 *   - 读写容错 BOM（历史文件曾带，读剥离、写不带）。
 */
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";

export const BASE_LOCALE = "zh";
export const TARGET_LOCALES = ["en", "zh-TW"];
export const PLACEHOLDER_PREFIX = "[待翻译]";

/** CJK 字符类（基本区 + 扩展 A + 兼容区），与检测规则共用 */
export const CJK_RE = /[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff]/;

// ---------------------------------------------------------------------------
// locale 文件读写与展平
// ---------------------------------------------------------------------------

/** 读 locale JSON（容错 BOM 与 utf-8-sig 写入的历史文件） */
export function parseLocaleJson(raw) {
  return JSON.parse(raw.replace(/^\uFEFF/, ""));
}

export function readLocaleFile(path) {
  return parseLocaleJson(readFileSync(path, "utf8"));
}

/** 以 2 空格缩进 + 末尾换行写回（与仓库 locale 文件现状对齐） */
export function serializeLocaleJson(obj) {
  return `${JSON.stringify(obj, null, 2)}\n`;
}

export function writeLocaleFile(path, obj) {
  writeFileSync(path, serializeLocaleJson(obj), "utf8");
}

/** 嵌套 locale → Map<点分路径, string 叶子值> */
export function flattenLocale(obj, prefix = "", out = new Map()) {
  for (const [k, v] of Object.entries(obj)) {
    const path = prefix ? `${prefix}.${k}` : k;
    if (typeof v === "string") {
      out.set(path, v);
    } else if (v !== null && typeof v === "object") {
      flattenLocale(v, path, out);
    }
    // 其他类型（number/boolean/null）不合法，由 integrity 测试报告
  }
  return out;
}

/** {{name}} 插值变量集合（顺序无关） */
export function interpolationVars(text) {
  return new Set([...text.matchAll(/\{\{([^}]+)\}\}/g)].map((m) => m[1].trim()));
}

// ---------------------------------------------------------------------------
// deepSync：以基准 locale 为模板同步目标 locale 的 key 结构
// ---------------------------------------------------------------------------

function walkLeaves(val, prefix, fn) {
  if (typeof val === "string") {
    fn(prefix, val); // 调用方可能传字符串（多余 key 的值），整体记一条
    return;
  }
  if (Array.isArray(val)) {
    // 字符串数组逐元素记录；结构化数组整体记一条
    if (val.every((x) => typeof x === "string")) {
      val.forEach((x, i) => fn(`${prefix}.${i}`, x));
    } else {
      fn(prefix, JSON.stringify(val));
    }
    return;
  }
  for (const [k, v] of Object.entries(val)) {
    const path = prefix ? `${prefix}.${k}` : k;
    walkLeaves(v, path, fn);
  }
}

/** 把被替换/删除的旧值记入 report.removed（区分叶子与子树） */
function reportRemoved(oldVal, path, report) {
  if (oldVal === undefined) return;
  walkLeaves(oldVal, path, (p) => report.removed.push(p));
}

/**
 * 原地同步：target 缺的 key 补占位符；多的 key 删除；已有译文不动。
 * 返回 { tree, report }：tree 即原 target 对象（原地修改）——保留目标文件
 * 自身的 key 顺序，新增 key 追加到所在段落末尾，未涉及的段落零改动，
 * 避免无关全文件重排污染 diff。
 * 数组（如 thinking 短语数组）按元素对齐：已有译文元素保留、缺的补占位、
 * 多余截断，始终保持数组形态（不会被转成 {"0":...} 对象）。
 * base 与 target 在同一路径上「叶子 vs 容器」形态冲突时以 base 为准重置。
 */
export function deepSync(base, target) {
  const report = { added: [], removed: [] };
  syncContainer(base, target, "", report);
  return { tree: target, report };
}

function syncContainer(base, target, prefix, report) {
  for (const [k, bv] of Object.entries(base)) {
    const path = prefix ? `${prefix}.${k}` : k;
    const tv = target[k];
    if (typeof bv === "string") {
      if (typeof tv !== "string") {
        reportRemoved(tv, path, report); // tv undefined 时 no-op；字符串记一条；容器记全部叶子
        report.added.push(path);
        target[k] = `${PLACEHOLDER_PREFIX}:${bv}`;
      }
    } else if (Array.isArray(bv)) {
      syncArray(bv, tv, target, k, path, report);
    } else if (bv !== null && typeof bv === "object") {
      if (tv === null || typeof tv !== "object" || Array.isArray(tv)) {
        reportRemoved(tv, path, report);
        walkLeaves(bv, path, (p) => report.added.push(p));
        target[k] = placeholderTree(bv);
      } else {
        syncContainer(bv, tv, path, report);
      }
    }
    // base 里的 number/boolean/null：locale 不应有（integrity 测试会拦），跳过
  }
  for (const k of Object.keys(target)) {
    if (!(k in base)) {
      reportRemoved(target[k], prefix ? `${prefix}.${k}` : k, report);
      delete target[k];
    }
  }
}

/** 数组对齐：按索引递归（字符串元素判译文、对象元素原地同步、形态冲突占位重置） */
function syncArray(bv, tv, targetObj, key, path, report) {
  if (!Array.isArray(tv)) {
    // 缺失或形态不符 → 整体占位（保持数组形态）
    reportRemoved(tv, path, report);
    walkLeaves(bv, path, (p) => report.added.push(p));
    targetObj[key] = placeholderTree(bv);
    return;
  }
  const out = bv.map((item, i) => {
    const ipath = `${path}.${i}`;
    const ev = tv[i];
    if (typeof item === "string") {
      if (typeof ev === "string") return ev; // 同位已有译文
      reportRemoved(ev, ipath, report);
      report.added.push(ipath);
      return `${PLACEHOLDER_PREFIX}:${item}`;
    }
    if (item !== null && typeof item === "object") {
      if (ev === null || typeof ev !== "object" || Array.isArray(ev)) {
        reportRemoved(ev, ipath, report);
        walkLeaves(item, ipath, (p) => report.added.push(p));
        return placeholderTree(item);
      }
      syncContainer(item, ev, ipath, report); // 原地同步对象元素（保留其 key 顺序与译文）
      return ev;
    }
    return ev !== undefined ? ev : item; // number/boolean/null：locale 不应有，原样透传
  });
  for (let i = bv.length; i < tv.length; i++) reportRemoved(tv[i], `${path}.${i}`, report);
  targetObj[key] = out;
}

function placeholderTree(val) {
  if (typeof val === "string") return `${PLACEHOLDER_PREFIX}:${val}`;
  if (Array.isArray(val)) return val.map(placeholderTree);
  const out = {};
  for (const [k, v] of Object.entries(val)) out[k] = placeholderTree(v);
  return out;
}

// ---------------------------------------------------------------------------
// 源码扫描（unused key / 硬编码 CJK 共用）
// ---------------------------------------------------------------------------

/** 递归列出参与扫描的源码文件（相对仓库根的正斜杠路径） */
export function listSourceFiles(rootDir, { ext = /\.(ts|tsx)$/, skip = [], cwd = process.cwd() } = {}) {
  const out = [];
  const walk = (rel) => {
    for (const entry of readdirSync(resolve(cwd, rel), { withFileTypes: true })) {
      const child = `${rel}/${entry.name}`;
      if (entry.isDirectory()) {
        if (skip.some((d) => child === d || entry.name === d)) continue;
        walk(child);
      } else if (ext.test(entry.name)) {
        out.push(child);
      }
    }
  };
  walk(rootDir);
  return out;
}

/**
 * 剥离 // 行注释与 /* 块注释（保留字符串字面量里的 //，用轻量状态机：
 * 认定单双引号与反引号字符串，注释整体替换为等长空格以维持行号）。
 */
export function stripComments(source) {
  let out = "";
  let i = 0;
  let mode = "code"; // code | line | block | squote | dquote | template
  while (i < source.length) {
    const c = source[i];
    const next = source[i + 1];
    if (mode === "code") {
      if (c === "/" && next === "/") { mode = "line"; out += "  "; i += 2; continue; }
      if (c === "/" && next === "*") { mode = "block"; out += "  "; i += 2; continue; }
      if (c === "'") mode = "squote";
      else if (c === '"') mode = "dquote";
      else if (c === "`") mode = "template";
      out += c; i += 1;
    } else if (mode === "line") {
      if (c === "\n") { mode = "code"; out += "\n"; } else out += " ";
      i += 1;
    } else if (mode === "block") {
      if (c === "*" && next === "/") { mode = "code"; out += "  "; i += 2; continue; }
      out += c === "\n" ? "\n" : " "; i += 1;
    } else {
      // 字符串内：处理转义与闭合；模板串内的 ${…} 简化按 code 处理嵌套（少见，容忍）
      if (c === "\\") { out += c + (next ?? ""); i += 2; continue; }
      if ((mode === "squote" && c === "'") || (mode === "dquote" && c === '"') || (mode === "template" && c === "`")) {
        mode = "code";
      }
      out += c; i += 1;
    }
  }
  return out;
}

/**
 * 收集源码中「已使用」的 i18n key（四维度，宁漏勿误报）：
 *  1. t("…") / i18n.t('…') 字面量；
 *  2. 全文点分 token：任何形如 a.b.c 且命中 key 集的字符串（labelKey 值、
 *     const 定义、注释提及全兜住——依赖注释剥离后仍匹配，剥离只为 CJK 检测，
 *     本函数在原始源码上扫描以最大化召回）；
 *  3. 模板前缀家族：t(`prefix.${…}`) → prefix. 下全部 key 视为使用；
 *  4. `xxxKey: "…"` 属性值（维度 2 已覆盖）。
 *
 * @param {string[]} files 相对仓库根的源码文件路径
 * @param {Set<string>} allKeys 展平后的全部 key
 * @param {(rel: string) => string} read 读取器（注入以便测试用夹具）
 */
export function collectUsedKeys(files, allKeys, read = (f) => readFileSync(resolve(process.cwd(), f), "utf8")) {
  const used = new Set();
  const tokenRe = /(?<![\w$.-])([A-Za-z][\w-]*(?:\.[\w-]+)+)(?![\w$])/g;
  const templatePrefixRe = /\bt\(\s*`([^`$]*)\$\{/g;
  const literalRe = /\bt\(\s*(["'])((?:(?!\1)[^\\])*)\1/g;

  for (const file of files) {
    const source = read(file);
    for (const m of source.matchAll(literalRe)) {
      if (allKeys.has(m[2])) used.add(m[2]);
    }
    for (const m of source.matchAll(templatePrefixRe)) {
      const prefix = m[1];
      if (!prefix) continue;
      for (const key of allKeys) if (key.startsWith(prefix)) used.add(key);
    }
    for (const m of source.matchAll(tokenRe)) {
      if (allKeys.has(m[1])) used.add(m[1]);
    }
  }
  return used;
}

/**
 * 扫描 JSX 面的硬编码中文（src 下所有 .tsx，非测试文件）。
 * 匹配三类（行级正则，剥注释后执行）：
 *   a) UI 属性裸中文：placeholder/title/label/aria-label/message/description/tooltip = 或 : "中文"
 *   b) JSX 文本节点裸中文：>…中文…</（同行内、不含 {} 表达式插值标记）
 *   c) toast/message 调用：notify.*(…("中文")) / message.(success|error|warn|info|warning)("中文")
 * 排除含 t( 或 defaultValue 的行（中文 defaultValue 是本仓既定兜底模式）。
 *
 * @returns {{ file: string, text: string }[]} text 为命中行去首尾空白后截断 100 字符
 */
export function scanHardcodedCjk(files, read = (f) => readFileSync(resolve(process.cwd(), f), "utf8")) {
  const UI_ATTRS = "placeholder|title|label|aria-label|message|description|tooltip|content";
  const rules = [
    new RegExp(`\\b(?:${UI_ATTRS})\\s*[:=]\\s*["'][^"']*${CJK_RE.source}`),
    new RegExp(`>[^<>{}]*${CJK_RE.source}[^<>{}]*<`),
    new RegExp(`\\b(?:notify|message|notification)\\s*(?:\\.[\\w]+\\s*)?\\(\\s*["'][^"']*${CJK_RE.source}`),
  ];
  const out = [];
  for (const file of files) {
    const stripped = stripComments(read(file));
    for (const line of stripped.split("\n")) {
      if (/\bt\(|defaultValue/.test(line)) continue;
      for (const rule of rules) {
        if (rule.test(line)) {
          out.push({ file, text: line.trim().slice(0, 100) });
          break;
        }
      }
    }
  }
  return out;
}

/** 硬编码条目基线键：路径 + 命中文本（不含行号，避免无关编辑漂移） */
export function hardcodedCjkKey(entry) {
  return `${entry.file}:${entry.text}`;
}
