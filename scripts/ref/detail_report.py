"""将本地参考索引和双内核各 60 组 ribbon-inventory 采集写为仓库外的离线对照表。"""
import argparse
import csv
import json
import re
from collections import Counter, defaultdict
from itertools import product
from pathlib import Path

from ribbon_comparison import ALIASES, STATES, TABS, find, flatten, state_mark

ROOT = Path(__file__).resolve().parents[2]
SOURCE = ROOT / "design/ref/extracted"
ALL_STATES = (*STATES, "line", "text", "image", "shapes", "all", "protected")
LANGS = ("zh", "zh-TW", "en")
BROWSERS = ("chrome", "webkit")
WIDTHS = (1100, 1454)


def read(path):
    return json.loads(path.read_text(encoding="utf-8"))


def matrix(paths):
    cases = {}
    for browser, files in paths.items():
        for file in files:
            for case in read(file):
                key = (browser, case["lang"], case["width"], case["state"])
                if key in cases or case["issues"] or set(case["tabs"]) != set(TABS):
                    raise ValueError(f"重复、缺页或存在交互问题 {key}")
                cases[key] = case
    expected = set(product(BROWSERS, LANGS, WIDTHS, ALL_STATES))
    if set(cases) != expected:
        raise ValueError(f"组合不齐 {expected ^ set(cases)}")
    return cases


def strings(node, prefix=""):
    if isinstance(node, str):
        yield prefix, node
    elif isinstance(node, (list, dict)):
        for k, v in (enumerate(node) if isinstance(node, list) else node.items()):
            yield from strings(v, f"{prefix}.{k}" if prefix else str(k))


def tree_rows(nodes, parent=(), prefix=""):
    for i, node in enumerate(nodes, 1):
        path = (*parent, node["name"])
        pos = f"{prefix}{i}"
        yield ["界面树", pos, " › ".join(path), "结构索引", node.get("type", "未标类型")]
        yield from tree_rows(node.get("children", []), path, pos + ".")


