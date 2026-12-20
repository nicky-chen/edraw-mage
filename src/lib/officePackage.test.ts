import { describe, it, expect } from "vitest";
import JSZip from "jszip";
import { officePackage } from "./officePackage";
import type { PagePreview } from "./types/bindings/PagePreview";

const read = async (zip: JSZip, path: string) => {
  const text = await zip.file(path)!.async("string");
  const doc = new DOMParser().parseFromString(text, "application/xml");
  expect(doc.querySelector("parsererror")).toBeNull();
  return doc;
};

describe("离线文档导出", () => {
  it("工作表名称按格式要求清理和去重，公式前缀保留为用户文字", async () => {
    const book = officePackage("xlsx", ["ID", "Text"]);
    const page = { items: [{ shape_number: 123, raw_text: '=1+2<&>"\n😀' }] } as PagePreview;
    for (const name of ["A/B", "a:b", "History", "[]", "x".repeat(30) + "😀"]) {
      book.add(name, new Uint8Array([1]), 80, 100, page);
    }
    const zip = await JSZip.loadAsync(await book.finish());
    const workbook = await read(zip, "xl/workbook.xml");
    const names = Array.from(workbook.getElementsByTagName("sheet"), (s) => s.getAttribute("name"));
    expect(names).toEqual(["A B", "a b (2)", "History (2)", "Sheet", "x".repeat(30)]);
    const data = await read(zip, "xl/worksheets/sheet1.xml");
    expect(data.querySelector("f")).toBeNull();
    expect(data.querySelector('[r="B2"]')?.textContent).toBe(page.items[0].raw_text);
    expect(data.querySelector('[r="B2"]')?.getAttribute("t")).toBe("inlineStr");
  });
  it("Word 分页、页名转义和不同图片引用", async () => {
    const book = officePackage("docx", []);
    book.add('A<"&', new Uint8Array([1]), 100, 50);
    book.add("B", new Uint8Array([2]), 50, 100);
    const zip = await JSZip.loadAsync(await book.finish());
    const doc = await read(zip, "word/document.xml");
    expect(doc.getElementsByTagName("w:pageBreakBefore")).toHaveLength(1);
    expect(doc.getElementsByTagName("wp:docPr")[0].getAttribute("descr")).toBe('A<"&');
    expect(
      Array.from(doc.getElementsByTagName("a:blip"), (b) => b.getAttribute("r:embed")),
    ).toEqual(["rId1", "rId2"]);
  });
});
