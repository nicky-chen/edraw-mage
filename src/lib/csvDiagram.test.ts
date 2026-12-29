import { describe, expect, it } from "vitest";

import { defaultMapping, parseCsv, toMermaid } from "./csvDiagram";

describe("CSV 转图", () => {
  it("逗号与制表符都认，引号里的逗号与换行不拆，读不出回 null", () => {
    expect(parseCsv('名称,数量\n"甲, 乙",1\n')).toEqual([
      ["名称", "数量"],
      ["甲, 乙", "1"],
    ]);
    expect(parseCsv("名称\t数量\n甲\t1\n")).toEqual([
      ["名称", "数量"],
      ["甲", "1"],
    ]);
    expect(parseCsv("a,b")).toBeNull();
    expect(parseCsv('"没闭合,1\n2,3')).toBeNull();
  });

  it("两列默认是起点 → 终点的流程图，名字转义与引擎同一口径", () => {
    const rows = parseCsv('起点,终点\n"甲 #1",乙\n乙,"丙 ""引号"""\n')!;
    const mapping = { ...defaultMapping(rows), kind: "flowchart" as const };
    expect(toMermaid(rows, mapping)).toBe(
      [
        "flowchart LR",
        '  n0("甲 #35;1")',
        '  n1("乙")',
        '  n2("丙 #quot;引号#quot;")',
        "  n0 --> n1",
        "  n1 --> n2",
      ].join("\n"),
    );
    // 一条关系都没有：不生成
    expect(toMermaid([["起点", "终点"]], mapping)).toBeNull();
  });

  it("三列默认是编号 / 名称 / 父节点的思维导图，多个根用汇总根收拢", () => {
    const rows = parseCsv("编号,名称,父\n1,甲,\n2,乙,1\n3,丙,1\n")!;
    const mapping = defaultMapping(rows);
    expect(mapping.kind).toBe("mindmap");
    expect(mapping.header).toBe(true);
    expect(toMermaid(rows, mapping)).toBe(
      ["mindmap", '  n0("甲")', '    n1("乙")', '    n2("丙")'].join("\n"),
    );
    // 两个根：表头「名称」当汇总根；互为父子的环也不会绕死
    const forest = parseCsv("编号,名称,父\n1,甲,\n2,乙,\n")!;
    expect(toMermaid(forest, defaultMapping(forest))).toBe(
      ["mindmap", '  n0("名称")', '    n1("甲")', '    n2("乙")'].join("\n"),
    );
    const cycle = parseCsv("编号,名称,父\n1,甲,2\n2,乙,1\n")!;
    expect(toMermaid(cycle, defaultMapping(cycle))).toBe(
      ["mindmap", '  n0("名称")', '    n1("甲")', '      n2("乙")'].join("\n"),
    );
  });

  it("没有表头时第一行就是数据", () => {
    const rows = parseCsv("1,甲,2\n2,乙,\n")!;
    const mapping = defaultMapping(rows);
    expect(mapping.header).toBe(false);
    expect(toMermaid(rows, mapping)).toBe(["mindmap", '  n0("乙")', '    n1("甲")'].join("\n"));
  });
});
