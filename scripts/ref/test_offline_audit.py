"""检验 Qt 索引器和逐行功能对照，无需安装参考软件。"""
import csv
import hashlib
import json
import re
import runpy
import struct
import unittest
from pathlib import Path

audit = runpy.run_path(str(Path(__file__).with_name("offline-audit.py")))
ROOT = Path(__file__).resolve().parents[2]


class RibbonPaths(unittest.TestCase):
    def test_images_use_split_arrow_not_unrelated_icon_entry(self):
        ribbon = runpy.run_path(str(Path(__file__).with_name("ribbon_comparison.py")))
        for parent in ("图片", "图片更多选项"):
            children = [{"label": "图标"}, {"label": "剪切画"}]
            rows = [{"label": "图标"}, {"label": parent, "contents": children}]
            table = ribbon["flatten"]({"insert": rows})
            for i, row in enumerate(children, 1):
                entry = {"id": f"1.3.3.{i+1}", "path": ["菜单栏", "插入", "插图", row["label"]]}
                _, position, actual = ribbon["find"](entry, [table] * 4)
                self.assertEqual(position, f"插入2.{i}")
                self.assertIs(actual, row)
                with self.assertRaises(ValueError):
                    ribbon["find"](entry, [ribbon["flatten"]({"insert": rows[:1]})] * 4)


# 额外面板不属于入口编号，按面板核对回归脚本。
PANELS = {
    "顶栏、文件、主页": "quick-access advanced-cancel home-keyboard home-categories doc-tabs recovery",
    "左右栏": "rail-settings left-materials page-inspector",
    "符号库": "gallery libraries library-files arrange-entries",
    "画布、浮动条": "selection-tools link-click workspaces style-permissions",
    "状态栏": "style-permissions pageSetup page-transfer",
    "主题与设计": "themes personal-themes",
    "表格": "table group-selection",
    "图表": "chart-gallery insert",
    "地图": "data-map insert",
    "时间线、泳道、智能对象": "timeline workspaces smart-shape smart-insert",
    "组织结构、思维导图": "workspaces branch-layout",
    "甘特": "gantt-sheet gantt-axis workspaces",
    "平面图": "floor",
    "绘图与数据": "precision shape-data",
    "高级": "spelling capture protected-project advanced-cancel",
    "文件兼容": "import-nested import-images import-symbols image-export export projects print",
    "放映": "slides slideshow",
    "本机 AI": "ai-entries ai",
}


