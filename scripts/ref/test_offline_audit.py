"""用合成数据检验 Qt 界面索引，无需安装参考软件。"""
import runpy
import struct
import unittest
from pathlib import Path

audit = runpy.run_path(str(Path(__file__).with_name("offline-audit.py")))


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
