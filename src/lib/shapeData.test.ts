import { describe, it, expect } from "vitest";
import type { PagePreview } from "./types/bindings/PagePreview";
import type { RenderItem } from "./types/bindings/RenderItem";
import {
  listChoices,
  property,
  propertyValue,
  propertyTable,
  delimitedData,
  type DataScope,
} from "./shapeData";
import { officePackage } from "./officePackage";
import JSZip from "jszip";

const label = (v: string) => v;
describe("形状属性", () => {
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
