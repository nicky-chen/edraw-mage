import { expect, it } from "vitest";
import { mapValues, parseMapRows, regions } from "./mapRows";
it("地区名称、代码与三语导出表可回读，空白与零保持区分", () => {
  for (const index of [0, 1, 2])
    expect(Object.keys(parseMapRows(regions.map((r) => [r.names[index], "1"])) ?? {})).toHaveLength(
      34,
    );
  const rows = parseMapRows([
    ["地区", "数值"],
    ["浙江", "0"],
    ["CN-GD", ""],
    ["Sichuan", "-3.5e2"],
  ]);
  expect(mapValues(rows!)).toEqual([
    ["cn_zj", 0],
    ["cn_sc", -350],
  ]);
});
it("拒绝地区重复、未知行、空数据和非法数值", () => {
  for (const rows of [
    [
      ["浙江", "3"],
      ["浙江省", "2"],
    ],
    [["A", "1"]],
    [["广东", ""]],
    [["广东", "0x3"]],
    [["广东", "1e400"]],
    [["广东", "2", "3"]],
  ])
    expect(parseMapRows(rows)).toBeNull();
});
