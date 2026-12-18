#!/usr/bin/env node
// 参考提取：从参考软件的安装包里读出界面清单、符号库分类、符号默认尺寸、主题色与默认设置，
// 输出 JSON 到本地 design/ref/extracted/（已 gitignore，只作开发参考，不进产品）。
//
//   pnpm ref:extract --app "/Applications/<参考软件>.app"
//
// 只读、零依赖、只提取清单级信息（名称、尺寸、连接点数、几何指令计数），不复制形状数据。
// 安装路径一律走参数，不写死在代码里。
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";

/** XML 属性文本里的实体。 */
export function decodeEntities(text) {
  return text
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">")
    .replaceAll("&quot;", '"')
    .replaceAll("&apos;", "'")
    .replaceAll("&amp;", "&");
}

/** 解析一个起始标签里的属性：`Name="A" id="14"` → `{ Name: "A", id: "14" }`。 */
export function parseAttrs(tagSource) {
  const attrs = {};
  for (const m of tagSource.matchAll(/([\w:.-]+)\s*=\s*"([^"]*)"/g)) {
    attrs[m[1]] = decodeEntities(m[2]);
  }
  return attrs;
}

/** 去掉 BOM 后按 JSON 解析。 */
export function parseJson(text) {
  return JSON.parse(text.replace(/^\uFEFF/, ""));
}

/** 界面功能树：只留名称、类型与子节点，保持原顺序（id / function 等对还原界面没用）。 */
export function trimUiTree(node) {
  const out = { name: node.name };
  if (node.type) out.type = node.type;
  const children = (node.children ?? []).map(trimUiTree);
  if (children.length) out.children = children;
  return out;
}

/**
 * 符号库分类树。源文件用 `<Templates>` 嵌套表达「库 → 分组」，叶子是自闭合的 `<Template …/>`：
 * 顶层 Templates 是库，库内再嵌的 Templates 是分组。
 */
