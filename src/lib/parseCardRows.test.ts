import { it, expect } from "vitest";
import { cardSheetText, readCards, readTableText } from "./parseCardRows";
it("读入带引号、换行、空字段与中文标题的表格", () => {
  expect(readCards('\uFEFF部门,姓名,备注\r\n技术部,"A, B","上行\n""下行"""\r\n销售部,丙,')).toEqual(
    {
      headers: ["部门", "姓名", "备注"],
      rows: [
        ["技术部", "A, B", '上行\n"下行"'],
        ["销售部", "丙", ""],
      ],
    },
  );
  expect(readCards("部门\t姓名\n技术部\tA, B\n")?.rows).toEqual([["技术部", "A, B"]]);
});
it("拒绝单列、重名表头、缺列与未闭合的引号", () => {
  for (const data of ["姓名\n甲", "姓名,姓名\n甲,甲", "部门,姓名\n技术部", '部门,姓名\n技术部,"甲'])
    expect(readCards(data)).toBeNull();
});

it("表格导入不猜测标题，保留空行、单列、引号与换行", () => {
  expect(readTableText('\uFEFF"001\tA","a,""b""\r\nc"\r\n\r\n2,\r\n', ",")).toEqual([
    ["001\tA", 'a,"b"\nc'],
    ["", ""],
    ["2", ""],
  ]);
  expect(readTableText("001", ",")).toEqual([["001"]]);
  expect(readTableText("x\tx\ny\tz", "\t")).toEqual([
    ["x", "x"],
    ["y", "z"],
  ]);
  for (const bad of ['"broken\n', '"a"b', ",".repeat(20), "x\n".repeat(21)])
    expect(readTableText(bad, ",")).toBeNull();
});

it("工作表转为可编辑映射文本，保留匹配值、引号和空值", () => {
  const rows = [
    ["001", 'a,\t\n"b"', ""],
    ["+A", "=文本", "-3"],
  ];
  const headers = ["姓名", "描述", "其他"];
  expect(readCards(cardSheetText([headers, ...rows]))).toEqual({ headers, rows });
  expect(() =>
    cardSheetText([
      ["标题", "标题"],
      ["甲", "乙"],
    ]),
  ).toThrow();
});