# 对应命令必须有实际操作依据。相同文本在其他面板出现时仍按原规则匹配。
def interaction_anchor(name, value):
    if name == "ChartWidget" and value in {"盒须图", "K线图", "热力图", "桑基图", "旭日图", "瀑布图"}:
        return "专用图表对应", "special-charts.mjs 三语插入、回编、撤销。桑基图为两端流量，旭日图为两层，参考端默认参数未逐个核对"
    if name == "LeftDockWidget" and value in {"左侧工具栏", "模板", "符号", "文字", "图片", "图标", "贴纸", "图表", "组件"}:
        return "左栏入口实测", "left-materials.mjs 三语切换、点击、拖放、撤销。入口可用不代表库内容相同"
    if name == "IconFontWidget" and value in {"全部", "单色", "多色", "搜索想要的图标", "取色器", "更多颜色"}:
        return "本地素材对应", "48 种图案，单色和多色，六档插入尺寸，色板和更多颜色。屏幕取色不可用时切到精确选色。未接入在线资源"
    if name == "PictureWidget" and value == "AI生成图片":
        return "图片生成入口对应", "material-shelves.mjs 验证从图片页打开并关闭生成工作区，未发送生成请求"
    if name.endswith("ArtWidget") and "::" not in name:
        if value == "AI生成贴纸":
            return "贴纸生成入口对应", "ai-entries.mjs 三语检查预填搜索词和示例，未发送生成请求，未测试同款生成"
        if value in {"全部", "搜索想要的贴纸", "贴纸"}:
            return "本地素材对应", "sticker-packs.mjs 逐张检查十套 105 张贴纸、插入与返回位置。material-shelves.mjs 检查搜索和跨行，left-materials.mjs 检查拖放与旧版校正"
    if name == "PluginsWidget" and value in {"图表小组件", "容器", "公式", "图片吸附框", "地图", "二维码", "搜索组件", "时间线", "水印"}:
        return "组件入口对应", "material-shelves.mjs 覆盖打开、取消、插入，单图拖入空框和撤销"
    if name == "PictureWidget" and value in {"动物", "动漫", "建筑", "背景", "商务", "车", "城市", "教育", "花", "人物", "搜索想要的图片", "天空", "雪", "星空", "科技", "旅游"}:
        return "本地素材对应", "Illustrations.tsx 15 类自绘插图，搜索和插入见 material-shelves.mjs。未接入在线图库"
    if name == "TextWidget" and value in {"2项", "3项", "4项", "5项", "单击添加正文", "单击添加副标题", "单击添加标题", "多项", "智能", "文字设计", "文字排版"}:
        return "文字排版部分对应", "按项数插入智能形状，双击编辑。字体与成套版式未逐一匹配"
    if name == "LeftTemplateWidget" and value in {"全部", "分类", "最近使用", "推荐模板", "搜索模板"}:
        return "本地模板对应", "本地模板分类、子类、最近使用、收藏和放大预览，见 left-materials.mjs、material-shelves.mjs"
    if name == "FloatEChartWidget" and value in {
        "上居左", "上居中", "上居右", "左侧", "右侧中间", "下居左", "下居中", "下居右", "图例",
    }:
        return "图例位置对应", "八方图例与隐藏，见 renderChart.test.ts、chart-gallery.mjs。左侧对应左中"
    if name == "FloatEChartWidget":
        if value in {"图表标题", "背景色", "分类间距", "序列间距", "分段数量", "线条样式", "线宽"}:
            return "图表参数对应", "标题、背景、柱间距、分段与系列线型，见 chart-gallery.mjs、renderChart.test.ts"
        if value in {"坐标轴", "轴范围", "轴标题", "Y轴-左", "Y轴-右", "数据单位"}:
            return "图表坐标轴对应", "非百分比纵向图可按系列选轴并分设范围与单位，见 chart-gallery.mjs、renderChart.test.ts"
    if name == "FloatChartWidget" and value in {"标题颜色", "最小值", "最大值", "显示坐标轴刻度"}:
        return "嵌入图表部分对应", "嵌入图表支持标题颜色和轴设置，未据此判定所有图示图表一致"
    if name == "ChartPage" and value in {
        "分类间距", "序列间距", "分段数量", "仪表上限", "仪表下限", "玫瑰图类型", "显示轴线", "显示刻度",
    }:
        return "嵌入图表部分对应", "嵌入图表的对应设置见 chart-gallery.mjs、renderChart.test.ts，未核对参考端缺省值"
    if name == "ChartDataWidget" and value in {"重置样例数据", "导入", "导出", "导出为CSV", "导出为XLSX"}:
        return "图表数据表对应", "样例恢复、局部撤销、重导入与 CSV/XLSX 回读，见 chart-gallery.mjs、insert.mjs"
    if name == "EditChartDialog" and value in {"文本文件 (*.txt)", "从文件加载数据", "导出图表数据"}:
        return "嵌入图表部分对应", "UTF-8 逗号或制表符 TXT，CSV/TSV/XLSX。未涵盖旧版二进制工作簿"
    if name == "FloatMapWidget":
        if value in {"图例位置", "图例大小", "左上角", "右上角", "左下角", "右下角"}:
            return "地图图例对应", "四角、横竖、三种大小，见 data-map.mjs"
        if value in {"分离该区域", "数据范围", "轮廓色"}:
            return "地图设置对应", "分离重开、固定范围、轮廓色，见 data-map.mjs"
    if name == "FloatSwimLaneWidget":
        return "泳道工具对应", "整组与单泳道尺寸、分割线样式和删除，见 workspaces.mjs"
    if name == "ScreenToolBar" and value == "撤消":
        return "截图撤销对应", "标注局部撤销、插入撤销。见 capture.mjs，使用合成帧"
    if name == "ShortcutWidget" and value in {"您确定要恢复默认设置吗？", "需要保存更改吗？", "恢复默认", "退出设置"}:
        return "快捷键确认对应", "设置草稿、保存、取消与放弃，见 advanced-cancel.mjs、insert.mjs"
    return None


def reference_rows(source, labels, menus):
    for name, lines in source["contexts"].items():
        for index, value in enumerate(lines, 1):
            key = ALIASES.get(value, value)
            mapped = interaction_anchor(name, value)
            if mapped:
                evidence = mapped
            elif name == "FullScreenToolBar":
                evidence = ("专注工具对应", "参考端空选布局与退出已观察，客户端操作见 focus-tools.mjs")
            elif name == "FloatImageWidget" and value == "下载原图":
                evidence = ("原图下载对应", "客户端 PNG 字节比对见 image-click.mjs")
            elif key and key in menus:
                evidence = ("菜单候选", "、".join(sorted(menus[key])))
            elif key and key in labels:
                evidence = ("仅同名文案", "、".join(labels[key]))
            else:
                evidence = ("需核对语义", "未找到同名候选，可能改名、合并或不在离线范围")
            yield ["界面文案", f"{name} · {index}", value, *evidence]
    for name, meta in source["native_ui"].items():
        for i, ident in enumerate(meta["identifiers"], 1):
            yield ["原生标识", f"{name} · {i}", ident, "仅原生符号", "含参数、类型与控件名"]
        for i, method in enumerate(meta["methods"], 1):
            signature = method["name"] + "(" + ", ".join(method["parameters"]) + ")"
            yield ["原生方法", f"{name} · {i}", signature, "仅原生符号", method["kind"]]
    for part, key in [("map_sources", "methods"), ("embedded_pages", "offsets")]:
        for i, page in enumerate(source.get(part, []), 1):
            for name, offset in page[key].items():
                yield ["内嵌工具", f"{part} · {i}", name, "仅原生符号", str(offset)]
    for part in ("themes", "catalogs", "planned"):
        for path, item in enumerate(source.get(part, []), 1):
            detail = source[part][item] if part != "planned" else ""
            yield ["资源索引", f"{part} · {path}", item, "结构索引", str(detail)]