export function parseLibraryTree(xml) {
  const libraries = [];
  const stack = [];
  // 分组与模板只差一个字母，必须按捕获到的标签名区分，不能用前缀判断。
  const token = /<(Templates|Template)\b([^>]*?)(\/?)>|<\/Templates\s*>/g;
  for (const m of xml.matchAll(token)) {
    if (m[0].startsWith("</")) {
      stack.pop();
      continue;
    }
    const [, kind, attrSource, selfClosing] = m;
    const attrs = parseAttrs(attrSource);
    if (kind === "Template") {
      stack.at(-1)?.templates.push({
        name: attrs.Name,
        file: (attrs.Path ?? "").replace(/^\.\//, ""),
        id: attrs.id,
      });
      continue;
    }
    const node = { key: attrs.Name, groups: [], templates: [] };
    (stack.at(-1)?.groups ?? libraries).push(node);
    // 自闭合的 <Templates/> 是空库，不入栈。
    if (!selfClosing) stack.push(node);
  }
  return libraries;
}

/** 库 / 分组的本地化名称表：`{ NameU: { name, segments } }`。 */
export function parseLibraryNames(xml) {
  const names = {};
  for (const m of xml.matchAll(/<Library\b([^>]*)\/>/g)) {
    const attrs = parseAttrs(m[1]);
    if (attrs.NameU) names[attrs.NameU] = { name: attrs.Name, segments: attrs.SegName };
  }
  return names;
}

const GEOMETRY_FLAGS = new Set(["Geometry", "NoFill", "NoLine", "Closed", "NoShow", "NoSnap"]);

/** 统计一段几何 XML 里的绘制指令（MoveTo / LineTo / CurveTo …），坐标与标志标签不计。 */
export function countGeometryOps(geometryXml) {
  const ops = {};
  for (const m of geometryXml.matchAll(/<([A-Za-z][\w]*)\b/g)) {
    if (GEOMETRY_FLAGS.has(m[1]) || m[1].length === 1) continue;
    ops[m[1]] = (ops[m[1]] ?? 0) + 1;
  }
  return ops;
}

function valueOf(xml, tag) {
  return xml.match(new RegExp(`<${tag}\\b[^>]*\\bV="([^"]*)"`))?.[1] ?? null;
}

/** 数值字段：缺失或非数时为 null（不能直接 Number(null)，那会得到 0）。 */
function numberOf(text) {
  if (text === null) return null;
  const value = Number(text);
  return Number.isFinite(value) ? value : null;
}

function countTags(xml, tag) {
  return (xml.match(new RegExp(`<${tag}\\b`, "g")) ?? []).length;
}

/**
 * 解析一个符号模板文件（.edt）。符号的形状 XML 以注释形式挂在每个 `<Item>` 下。
 * 每个符号只取清单级字段：名称、类型、默认宽高与角度、连接点数、是否带文字、填充 / 描边开关、绘制指令计数。
 */
export function parseTemplate(xml) {
  const root = parseAttrs(xml.match(/<Template\b([^>]*)>/)?.[1] ?? "");
  const symbols = [];
  for (const item of xml.matchAll(/<Item\b([^>]*)>([\s\S]*?)<\/Item>/g)) {
    const itemAttrs = parseAttrs(item[1]);
    const shapeXml = item[2].match(/<!--([\s\S]*?)-->/)?.[1] ?? "";
    const transform = shapeXml.match(/<Transform>([\s\S]*?)<\/Transform>/)?.[1] ?? "";
    const geometries = shapeXml.match(/<Geometries>([\s\S]*?)<\/Geometries>/)?.[1] ?? "";
    const symbol = {
      name: itemAttrs.NameU ?? itemAttrs.Name ?? null,
      type: parseAttrs(shapeXml.match(/<Shape\b([^>]*)>/)?.[1] ?? "").Type ?? null,
      width: numberOf(valueOf(transform, "Width")),
      height: numberOf(valueOf(transform, "Height")),
      angle: numberOf(valueOf(transform, "Angle")),
      connectionPoints: countTags(shapeXml, "CPoint"),
      hasText: /<Texts>\s*<Text\b/.test(shapeXml),
      geometry: countGeometryOps(geometries),
    };
    symbols.push(symbol);
  }
  return { name: root.NameU ?? root.Name ?? null, version: root.Version ?? null, symbols };
}

/** 主题色：每个主题若干套配色方案，键名统一小驼峰（Accent1 → accent1）。主题也可能是自闭合标签。 */
export function parseThemeColors(xml) {
  const themes = [];
  const token = /<ThemeColor\b([^>]*?)(?:\/>|>([\s\S]*?)<\/ThemeColor>)/g;
  for (const m of xml.matchAll(token)) {
    const attrs = parseAttrs(m[1]);
    const schemes = [...(m[2] ?? "").matchAll(/<ColorScheme\b([^>]*)\/>/g)].map((s) =>
      Object.fromEntries(
        Object.entries(parseAttrs(s[1])).map(([k, v]) => [k.charAt(0).toLowerCase() + k.slice(1), v]),
      ),
    );
    themes.push({ id: attrs.ID ?? null, name: attrs.Name ?? null, shadow: attrs.Shadow ?? null, schemes });
  }
  return themes;
}

/** 默认设置：`<Key V="…"/>` → `{ Key: "…" }`，数值型字符串转成数字。 */
export function parseSettings(xml) {
  const settings = {};
  for (const m of xml.matchAll(/<([A-Za-z][\w]*)\s+V="([^"]*)"\s*\/>/g)) {
    settings[m[1]] = /^-?\d+(\.\d+)?$/.test(m[2]) ? Number(m[2]) : m[2];
  }
  return settings;
}

/** 解析命令行里的 `--key value`。 */
export function parseArgs(argv) {
  const args = {};
  for (let i = 0; i < argv.length; i++) {
    const m = argv[i].match(/^--([\w-]+)(?:=(.*))?$/);
    if (!m) continue;
    args[m[1]] = m[2] ?? argv[i + 1] ?? "";
    if (m[2] === undefined) i++;
  }
  return args;
}

