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
    if len(labels) > 30 and "空心菱形" not in labels:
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

第 343 批。示例为 macOS Chrome 的订单流程模板，简体中文，1454 × 902。四种选择依次为空选、单个图形、图形加连线、单个锁定图形。✓ 表示控件可用，— 表示禁用。启用只说明可触发，执行结果仍按[遗留事项](REMAINING.md)逐条检查。图标列记录是否有 SVG，分体按钮的主区与箭头分别列出。

子项按实际展开顺序记录，／ 为菜单分隔线，→ 为二级分支。箭头选择列出全部选项，系统字体、色板等超过 30 项的列表只展示首尾。完整控件、提示、禁用状态与各语言的顺序可用 `EM_INVENTORY=/tmp/ribbon.json node scripts/smoke/ribbon-inventory.mjs` 采集，再运行 `python3 scripts/ref/ribbon_inventory.py /tmp/ribbon.json` 重建本表。功能名称和参考编号见[回归索引](scripts/ref/offline-coverage.tsv)。

第 324 批修复全锁定时仍可剪切、复制的问题。第 325 批按实际可改的属性启用文字、填充、线条和阴影，锁定图形仍可查看当前值。逐项提示、图标、快捷键和参考位置见[菜单差异](RIBBON_COMPARISON.md)，用同一份采集结果运行 `python3 scripts/ref/ribbon_comparison.py /tmp/ribbon.json` 可重建。
""")
    print("## 弹层检查\n")
    print("下表来自同一份简中采集。命中次数按实际加载的可用按钮和输入控件统计，包含滚动后的系统字体和色板，各台机器可能不同。每个可固定菜单依次拖到左上、右上、右下和左下，再点击取消固定。二级分支先用键盘进入和退出，再用指针斜向进入。\n")
    print("| 选择 | 打开菜单 | 控件中心命中 | 斜移进入 | 固定并拖到四角 | 异常 |")
    print("|---|---:|---:|---:|---:|---:|")
    for state, label in zip(["empty", "single", "mixed", "locked"], ["空选", "单选", "混选", "锁定"]):
        case = cases[state]
        print(f"| {label} | {case['opened']} | {case['hits']} | {case['diagonals']} | {case['pins']} | {len(case['issues'])} |")
    print("\n顶部快捷栏另由 `node scripts/smoke/ribbon-quick.mjs` 检查撤销、重做、更多保存选项、导出和帮助。覆盖 36 步历史的折叠、滚动和跳转。\n")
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
