"""检验 Qt 索引器和逐行功能对照，无需安装参考软件。"""
import hashlib
import json
import re
import runpy
import struct
import unittest
from pathlib import Path

audit = runpy.run_path(str(Path(__file__).with_name("offline-audit.py")))
ROOT = Path(__file__).resolve().parents[2]


class FeatureIndex(unittest.TestCase):
    def test_local_entry_links(self):
        rows = (ROOT / "OFFLINE_FEATURES.md").read_text(encoding="utf-8").splitlines()
        numbers, excluded = [], []
        for row in rows:
            if not re.match(r"^\| \d+ ", row):
                continue
            number, _, implementation, anchor, regression = row[2:-2].split(" | ")
            numbers.append(int(number))
            if implementation == "联网排除":
                excluded.append(int(number))
                continue
            with self.subTest(row=number):
                source, test = [
                    ROOT / re.fullmatch(r"\[.+?\]\(([^)]+)\)", cell).group(1)
                    for cell in (implementation, regression)
                ]
                self.assertTrue(test.is_file(), test)
                self.assertRegex(anchor, r"^`.+`$")
                self.assertTrue(anchor[1:-1] in source.read_text(encoding="utf-8"), anchor)
        self.assertEqual(numbers, list(range(1, 176)))
        self.assertEqual(excluded, [67, 174, 175])

    def test_offline_results_preserve_order_names_and_runnable_evidence(self):
        index = (ROOT / "OFFLINE_FEATURES.md").read_text(encoding="utf-8")
        expected = [(number, label) for number, label in re.findall(
            r"^\| (\d+) \| (.*?) \|", index, re.M
        ) if number not in {"67", "174", "175"}]
        smoke = json.loads((ROOT / "package.json").read_text(encoding="utf-8"))["scripts"]["smoke"]
        results = []
        for row in (ROOT / "OFFLINE_RESULTS.md").read_text(encoding="utf-8").splitlines():
            if not re.match(r"^\| \d+ ", row):
                continue
            number, name, platform, target, action, goal, observed, evidence, defect = row[2:-2].split(" | ")
            results.append((number, name))
            with self.subTest(row=number):
                self.assertIn(platform, ("C", "C/W"))
                for field in (target, action, goal, observed):
                    self.assertNotIn(field.strip(), ("", "—", "待验", "通过"))
                self.assertRegex(defect, r"^(—|\d+-\d+)$")
                link = re.fullmatch(r"\[([\w-]+)\]\((scripts/smoke/\1\.mjs)\)", evidence)
                self.assertIsNotNone(link, evidence)
                self.assertTrue((ROOT / link[2]).is_file())
                self.assertIn("node " + link[2], smoke)
        self.assertEqual(results, expected)
        self.assertEqual(len(results), 172)

    def test_panel_results_follow_the_audit_and_link_registered_regressions(self):
        report = (ROOT / "OFFLINE_AUDIT.md").read_text(encoding="utf-8")
        scope = report.split("## 交叉核对与二级缺口", 1)[1].split("## 地图源码", 1)[0]
        expected = re.findall(r"^\| (.+?)，[^|]+ \|", scope, re.M)
        self.assertEqual(len(expected), 18)
        smoke = json.loads((ROOT / "package.json").read_text(encoding="utf-8"))["scripts"]["smoke"]
        registered = set(smoke.split(" && "))
        rows = report.split('<a id="panel-results"></a>', 1)[1].split("\n## ", 2)[1]
        results = []
        for row in rows.split("|---|---|---|---|", 1)[1].splitlines():
            if not row.startswith("| "):
                continue
            name, action, edge, links = row[2:-2].split(" | ")
            results.append(name)
            with self.subTest(panel=name):
                for field in (action, edge):
                    self.assertNotIn(field.strip(), ("", "—", "待验", "通过"))
                for link in links.split("、"):
                    match = re.fullmatch(r"\[([\w-]+)\]\((scripts/smoke/\1\.mjs)\)", link)
                    self.assertIsNotNone(match, link)
                    self.assertTrue((ROOT / match[2]).is_file(), match[2])
                    self.assertTrue("node " + match[2] in registered, match[2])
        self.assertEqual(results, expected)

    def test_delivery_plan_tracks_original_scope_and_evidence(self):
        plan = (ROOT / "ACCEPTANCE.md").read_text(encoding="utf-8")
        record = (ROOT / "IMPLEMENTATION.md").read_text(encoding="utf-8")
        index = record.split("## 逐项验收索引", 1)[1].split("## ", 1)[0]
        states = {key: done for done, key in re.findall(r"^- \[([ x])\] (\w+)\s", index, re.M)}
        expected = set("C1 B4 B2a B3 D1 E1 E2 E3 C2 D2 F1".split())
        sections = re.findall(r"^### (\w+) [^\n]+\n(.*?)(?=^##|\Z)", plan, re.M | re.S)
        self.assertCountEqual([key for key, _ in sections], expected)
        for key, section in sections:
            tasks = re.findall(r"^- \[([ x])\] (\w+)\.(\d+) (.+)$", section, re.M)
            self.assertGreaterEqual(len(tasks), 3, key)
            self.assertEqual(len(tasks), section.count("- ["), key)
            for order, (done, owner, number, text) in enumerate(tasks, 1):
                self.assertEqual((owner, int(number)), (key, order))
                if done == "x":
                    evidence = re.search(r"第 (\d+) 批$", text)
                    self.assertIsNotNone(evidence, text)
                    self.assertIn("## 第 " + evidence[1] + " 批", record)
            self.assertEqual(states[key] == "x", all(t[0] == "x" for t in tasks), key)

    def test_delivery_plan_assigns_each_offline_entry_once(self):
        plan = (ROOT / "ACCEPTANCE.md").read_text(encoding="utf-8").split("## 入口分工", 1)[1]
        owners = {}
        for owner, ranges in re.findall(r"^\| (\w+) \| ([0-9,-]+) \|", plan, re.M):
            self.assertIn(owner, "B3 B4 C1 C2 D1 E1 E2 E3 排除".split())
            for part in ranges.split(","):
                first, _, last = part.partition("-")
                self.assertLessEqual(int(first), int(last or first))
                for number in range(int(first), int(last or first) + 1):
                    self.assertNotIn(number, owners)
                    owners[number] = owner
        self.assertEqual(sorted(owners), list(range(1, 176)))
        self.assertEqual(sorted(i for i, owner in owners.items() if owner == "排除"), [67, 174, 175])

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
            "功能顺序改变，须重新核对 OFFLINE_FEATURES.md 的行号",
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
