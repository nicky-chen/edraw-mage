import { it, expect } from "vitest";
import {
  buildMapping,
  invalidKey,
  restoreColumns,
  mappingKey,
  readMapping,
  saveMapping,
} from "./tableMapping";

const saved = buildMapping("file.csv", ["负责人", "ID", "忽略", "价格"], 1, "编号", [
  { mode: "title", name: "负责人" },
  { mode: "attribute", name: "ID" },
  { mode: "skip", name: "忽略" },
  { mode: "attribute", name: " 成本 " },
]);

it("按列名找回键和映射，不把新增列映射到旧字段", () => {
  const restored = restoreColumns(saved, ["新列", "价格", "负责人", "ID"]);
  expect(restored).toEqual({
    key: 3,
    missing: [],
    columns: [
      { mode: "skip", name: "新列" },
      { mode: "attribute", name: "成本" },
      { mode: "title", name: "负责人" },
      { mode: "skip", name: "ID" },
    ],
  });
  expect(restoreColumns(saved, ["价格", "负责人"]).missing).toEqual(["ID"]);
  expect(restoreColumns(saved, ["ID"]).missing).toEqual(["负责人", "价格"]);
});

it("拒绝空键和两端空白不同的重复键", () => {
  expect(invalidKey([["A"], [" A "]], 0)).toBe(true);
  expect(invalidKey([[" "]], 0)).toBe(true);
  expect(
    invalidKey(
      [
        ["B", "A"],
        ["B", "C"],
      ],
      1,
    ),
  ).toBe(false);
});

it("映射只在原文档原页面回显，损坏或忘记时回到未绑定", () => {
  const key = mappingKey("doc", "page");
  saveMapping(key, saved);
  expect(readMapping(key)).toEqual(saved);
  expect(readMapping(mappingKey("doc", "page2"))).toBeNull();
  expect(readMapping(mappingKey("other", "page"))).toBeNull();
  saveMapping(key, { ...saved, fields: [...saved.fields, ...saved.fields] });
  expect(readMapping(key)).toBeNull();
  saveMapping(key, null);
  expect(readMapping(key)).toBeNull();
});