def records(cases, source, tree, coverage, locale):
    labels = defaultdict(list)
    for path, value in strings(locale):
        labels[value].append(path)
    tables = [flatten(cases["chrome", "zh", 1454, state]["tabs"]) for state in ALL_STATES]
    menus = defaultdict(set)
    for table in tables:
        for pos, (_, row) in table.items():
            menus[row["label"]].add(pos)
    if len(source["functions"]) != len(coverage):
        raise ValueError("功能表与参考索引长度不一致")
    for entry, row in zip(source["functions"], coverage):
        note = " · ".join(row[k] for k in ("label", "source", "anchor", "regression", "smoke") if row[k])
        yield ["功能", row["number"] + " · " + entry["id"], entry["name"],
               "离线排除" if row["area"] == "排除" else "代码和测试位置", note]
    for i, entry in enumerate(source["search"], 1):
        path = entry["path"]
        key = f'{i} · {entry["id"]}'
        status, note = "其他入口", "见逐项对照文档同序号"
        if len(path) >= 3 and path[0] == "菜单栏" and path[1] in TABS.values():
            note, pos, row = find(entry, tables)
            if row:
                status = "路径对应"
                note = " · ".join((pos, row["label"], state_mark(tables, pos, row), note))
            else:
                status = "离线排除"
        yield ["搜索", key, " › ".join(path), status, note]
    yield from tree_rows(tree)
    yield from reference_rows(source, labels, menus)
    for key, case in sorted(cases.items()):
        stats = " · ".join(f"{k} {case[k]}" for k in ("opened", "hits", "pins", "diagonals"))
        yield ["实测组合", " / ".join(map(str, key[:3])), key[3], "检查通过", stats]
    # 每个序位、父菜单、提示和控件类型分别记录，包括同名按钮、分隔行与动态分支。
    for lang in LANGS:
        controls = defaultdict(dict)
        for browser, width, state in product(BROWSERS, WIDTHS, ALL_STATES):
            table = flatten(cases[browser, lang, width, state]["tabs"])
            for pos, (_, row) in table.items():
                parent = table[pos.split(".")[0]][1]["label"] if "." in pos else ""
                control = (pos, parent, row["label"], row["role"], row["hint"])
                controls[control][browser, width, state] = "×" if row["disabled"] else "✓"
        for (pos, parent, label, role, hint), marks in controls.items():
            groups = defaultdict(list)
            for browser, width in product(BROWSERS, WIDTHS):
                mask = "".join(marks.get((browser, width, state), "·") for state in ALL_STATES)
                groups[mask].append(f"{browser}/{width}")
            states = " / ".join(("全部窗口" if len(keys) == 4 else " ".join(keys)) + " " + mask
                                for mask, keys in groups.items())
            yield [f"控件 {lang}", pos + " · " + role, " › ".join(filter(None, (parent, label))),
                   "客户端呈现", states + (" · " + hint if hint and hint != label else "")]