class FeatureIndex(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        with Path(__file__).with_name("offline-coverage.tsv").open(encoding="utf-8") as source:
            cls.entries = list(csv.DictReader(source, delimiter="\t", quoting=csv.QUOTE_NONE))
        smoke = json.loads((ROOT / "package.json").read_text(encoding="utf-8"))["scripts"]["smoke"]
        cls.registered = set(smoke.split(" && "))

    def check_smoke(self, path):
        self.assertRegex(path, r"^scripts/smoke/[\w-]+\.mjs$")
        self.assertTrue((ROOT / path).is_file(), path)
        self.assertIn("node " + path, self.registered)

    def test_delivery_plan_assigns_each_offline_entry_once(self):
        self.assertEqual([int(r["number"]) for r in self.entries], list(range(1, 176)))
        self.assertEqual([int(r["number"]) for r in self.entries if r["area"] == "排除"], [67, 174, 175])
        self.assertEqual({r["area"] for r in self.entries}, set("B3 B4 C1 C2 D1 E1 E2 E3 排除".split()))

    def test_local_entry_links(self):
        for row in self.entries:
            with self.subTest(row=row["number"]):
                self.assertTrue(row["label"].strip())
                if row["area"] == "排除":
                    continue
                self.assertTrue((ROOT / row["regression"]).is_file(), row["regression"])
                self.assertTrue(row["anchor"].strip())
                self.assertIn(row["anchor"], (ROOT / row["source"]).read_text(encoding="utf-8"))

    def test_offline_entries_have_registered_regressions(self):
        entries = [r for r in self.entries if r["area"] != "排除"]
        self.assertEqual(len(entries), 172)
        for row in entries:
            with self.subTest(row=row["number"]):
                self.assertIn(row["browser"], ("C", "C/W"))
                self.check_smoke(row["smoke"])

    def test_panel_regressions_are_registered(self):
        self.assertEqual(len(PANELS), 18)
        for name, tests in PANELS.items():
            with self.subTest(panel=name):
                self.assertTrue(tests.split())
                for test in tests.split():
                    self.check_smoke(f"scripts/smoke/{test}.mjs")

    def test_remaining_items_and_local_links(self):
        plan = (ROOT / "REMAINING.md").read_text(encoding="utf-8")
        tasks = re.findall(r"^- \[([ x])\] (\w+\.\d+) (.+)$", plan, re.M)
        self.assertCountEqual([task[1] for task in tasks], ["C1.4", "E3.3", "D2.3", "F1.3"])
        for done, key, text in tasks:
            if done == "x":
                self.assertRegex(text, r"\[[^]]+\]\([^)]+\)", key)
        for url in re.findall(r"\]\(([^)]+)\)", plan):
            if not url.startswith(("https://", "http://", "#")):
                self.assertTrue((ROOT / url.split("#", 1)[0]).is_file(), url)

    def test_reference_order_if_available(self):
        local = ROOT / "design/ref/extracted/offline-audit.json"
        if not local.is_file():
            self.skipTest("没有本机提取的参考索引")
        data = json.loads(local.read_text(encoding="utf-8"))
        self.assertEqual(data["version"], "15.1.9")
        identifiers = "\n".join(row["id"] for row in data["functions"])
        self.assertEqual(
            hashlib.sha256(identifiers.encode()).hexdigest(),
            "23fcaab966aa863eddbb8e2a4f68ea65e1692ae01d9f2941744b02ae42b2eb36",
            "功能顺序改变，须重新核对 offline-coverage.tsv 的行号",
        )


class MethodTable(unittest.TestCase):
    def setUp(self):
        self.names = ["Widget", "clicked", "", "index", "apply"]
        self.words = [
            8, 0, 0, 0, 3, 14, 0, 0, 0, 0, 0, 0, 0, 1,
            1, 1, 29, 2, 6,
            4, 1, 32, 2, 10,
            4, 0, 35, 2, 42,
            43, 2, 3, 43, 2, 2, 43,
        ]

    def read(self, words):
        raw = struct.pack(f"<{len(words)}I", *words)
        return audit["qt_methods"](raw, 0, len(raw), self.names)

    def test_preserve_parameter_indexes_overloads_and_empty_labels(self):
        self.assertEqual(self.read(self.words), [
            dict(kind="signal", name="clicked", parameters=["index"]),
            dict(kind="slot", name="apply", parameters=[""]),
            dict(kind="slot", name="apply", parameters=[]),
        ])

    def test_reject_inconsistent_tables(self):
        for n in range(len(self.words)):
            self.assertIsNone(self.read(self.words[:n]))
        for index, value in [(0, 7), (13, 2), (14, 99), (15, 5000), (16, 28), (31, 5)]:
            bad = self.words.copy()
            bad[index] = value
            self.assertIsNone(self.read(bad))

    def test_segment_relative_reference(self):
        blob = bytearray(512)
        struct.pack_into("<I", blob, 0, 0xfeedfacf)
        struct.pack_into("<II", blob, 16, 2, 144)
        struct.pack_into("<II16sQQQQ", blob, 32, 25, 72, b"__TEXT", 4096, 384, 0, 384)
        struct.pack_into("<II16sQQQQ", blob, 104, 25, 72, b"__DATA", 8192, 128, 384, 128)
        struct.pack_into("<36I", blob, 176, *self.words)
        struct.pack_into("<QQ", blob, 384, 8192 + 64, 4096 + 176)
        segments = audit["ui_segments"](blob)
        methods = audit["ui_methods"](blob, segments, 448, self.names)
        self.assertEqual(methods["methods"], self.read(self.words))
        self.assertEqual(audit["ui_methods"](blob, segments, 449, self.names), {})
        self.assertEqual(audit["ui_segments"](blob[:120]), {})


if __name__ == "__main__":
    unittest.main()
