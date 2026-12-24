"""从 ribbon-inventory.mjs 的 EM_INVENTORY 输出生成可读的简中按钮清单。"""
import json
import sys
from pathlib import Path


def escaped(value):
    return value.replace("|", "&#124;").replace("\n", " ")


def summarize(rows):
    def label(row):
        if row["role"] == "separator":
            return "／"
        return escaped(row["label"] or row["role"])

    labels = [label(row) for row in rows]
    if len(labels) > 30:
        labels = labels[:3] + [f"…共 {len(labels)} 个控件…"] + labels[-3:]
    return "、".join(labels).replace("、／、", " ／ ")


def describe(rows):
    groups = []
    for state, row in zip(["空选", "单选", "混选", "锁定"], rows):
        if "contents" not in row:
            continue
        summary = summarize(row["contents"])
        for branch in row.get("branches", []):
            summary += "<br>" + escaped(branch["branchName"]) + " → " + summarize(branch["contents"])
        for previous, states in groups:
            if previous == summary:
                states.append(state)
                break
        else:
            groups.append((summary, [state]))
    if len(groups) == 1:
        return groups[0][0]
    return "<br>".join(f"**{'、'.join(states)}** {text}" for text, states in groups)


def report(data):
    cases = {r["state"]: r for r in data if r["lang"] == "zh" and r["width"] == 1454}
    matrix = [cases[key]["tabs"] for key in ["empty", "single", "mixed", "locked"]]
    print("""# 文件菜单与功能区实测清单

第 324 批。示例为 macOS Chrome 的订单流程模板，简体中文，1454 × 902。四种选择依次为空选、单个图形、图形加连线、单个锁定图形。✓ 表示控件可用，— 表示禁用。启用只说明可触发，执行结果仍按[验收计划](ACCEPTANCE.md)逐条检查。图标列记录是否有 SVG，分体按钮的主区与箭头分别列出。

子项按实际展开顺序记录，／ 为菜单分隔线，→ 为二级分支。系统字体、色板等超过 30 项的列表只展示首尾。完整控件、提示、禁用状态与各语言的顺序可用 `EM_INVENTORY=/tmp/ribbon.json node scripts/smoke/ribbon-inventory.mjs` 采集，再运行 `python3 scripts/ref/ribbon_inventory.py /tmp/ribbon.json` 重建本表。功能名称和参考编号见[离线功能表](OFFLINE_FEATURES.md)。

本轮发现并修复全锁定时开始页仍可剪切、复制的问题。其余可见差异包括锁定时仍有部分文字和样式入口允许打开，受保护的修改会被引擎跳过。未将所有图标、快捷键和弹出内容等同于参考软件。
""")
    names = dict(fileMenu="文件", home="开始", insert="插入", design="设计",
                 view="视图", symbols="符号", advanced="高级", ai="AI")
    for tab, name in names.items():
        print(f"## {name}\n")
        print("| 序 | 控件 | 图标 | 空选 | 单选 | 混选 | 锁定 | 下拉与子项 |")
        print("|---:|---|:---:|:---:|:---:|:---:|:---:|---|")
        assert len({len(case[tab]) for case in matrix}) == 1
        for i, rows in enumerate(zip(*(case[tab] for case in matrix)), 1):
            labels = " / ".join(dict.fromkeys(escaped(row["label"]) for row in rows))
            icon = "有" if rows[0]["icon"] else "—"
            states = " | ".join("—" if row["disabled"] else "✓" for row in rows)
            print(f"| {i} | {labels} | {icon} | {states} | {describe(rows)} |")
        if tab != "ai":
            print()


if __name__ == "__main__":
    report(json.loads(Path(sys.argv[1]).read_text(encoding="utf-8")))