def template_rows(objects, clients, locale):
    if not objects or set(clients) != set(BROWSERS):
        raise ValueError("模板或浏览器记录缺失")
    templates = set()
    for row in objects:
        key = row["template"]
        if (key in templates or not 0 <= row["canceled"] <= row["selected"] <= row["items"]
                or not row["items"] or row["items"] != row["canceled"] + row["protected"]
                or row["moved"] != row["undone"] or row["moved"] + row["pinned"] != row["canceled"]):
            raise ValueError(f"模板对象复查不完整 {key}")
        templates.add(key)
        note = (f"对象 {row['items']} · 选中 {row['selected']} · 取消 {row['canceled']} · "
                f"移动及撤销 {row['undone']} · 固定 {row['pinned']} · 保护 {row['protected']}")
        yield ["模板对象", row["category"] + " · " + key, locale["template"][key], "引擎操作通过", note]
    for browser, client in clients.items():
        seen = set()
        if client["issues"]:
            raise ValueError(f"模板浮栏存在命中问题 {browser}")
        for record in client["inventory"]:
            key, width = record["template"], record["width"]
            if (key, width) in seen:
                raise ValueError(f"模板重复 {key} {width}")
            seen.add((key, width))
            position = f"{browser} / {width} · {key}"
            tools = record["tools"]
            if not tools:
                yield ["模板浮栏", position, locale["template"][key], "未见浮栏", "代表操作未显示工具"]
            for i, row in enumerate(tools, 1):
                if not row["hit"] and not row["disabled"]:
                    raise ValueError(f"工具无法点击 {position} {row['label']}")
                yield ["模板浮栏", position + f" · {i}", locale["template"][key],
                       "控件禁用" if row["disabled"] else "控件命中",
                       " › ".join(filter(None, (row["name"], row["label"])))]
        if seen != set(product(templates, (1454, 960, 595))):
            raise ValueError(f"模板浮栏组合不完整 {browser}")


def shortcut_rows(chrome, webkit):
    if not chrome or chrome != webkit:
        raise ValueError("快捷键记录缺失或双内核不一致")
    seen = set()
    for i, row in enumerate(chrome, 1):
        key, label = row["id"], row["label"]
        if not label or not key or key in seen:
            raise ValueError(f"快捷键命令重复或无名称 {key}")
        seen.add(key)
        yield ["自定义快捷键", f"{i} · {key}", label, "录制和回读",
               "Chrome、WebKit 逐行录制、保存、重开并复核键位，恢复默认。见 insert.mjs"]


def symbol_rows(symbols):
    seen = set()
    for row in symbols:
        if (row["key"] in seen or not row["passed"] or row["handles"] < 4
                or not row["ports"] or row["ports"] != row["reconnected"]):
            raise ValueError(f"符号未通过或重复 {row['key']}")
        seen.add(row["key"])
        note = (f"轮廓拾取 {row['hits']} · 缩放手柄 {row['handles']} · "
                f"端口 {row['ports']} · 替换后重连 {row['reconnected']}")
        yield ["符号", row["category"], row["key"], "引擎操作通过", note]


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    for browser in BROWSERS:
        parser.add_argument("--" + browser, nargs="+", type=Path, required=True)
    parser.add_argument("--redact", action="append", default=[])
    parser.add_argument("--templates", nargs=3, type=Path, metavar=("OBJECTS", "CHROME", "WEBKIT"))
    parser.add_argument("--shortcuts", nargs=2, type=Path, metavar=("CHROME", "WEBKIT"))
    parser.add_argument("--symbols", type=Path, help="symbol-operations.mjs 的 EM_SYMBOL_RESULTS 输出")
    parser.add_argument("--out", type=Path, required=True)
    args = parser.parse_args()
    if ROOT in args.out.resolve().parents:
        parser.error("参考明细应放在仓库外")
    cases = matrix({b: getattr(args, b) for b in BROWSERS})
    source = read(SOURCE / "offline-audit.json")
    with Path(__file__).with_name("offline-coverage.tsv").open(encoding="utf-8") as f:
        coverage = list(csv.DictReader(f, delimiter="\t", quoting=csv.QUOTE_NONE))
    rows = list(records(cases, source, read(SOURCE / "ui-tree.json"), coverage,
                        read(ROOT / "src/i18n/locales/zh.json")))
    if args.templates:
        objects, chrome, webkit = args.templates
        rows.extend(template_rows(read(objects), {"chrome": read(chrome), "webkit": read(webkit)},
                                  read(ROOT / "src/i18n/locales/zh.json")))
    if args.shortcuts:
        rows.extend(shortcut_rows(*map(read, args.shortcuts)))
    if args.symbols:
        rows.extend(symbol_rows(read(args.symbols)))
    print(Counter(r[0] for r in rows), Counter(r[3] for r in rows))
    for word in args.redact:
        match = re.compile(re.escape(word), re.I)
        for row in rows:
            row[:] = [match.sub("参考软件", cell) for cell in row]
    data = json.dumps(rows, ensure_ascii=False).replace("<", r"\u003c")
    template = Path(__file__).with_suffix(".html").read_text(encoding="utf-8")
    args.out.write_text(template.replace("/*DATA*/[]", data), encoding="utf-8")


if __name__ == "__main__":
    main()
