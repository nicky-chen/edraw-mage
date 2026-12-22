import { describe, it, expect } from "vitest";
import JSZip from "jszip";
import { encodeEmf } from "./emf";
import { officePackage, visioPackage, readTableSheet } from "./officePackage";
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

it("Visio 保留页名、纸张英寸尺寸和各自的图片关系", async () => {
  const book = visioPackage();
  book.add('A<"&', new Uint8Array([1]), 72, 144);
  book.add("B", new Uint8Array([2]), 216, 72);
  const zip = await JSZip.loadAsync(await book.finish());
  const pages = await read(zip, "visio/pages/pages.xml");
  expect(pages.querySelector("Page")?.getAttribute("Name")).toBe('A<"&');
  expect(Array.from(pages.querySelectorAll('[N="PageWidth"]'), (n) => n.getAttribute("V"))).toEqual(
    ["1", "3"],
  );
  const list = await read(zip, "visio/pages/_rels/pages.xml.rels");
  for (const n of [1, 2]) {
    expect(list.querySelector('[Id="rId' + n + '"]')?.getAttribute("Target")).toBe(
      "page" + n + ".xml",
    );
    const links = await read(zip, "visio/pages/_rels/page" + n + ".xml.rels");
    expect(links.querySelector("Relationship")?.getAttribute("Target")).toBe(
      "../media/page" + n + ".png",
    );
    expect(await zip.file("visio/media/page" + n + ".png")!.async("uint8array")).toEqual(
      new Uint8Array([n]),
    );
  }
});
it("EMF 保留纸张尺寸，像素按白底、从下到上 BGRX 存储", () => {
  const data = new Uint8ClampedArray([1, 2, 3, 255, 0, 0, 0, 128, 0, 0, 0, 0, 255, 0, 0, 255]);
  const bytes = encodeEmf({ width: 2, height: 2, data }, { width: 72, height: 72 });
  const at = (offset: number) => new DataView(bytes.buffer).getUint32(offset, true);
  expect(at(32)).toBe(2540);
  expect(at(48)).toBe(bytes.length);
  expect(at(52)).toBe(3);
  expect(at(108)).toBe(81);
  expect(at(108 + at(112))).toBe(14);
  expect(Array.from(bytes.slice(228, -20))).toEqual([
    255, 255, 255, 0, 0, 0, 255, 0, 3, 2, 1, 0, 127, 127, 127, 0,
  ]);
});

it("表格工作表按原地址读取空格、共享文本和数字，拒绝公式、重复或越界地址", async () => {
  const sheet = async (cells: string) => {
    const zip = new JSZip();
    zip.file("xl/sharedStrings.xml", "<sst><si><t>001</t></si></sst>");
    zip.file(
      "xl/worksheets/sheet1.xml",
      "<worksheet><sheetData>" + cells + "</sheetData></worksheet>",
    );
    return readTableSheet(await zip.generateAsync({ type: "arraybuffer" }));
  };
  expect(await sheet('<c r="B2" t="s"><v>0</v></c><c r="C1"><v>12</v></c>')).toEqual([
    ["", "", "12"],
    ["", "001", ""],
  ]);
  for (const bad of [
    '<c r="A1"><f>1+2</f><v>3</v></c>',
    '<c r="A1"/><c r="A1"/>',
    '<c r="U1"/>',
    '<c r="A21"/>',
    '<c r="A2" t="s"><v>9</v></c>',
  ])
    await expect(sheet(bad)).rejects.toThrow();
  const book = officePackage("xlsx", ["003", "heading"]);
  book.addTable("data", [['a,"\t\nb', "=1+2"]], [], 1);
  expect(await readTableSheet((await book.finish()).buffer)).toEqual([
    ["003", "heading"],
    ['a,"\t\nb', "=1+2"],
  ]);
});
