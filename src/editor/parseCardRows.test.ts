import { it, expect } from "vitest";
import { readCards } from "./parseCardRows";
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
