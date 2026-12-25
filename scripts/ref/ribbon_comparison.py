"""按搜索路径比对功能区。保留不同路径下的同名行和重复的参考编号。"""
import json
import re
import sys
from pathlib import Path

TABS = dict(fileMenu="文件", home="开始", insert="插入", design="设计",
            view="视图", symbols="符号", advanced="高级", ai="AI")
STATES = ("empty", "single", "mixed", "locked")
ALIASES = {
    "导出&发送": "导出为更多格式",
    "选择性粘贴": "选择性粘贴…",
    "增大": "增大字号",
    "减小": "减小字号",
    "按类型选择": "更多选择",
    "重复当前链接工具": "重复当前工具",
    "快速样式": "更多快速样式",
    "极速链接模式": "极速连接模式",
    "移动描点": "移动锚点",
    "删除描点": "删除锚点",
    "转换描点类型": "转换锚点类型",
    "组合": "合并",
    "查找": "查找和替换",
    "数据形状": "形状数据",
    "屏幕截取": "截取屏幕",
}
NOTES = {
    "账户": "离线范围排除",
    "云文档": "离线范围排除",
    "模板社区": "离线范围排除",
    "Paste": "旧字体组有同名索引，实机空白图仅在剪贴板组看到粘贴",
}


def text(value):
    return value.replace("|", "&#124;").replace("\n", " ")


def flatten(tabs):
    index = {}
    for tab, rows in tabs.items():
        for n, root in enumerate(rows, 1):
            label = TABS[tab] + str(n)
            index[label] = (tab, root)
            for i, child in enumerate(root.get("contents", []), 1):
                index[f"{label}.{i}"] = (tab, child)
            for branch in root.get("branches", []):
                for i, child in enumerate(branch["contents"], 1):
                    index[f"{label}.{branch['branchName']}.{i}"] = (tab, child)
    return index


def find(entry, tables):
    _, tab, *path = entry["path"]
    name = path[-1]
    if name in NOTES:
        return NOTES[name], None, None
    target = ALIASES.get(name, name)
    note = ""
    if path == ["剪切板", "粘贴", "粘贴"]:
        note = "分体按钮下拉"
    if name == "嵌套选择":
        tab, note = "视图", "移至更多视图选项"
    if name == "剪除":
        target = "剪裁顶层" if entry["id"] == "1.6.3.3" else "剪除底层"
        note = "两种方向分列，旧索引未注明方向"
    protection = str(entry["id"]).startswith("1.2.5.2.")
    if protection:
        note = "在锁定下拉"
    for table in [tables[2],tables[1],tables[0],tables[3]]:
        for pos, (key, row) in table.items():
            if TABS[key] != tab:
                continue
            label = row["label"]
            parent = table[pos.split(".")[0]][1]["label"]
            if path in (["插图", "图标"], ["插图", "剪切画"]) and (
                "." not in pos or parent not in ("图片", "图片更多选项")
            ):
                continue
            if name == "粘贴" and "." not in pos:
                continue
            if protection:
                if not parent.startswith("锁定") or label not in (name, "阻止"+name, "锁定"+name):
                    continue
            elif label != target:
                continue
            if name == "重复当前链接工具" and not parent.startswith("连接线"):
                continue
            if name == "重复当前工具" and not parent.startswith("形状"):
                continue
            if name in ("类型", "位置", "样式") and "日期" in path and parent != "日期":
                continue
            if not note:
                note = "同名" if name == label else "名称或入口调整"
            return note, pos, row
    raise ValueError(f"没有对照记录 {entry}")


def state_mark(tables, pos, row):
    marks = []
    for table in tables:
        _, actual = table.get(pos, (None, None))
        if "." in pos and (not actual or actual["label"] != row["label"]):
            # 锁定清单会随选择增减连接线端点，按同一父项里的名称重新定位。
            root = pos.rpartition(".")[0]
            matches = [r for name, (_, r) in table.items()
                       if name.rpartition(".")[0] == root and r["label"] == row["label"]]
            actual = matches[0] if len(matches) == 1 else None
        marks.append("·" if not actual else "×" if actual["disabled"] else "✓")
    return "".join(marks)


def glyph_of(row):
    icon = re.search(r"lucide-([a-z-]+)", str(row["icon"]))
    return icon[1] if icon else "SVG" if row["icon"] else "—"


def render(data, reference):
    cases = {r["state"]: r for r in data if r["lang"] == "zh" and r["width"] == 1454}
    assert all(not cases[s]["issues"] for s in STATES)
    tables = [flatten(cases[s]["tabs"]) for s in STATES]
    print("# 菜单路径与控件差异\n")
    print("使用本地 offline-audit.json 的 search 路径和本次简中采集。"
          "参考编号包含重复值，按完整路径区分。位置对应本次采集的页签内序号，点后为下拉行号，分隔线也占一行。优先取混选时的位置，部分下拉行号随选区变化。"
          "原索引未记录图标、提示、按键、分隔和选区状态的项目只列本地观察。同名仅表示文字一致。\n")
    print("状态依次为空选、单图、图线混选、锁定。✓ 可用，× 禁用，· 该状态未见此行。"
          "图标为简中实测的 SVG 标识或类型。提示中的按键以本机实际显示为准，未展示不代表没有绑定。\n")
    print("文件菜单将更多导出格式归在一起。剪贴板上排为剪切和格式刷，下排为复制和粘贴，嵌套选择在视图中。"
          "连接线保护只在含线的选区出现。图片下拉中的图标和剪切画分别对应本地图标和贴纸。"
          "新增流向、智能容器和离线工具等入口按实测顺序列出。\n")
    print("| 参考编号 | 原路径 | 本地位置 | 控件 | 图标 | 状态 | 提示与按键 | 差异 |")
    print("|---|---|---|---|---|---|---|---|")
    for item in reference:
        path = item["path"]
        if len(path) < 3 or path[0] != "菜单栏" or path[1] not in TABS.values():
            continue
        note, pos, row = find(item, tables)
        hint = row["hint"] if row else ""
        if row and hint == row["label"]:
            hint = "同名"
        print("|", item["id"], "|", " › ".join(path[1:]), "|", pos or "—", "|",
              text(row["label"]) if row else "—", "|", glyph_of(row) if row else "—", "|",
              state_mark(tables, pos, row) if row else "—", "|", text(hint) or "—", "|", note, "|")
    print("\n## 本地按钮与提示\n")
    print("AI 的 11 个本地命令在旧菜单索引中无独立页签，按实际顺序列在末尾。提示相同时用「同名」，随选区变化时按首次出现顺序并列。\n")
    print("| 位置 | 按钮 | 图标 | 状态 | 提示与按键 |")
    print("|---|---|---|---|---|")
    for pos, (_, row) in tables[0].items():
        if "." in pos:
            continue
        glyph = glyph_of(row)
        hints = {}
        for table in tables:
            actual = table[pos][1]
            hint = actual["hint"]
            hints["同名" if hint == actual["label"] else text(hint) or "—"] = True
        labels = " / ".join(dict.fromkeys(text(t[pos][1]["label"]) for t in tables))
        print("|", pos, "|", labels, "|", glyph, "|",
              state_mark(tables, pos, row), "|", " / ".join(hints), "|")


if __name__ == "__main__":
    root = Path(__file__).resolve().parents[2]
    source = json.loads((root / "design/ref/extracted/offline-audit.json").read_text())
    render(json.loads(Path(sys.argv[1]).read_text()), source["search"])
