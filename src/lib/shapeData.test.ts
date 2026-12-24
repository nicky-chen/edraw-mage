import { describe, it, expect } from "vitest";
import type { PagePreview } from "./types/bindings/PagePreview";
import type { RenderItem } from "./types/bindings/RenderItem";
import {
  listChoices,
  nextName,
  kinds,
  propertyKind,
  property,
  propertyValue,
  propertyTable,
  ruleFields,
  delimitedData,
  type DataScope,
} from "./shapeData";
import { groupStatistics } from "./shapeStats";
import { officePackage, readPropertyTemplate } from "./officePackage";
import JSZip from "jszip";

const label = (v: string) => v;
describe("形状属性", () => {
  it("条件字段取选中且可改样式图形的交集",()=>{
    const items = [
      {id:"a",kind:"shape",properties:[property("load"),property("host")]},
      {id:"b",kind:"shape",properties:[property("load")]},
      {id:"c",kind:"shape",locked:true},
      {id:"d",kind:"shape",protection:{group_fill:true}},
      {id:"e",kind:"shape"},
    ] as RenderItem[];
    expect(ruleFields(items,["a","b","c","d"]).names).toEqual(["load"]);
    expect(ruleFields(items,["a","e"]).names).toEqual([]);
  });
  it("列表兼容两种分号，数字只在显示时格式化", () => {
    expect(listChoices(" 大 ;  中； 小； ")).toEqual(["大", "中", "小"]);
    const field = { ...property("rate", "number"), value: "0.125", decimals: 2 };
    expect(propertyValue({ ...field, format: "percent" }, label, "en")).toBe("12.50%");
    expect(propertyValue({ ...field, format: "currency", unit: "$" }, label, "en")).toBe("$0.13");
    expect(field.value).toBe("0.125");
  });
  it("范围和分组合并按页计算，空属性跳过，不同属性保留原顺序", () => {
    const field = { ...property("cost"), value: "12" };
    const item = { id: "a", shape_number: 3, properties: [field] } as RenderItem;
    const pages = [
      {
        index: 0,
        id: "x",
        name: "X",
        items: [item, { ...item, id: "b", shape_number: 4 }, { id: "c" }],
      },
      {
        index: 1,
        id: "y",
        name: "Y",
        items: [item, { ...item, id: "d", properties: [{ ...field, name: "size" }] }],
      },
    ] as PagePreview[];
    const table = (scope: DataScope, merge = false) =>
      propertyTable(pages, "x", ["b"], scope, merge, label, (f) => f.value);
    expect(table("selected").rows.map((r) => r.cells)).toEqual([["X", "4", "", "12"]]);
    expect(table("page").rows).toHaveLength(2);
    expect(table("document", true).headers).toEqual([
      "pageName",
      "count",
      "caption",
      "cost",
      "size",
    ]);
    expect(table("document", true).rows.map((r) => r.cells)).toEqual([
      ["X", "2", "", "12", ""],
      ["Y", "1", "", "12", ""],
      ["Y", "1", "", "", "12"],
    ]);
  });
  it("分隔文件处理换行、双引号和公式前缀", () => {
    const bytes = delimitedData([["=1+2", "-5", 'A,"B"\nC']], ",");
    expect(Array.from(bytes.subarray(0, 3))).toEqual([239, 187, 191]);
    expect(new TextDecoder().decode(bytes)).toBe(`"'=1+2","-5","A,""B""\nC"\r\n`);
  });
  it("自选表头行支持超过 26 列，带图表格使用行内字符串与独立图片", async () => {
    const headers = Array.from({ length: 28 }, (_, i) => String(i));
    const book = officePackage("xlsx", headers);
    book.addTable("test", [headers.map(() => "=1<&")], [new Uint8Array([1])], 4);
    const zip = await JSZip.loadAsync(await book.finish());
    const sheet = await zip.file("xl/worksheets/sheet1.xml")!.async("string");
    const doc = new DOMParser().parseFromString(sheet, "application/xml");
    expect(doc.querySelector("parsererror,f")).toBeNull();
    expect(doc.querySelector('[r="AA5"]')?.textContent).toBe("=1<&");
    expect(doc.querySelector("autoFilter")?.getAttribute("ref")).toBe("A4:AB5");
    expect(await zip.file("xl/drawings/drawing1.xml")!.async("string")).toContain(
      "<xdr:row>4</xdr:row>",
    );
  });
});

describe("属性窗口与统计", () => {
  it("十种选项映射可以还原，大小写不会改写原文，序号复用空缺", () => {
    for (const kind of kinds) expect(propertyKind(property("x", kind))).toBe(kind);
    const f = { ...property("x1"), value: "Mix", uppercase: true };
    expect(propertyValue(f, label, "en")).toBe("MIX");
    expect(f.value).toBe("Mix");
    expect(nextName([f, property("X3")], "X")).toBe("X2");
  });
  it("不同自绘路径不会合并成同一张缩略图", () => {
    const rows = groupStatistics([
      { kind: "shape", path: "M0 0L10 10" },
      { kind: "shape", path: "M10 0L0 10" },
      { kind: "shape", path: "M0 0L10 10" },
    ] as RenderItem[]);
    expect(rows[0].rows.map((row) => row.n)).toEqual([2, 1]);
  });
  it("按符号合并数量，不按坐标或尺寸拆分", () => {
    const rows = groupStatistics([
      { kind: "shape", shape: "rectangle", width: 8 },
      { kind: "shape", shape: "rectangle", width: 15 },
      { kind: "text" },
    ] as RenderItem[]);
    expect(rows.map((r) => r.count)).toEqual([2, 0, 1]);
    expect(rows[0].rows[0].n).toBe(2);
  });
  it("按指定表头映射列，读取共享字符串并拒绝无表头模板", async () => {
    const zip = new JSZip();
    zip.file("xl/sharedStrings.xml", "<sst><si><t>cost</t></si></sst>");
    zip.file(
      "xl/worksheets/sheet1.xml",
      '<worksheet><sheetData><row><c r="A1" t="inlineStr"><is><t>Title</t></is></c></row><row><c t="s" r="A2"><v>0</v></c><c r="B2"><f>2+2</f><v>4</v></c></row></sheetData></worksheet>',
    );
    const bytes = await zip.generateAsync({ type: "arraybuffer" });
    const table = await readPropertyTemplate(bytes, 2, ["title", "cost"], [["A", "12"]]);
    expect(table).toEqual({
      headers: ["cost", "title"],
      values: [["12", "A"]],
      prefix: [["Title"]],
    });
    await expect(readPropertyTemplate(bytes, 3, [], [])).rejects.toThrow();
  });
});