/** 递归列出目录下指定扩展名的文件（相对路径）。 */
export function listFiles(dir, ext, prefix = "") {
  const out = [];
  for (const entry of readdirSync(dir)) {
    if (entry.startsWith(".")) continue;
    const full = path.join(dir, entry);
    const rel = prefix + entry;
    if (statSync(full).isDirectory()) out.push(...listFiles(full, ext, `${rel}/`));
    else if (entry.endsWith(ext)) out.push(rel);
  }
  return out.sort();
}

function readText(file) {
  return readFileSync(file, "utf8").replace(/^\uFEFF/, "");
}

function attachNames(nodes, names) {
  for (const node of nodes) {
    const localized = names[node.key];
    if (localized?.name) node.name = localized.name;
    attachNames(node.groups, names);
  }
}

function main() {
  const { app, out = "design/ref/extracted" } = parseArgs(process.argv.slice(2));
  if (!app) {
    process.stderr.write('用法：pnpm ref:extract --app "<参考软件的 .app 路径>" [--out 目录]\n');
    process.exit(2);
  }
  const contents = /\/Contents\/?$/.test(app) ? app : path.join(app, "Contents");
  if (!existsSync(contents)) {
    process.stderr.write(`找不到安装包目录：${contents}\n`);
    process.exit(2);
  }
  const read = (rel) => readText(path.join(contents, rel));
  const config = (file) => path.join(contents, "config", file);
  const missing = (file) => !existsSync(file);

  const version =
    read("Info.plist").match(/<key>CFBundleShortVersionString<\/key>\s*<string>([^<]*)<\/string>/)?.[1] ??
    null;

  // 1. 界面功能树（选项卡 → 分组 → 按钮）
  const uiTree = parseJson(read("config/search.json")).children.map(trimUiTree);

  // 2. 符号库分类 + 各模板文件的符号清单
  const libraryDir = path.join(contents, "library");
  const libraries = parseLibraryTree(readText(path.join(libraryDir, "library-max.xml")));
  const namesPath = path.join(libraryDir, "librarynames-cn.xml");
  if (!missing(namesPath)) attachNames(libraries, parseLibraryNames(readText(namesPath)));
  const templates = listFiles(libraryDir, ".edt").map((file) => ({
    file,
    ...parseTemplate(readText(path.join(libraryDir, file))),
  }));
  const symbolsByFile = new Map(templates.map((t) => [t.file, t.symbols]));
  const countSymbols = (node) =>
    node.templates.reduce((sum, t) => sum + (symbolsByFile.get(t.file)?.length ?? 0), 0) +
    node.groups.reduce((sum, g) => sum + countSymbols(g), 0);
  for (const lib of libraries) {
    lib.symbolCount = countSymbols(lib);
    for (const group of lib.groups) group.symbolCount = countSymbols(group);
  }

  // 3. 主题色与默认设置
  const themes = missing(config("PresetThemeColors_cn.xml"))
    ? []
    : parseThemeColors(readText(config("PresetThemeColors_cn.xml")));
  const defaults = missing(config("settings.xml")) ? {} : parseSettings(readText(config("settings.xml")));

  mkdirSync(out, { recursive: true });
  const outputs = [
    ["ui-tree.json", uiTree],
    ["library-taxonomy.json", libraries],
    ["symbols.json", templates],
    ["theme-colors.json", themes],
    ["defaults.json", defaults],
  ];
  for (const [file, data] of outputs) {
    writeFileSync(path.join(out, file), `${JSON.stringify(data, null, 2)}\n`);
  }

  const symbolTotal = templates.reduce((sum, t) => sum + t.symbols.length, 0);
  process.stdout.write(`参考软件版本：${version ?? "未知"}\n`);
  process.stdout.write(`界面功能树：${uiTree.map((n) => n.name).join("、")}\n`);
  process.stdout.write(`符号库：${libraries.length} 个库，${templates.length} 个模板文件，${symbolTotal} 个符号\n`);
  process.stdout.write(`主题：${themes.length} 套；默认设置：${Object.keys(defaults).length} 项\n`);
  process.stdout.write(`已写入 ${path.resolve(out)}：${outputs.map(([f]) => f).join("、")}\n`);
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main();
}
