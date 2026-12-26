import JSZip from "jszip";
import type { PagePreview } from "./types/bindings/PagePreview";

const pkg = "http://schemas.openxmlformats.org/package/2006";
const office = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const drawing = "http://schemas.openxmlformats.org/drawingml/2006";
const spreadsheet = "http://schemas.openxmlformats.org/spreadsheetml/2006/main";
const mime = "application/vnd.openxmlformats-officedocument.";
const xml = (s: string) =>
  s
    .replace(/[^\t\n\r\u0020-\ud7ff\ue000-\ufffd\u{10000}-\u{10ffff}]/gu, "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
const rels = (kind: string, targets: string[], base = office) =>
  `<Relationships xmlns="${pkg}/relationships">${targets.map((target, i) => `<Relationship Id="rId${i + 1}" Type="${base}/${kind}" Target="${target}"/>`).join("")}</Relationships>`;
const override = (part: string, type: string) =>
  `<Override PartName="/${part}" ContentType="${mime}${type}+xml"/>`;

function sheetName(name: string, used: Set<string>) {
  const base =
    name
      .replace(/[\\/?*[\]:\p{Cc}]/gu, " ")
      .trim()
      .replace(/^'+|'+$/g, "") || "Sheet";
  for (let i = 1; ; i++) {
    const suffix = i === 1 ? "" : " (" + i + ")";
    const trial = base.slice(0, 31 - suffix.length).replace(/[\ud800-\udbff']+$/u, "") + suffix;
    if (!used.has(trial.toLowerCase())) {
      used.add(trial.toLowerCase());
      return xml(trial);
    }
  }
}

// 只负责 OOXML 封装。整页图像来自同一个 SVG 渲染器，Excel 的表格来自只读渲染列表。
export function officePackage(kind: "docx" | "xlsx", headers: string[], percent = 100) {
  const word = kind === "docx";
  const zip = new JSZip();
  const root = word ? "word/document.xml" : "xl/workbook.xml";
  const used = new Set(["history"]);
  const sections: string[] = [];
  const targets: string[] = [];
  const types = [
    override(root, word ? "wordprocessingml.document.main" : "spreadsheetml.sheet.main"),
  ];
  const add = (
    name: string,
    png: Uint8Array,
    width: number,
    height: number,
    page?: PagePreview,
  ) => {
    const n = sections.length + 1;
    const id = "rId" + n;
    const file = "media/page" + n + ".png";
    zip.file((word ? "word/" : "xl/") + file, png);
    // OOXML 的图像尺寸用 EMU。固定纸型内等比缩放，预留 Word 段落行尾空间。
    const scale = (percent / 100) * Math.min((word ? 720 : 960) / width, (word ? 476 : 720) / height);
    const extent = `cx="${Math.max(1, Math.round(width * scale * 12700))}" cy="${Math.max(1, Math.round(height * scale * 12700))}"`;
    const art = `<a:xfrm><a:off x="0" y="0"/><a:ext ${extent}/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom>`;
    const label = xml(name);
    if (word) {
      targets.push(file);
      sections.push(`<w:p><w:pPr>${n > 1 ? "<w:pageBreakBefore/>" : ""}<w:spacing w:before="0" w:after="0"/><w:jc w:val="center"/></w:pPr>
        <w:r><w:drawing><wp:inline><wp:extent ${extent}/><wp:docPr id="${n}" name="Page ${n}" descr="${label}"/>
        <a:graphic><a:graphicData uri="${drawing}/picture"><pic:pic>
        <pic:nvPicPr><pic:cNvPr id="${n}" name="${label}"/><pic:cNvPicPr/></pic:nvPicPr>
        <pic:blipFill><a:blip r:embed="${id}"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill>
        <pic:spPr>${art}</pic:spPr></pic:pic></a:graphicData></a:graphic>
        </wp:inline></w:drawing></w:r></w:p>`);
      return;
    }
    const sheet = "worksheets/sheet" + n + ".xml";
    const image = "drawings/drawing" + n + ".xml";
    targets.push(sheet);
    types.push(
      override("xl/" + sheet, "spreadsheetml.worksheet"),
      override("xl/" + image, "drawing"),
    );
    sections.push(`<sheet name="${sheetName(name, used)}" sheetId="${n}" r:id="${id}"/>`);
    // 始终按字符串写入用户文本，开头的等号不会变成公式。
    const values = [
      headers,
      ...(page?.items ?? []).map((item) => [String(item.shape_number ?? ""), item.raw_text ?? ""]),
    ];
    const rows = values
      .map(
        (row, i) =>
          `<row r="${i + 1}">${row.map((value, j) => `<c r="${j ? "B" : "A"}${i + 1}" t="inlineStr"><is><t xml:space="preserve">${xml(value.slice(0, 32767))}</t></is></c>`).join("")}</row>`,
      )
      .join("");
    zip.file(
      "xl/" + sheet,
      `<worksheet xmlns="${spreadsheet}" xmlns:r="${office}"><sheetPr><pageSetUpPr fitToPage="1"/></sheetPr><cols><col min="1" max="1" width="18" customWidth="1"/><col min="2" max="2" width="42" customWidth="1"/></cols><sheetData>${rows}</sheetData><pageSetup paperSize="9" orientation="landscape" fitToWidth="1" fitToHeight="1"/><drawing r:id="rId1"/></worksheet>`,
    );
    zip.file("xl/worksheets/_rels/sheet" + n + ".xml.rels", rels("drawing", ["../" + image]));
    zip.file("xl/drawings/_rels/drawing" + n + ".xml.rels", rels("image", ["../" + file]));
    zip.file(
      "xl/" + image,
      `<xdr:wsDr xmlns:xdr="${drawing}/spreadsheetDrawing" xmlns:a="${drawing}/main" xmlns:r="${office}">
      <xdr:oneCellAnchor><xdr:from><xdr:col>3</xdr:col><xdr:colOff>0</xdr:colOff><xdr:row>0</xdr:row><xdr:rowOff>0</xdr:rowOff></xdr:from><xdr:ext ${extent}/>
      <xdr:pic><xdr:nvPicPr><xdr:cNvPr id="1" name="Page ${n}" descr="${label}"/><xdr:cNvPicPr/></xdr:nvPicPr>
      <xdr:blipFill><a:blip r:embed="rId1"/><a:stretch><a:fillRect/></a:stretch></xdr:blipFill>
      <xdr:spPr>${art}</xdr:spPr></xdr:pic><xdr:clientData/></xdr:oneCellAnchor></xdr:wsDr>`,
    );
  };
  const finish = async () => {
    zip.file("_rels/.rels", rels("officeDocument", [root]));
    zip.file(
      "[Content_Types].xml",
      `<Types xmlns="${pkg}/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Default Extension="png" ContentType="image/png"/>${types.join("")}</Types>`,
    );
    zip.file(
      word ? "word/_rels/document.xml.rels" : "xl/_rels/workbook.xml.rels",
      rels(word ? "image" : "worksheet", targets),
    );
    zip.file(
      root,
      word
        ? `<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:wp="${drawing}/wordprocessingDrawing" xmlns:a="${drawing}/main" xmlns:pic="${drawing}/picture" xmlns:r="${office}">
      <w:body>${sections.join("")}<w:sectPr><w:pgSz w:w="16838" w:h="11906" w:orient="landscape"/><w:pgMar w:top="720" w:right="720" w:bottom="720" w:left="720" w:header="0" w:footer="0" w:gutter="0"/></w:sectPr></w:body></w:document>`
        : `<workbook xmlns="${spreadsheet}" xmlns:r="${office}"><sheets>${sections.join("")}</sheets></workbook>`,
    );
    return new Uint8Array(await zip.generateAsync({ type: "arraybuffer", compression: "DEFLATE" }));
  };
  // 属性表以列为单位，图像可选，首行可以预留给标题。
  const addTable = (
    name: string,
    values: string[][],
    images: Uint8Array[],
    start: number,
    titleRows: string[][] = [],
  ) => {
    if (word || sections.length || values.length + start > 1048576 || headers.length > 16384)
      throw new RangeError("xlsx");
    const sheet = "worksheets/sheet1.xml";
    targets.push(sheet);
    types.push(override("xl/" + sheet, "spreadsheetml.worksheet"));
    sections.push(`<sheet name="${sheetName(name, used)}" sheetId="1" r:id="rId1"/>`);
    const col = (n: number): string =>
      n > 0 ? col(Math.floor((n - 1) / 26)) + String.fromCharCode(65 + ((n - 1) % 26)) : "";
    const rows = [...titleRows, headers, ...values]
      .map((row, index) => {
        const i = index - titleRows.length;
        const cells = row
          .map(
            (value, j) =>
              `<c r="${col(j + 1)}${start + i}" t="inlineStr"><is><t xml:space="preserve">${xml(value.slice(0, 32767))}</t></is></c>`,
          )
          .join("");
        return `<row r="${start + i}"${images.length && i > 0 ? ' ht="48" customHeight="1"' : ""}>${cells}</row>`;
      })
      .join("");
    zip.file(
      "xl/" + sheet,
      `<worksheet xmlns="${spreadsheet}" xmlns:r="${office}"><cols><col min="1" max="${headers.length}" width="20" customWidth="1"/></cols><sheetData>${rows}</sheetData><autoFilter ref="A${start}:${col(headers.length)}${start + values.length}"/>${images.length ? '<drawing r:id="rId1"/>' : ""}</worksheet>`,
    );
    if (!images.length) return;
    types.push(override("xl/drawings/drawing1.xml", "drawing"));
    zip.file("xl/worksheets/_rels/sheet1.xml.rels", rels("drawing", ["../drawings/drawing1.xml"]));
    const files = images.map((png, i) => {
      const file = "media/shape" + (i + 1) + ".png";
      zip.file("xl/" + file, png);
      return "../" + file;
    });
    zip.file("xl/drawings/_rels/drawing1.xml.rels", rels("image", files));
    const anchors = images
      .map(
        (
          _,
          i,
        ) => `<xdr:oneCellAnchor><xdr:from><xdr:col>${headers.length - 1}</xdr:col><xdr:colOff>19050</xdr:colOff><xdr:row>${start + i}</xdr:row><xdr:rowOff>19050</xdr:rowOff></xdr:from><xdr:ext cx="914400" cy="571500"/>
      <xdr:pic><xdr:nvPicPr><xdr:cNvPr id="${i + 1}" name="Shape ${i + 1}"/><xdr:cNvPicPr/></xdr:nvPicPr><xdr:blipFill><a:blip r:embed="rId${i + 1}"/><a:stretch><a:fillRect/></a:stretch></xdr:blipFill><xdr:spPr><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></xdr:spPr></xdr:pic><xdr:clientData/></xdr:oneCellAnchor>`,
      )
      .join("");
    zip.file(
      "xl/drawings/drawing1.xml",
      `<xdr:wsDr xmlns:xdr="${drawing}/spreadsheetDrawing" xmlns:a="${drawing}/main" xmlns:r="${office}">${anchors}</xdr:wsDr>`,
    );
  };
  return { add, addTable, finish };
}

// VSDX 按英寸描述页面及图片，图片的关系相对于各自的 pageN.xml。
export function visioPackage() {
  const zip = new JSZip();
  const visio = "http://schemas.microsoft.com/visio/2010/relationships";
  const ns = `xmlns="http://schemas.microsoft.com/office/visio/2012/main" xmlns:r="${office}"`;
  const pages: string[] = [];
  const targets: string[] = [];
  const types: string[] = [];
  const part = (name: string, kind: string, body: string) => {
    zip.file("visio/" + name + ".xml", body);
    types.push(
      `<Override PartName="/visio/${name}.xml" ContentType="application/vnd.ms-visio.${kind}+xml"/>`,
    );
  };
  const cells = (props: Record<string, number>) =>
    Object.entries(props)
      .map(([key, value]) => `<Cell N="${key}" V="${value}"/>`)
      .join("");
  const add = (name: string, png: Uint8Array, width: number, height: number) => {
    const n = pages.length + 1;
    const w = width / 72,
      h = height / 72;
    const file = "page" + n;
    const sheet = cells({ PageWidth: w, PageHeight: h, PageScale: 1, DrawingScale: 1 });
    pages.push(
      `<Page ID="${n - 1}" NameU="Page-${n}" Name="${xml(name)}"><PageSheet>${sheet}</PageSheet><Rel r:id="rId${n}"/></Page>`,
    );
    targets.push(file + ".xml");
    const image = cells({
      PinX: w / 2,
      PinY: h / 2,
      Width: w,
      Height: h,
      LocPinX: w / 2,
      LocPinY: h / 2,
      Angle: 0,
      ImgOffsetX: 0,
      ImgOffsetY: 0,
      ImgWidth: w,
      ImgHeight: h,
      LinePattern: 0,
      FillPattern: 0,
    });
    part(
      "pages/" + file,
      "page",
      `<PageContents ${ns}><Shapes><Shape ID="1" Type="Foreign" Name="Page">${image}<ForeignData ForeignType="Bitmap" CompressionType="PNG"><Rel r:id="rId1"/></ForeignData></Shape></Shapes></PageContents>`,
    );
    zip.file(
      "visio/pages/_rels/" + file + ".xml.rels",
      rels("image", ["../media/" + file + ".png"]),
    );
    zip.file("visio/media/" + file + ".png", png);
  };
  const finish = async () => {
    zip.file("_rels/.rels", rels("document", ["visio/document.xml"], visio));
    part("document", "drawing.main", `<VisioDocument ${ns}><DocumentSettings/></VisioDocument>`);
    zip.file("visio/_rels/document.xml.rels", rels("pages", ["pages/pages.xml"], visio));
    part("pages/pages", "pages", `<Pages ${ns}>${pages.join("")}</Pages>`);
    zip.file("visio/pages/_rels/pages.xml.rels", rels("page", targets, visio));
    zip.file(
      "[Content_Types].xml",
      `<Types xmlns="${pkg}/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Default Extension="png" ContentType="image/png"/>${types.join("")}</Types>`,
    );
    return new Uint8Array(await zip.generateAsync({ type: "arraybuffer", compression: "DEFLATE" }));
  };
  return { add, finish };
}

async function workbook(bytes: ArrayBuffer) {
  if (bytes.byteLength > 5 * 1024 * 1024) throw Error("xlsx");
  const zip = await JSZip.loadAsync(bytes);
  async function read(file: string) {
    const entry = zip.file(file);
    if (!entry) throw Error("xlsx");
    // 解压时限制 XML 大小，避免按文件声明分配内存。
    const xmlText = await new Promise<string>((resolve, reject) => {
      let size = 0;
      const parts: string[] = [];
      const stream = (
        entry as typeof entry & {
          internalStream(type: "string"): JSZip.JSZipStreamHelper<string>;
        }
      ).internalStream("string");
      stream.on("data", (part) => {
        size += part.length;
        if (size > 8 * 1024 * 1024) {
          stream.pause();
          reject(Error("xlsx"));
          return;
        }
        parts.push(part);
      });
      stream.on("error", reject);
      stream.on("end", () => resolve(parts.join("")));
      stream.resume();
    });
    if (xmlText.includes("<!DOCTYPE")) throw Error("xlsx");
    const doc = new DOMParser().parseFromString(xmlText, "application/xml");
    if (doc.querySelector("parsererror")) throw Error("xlsx");
    return doc;
  }
  const sheets: { name: string; file: string }[] = [];
  let date1904 = false;
  let strings = "xl/sharedStrings.xml";
  if (zip.file("xl/workbook.xml")) {
    const book = await read("xl/workbook.xml");
    const epoch = book.getElementsByTagNameNS("*", "workbookPr")[0]?.getAttribute("date1904");
    date1904 = epoch === "1" || epoch === "true";
    const links = await read("xl/_rels/workbook.xml.rels");
    const paths = new Map<string, string>();
    for (const link of links.getElementsByTagNameNS("*", "Relationship")) {
      const type = link.getAttribute("Type")?.split("/").pop();
      if (type !== "worksheet" && type !== "sharedStrings") continue;
      const target = link.getAttribute("Target") ?? "";
      const id = link.getAttribute("Id");
      if (
        !id ||
        link.getAttribute("TargetMode") === "External" ||
        !target ||
        /[\\:?#]/.test(target) ||
        target.startsWith("//")
      )
        throw Error("xlsx");
      // 仅解析当前压缩包内部的工作簿关系，兼容相对位置和以 /xl/ 开头的部件名。
      const file = decodeURIComponent(
        target.startsWith("/") ? target.slice(1) : "xl/" + target.replace(/^\.\//, ""),
      );
      if (
        !file.startsWith("xl/") ||
        file.split("/").some((part) => !part || part === ".." || part === ".") ||
        !file.endsWith(".xml")
      )
        throw Error("xlsx");
      if (type === "sharedStrings") strings = file;
      else {
        if (paths.has(id)) throw Error("xlsx");
        paths.set(id, file);
      }
    }
    for (const node of book.getElementsByTagNameNS("*", "sheet")) {
      if (node.getAttribute("state") && node.getAttribute("state") !== "visible") continue;
      const id =
        node.getAttributeNS(office, "id") ??
        node.getAttributeNS("http://purl.oclc.org/ooxml/officeDocument/relationships", "id");
      const file = id && paths.get(id);
      const name = node.getAttribute("name");
      if (file && name) sheets.push({ name, file });
    }
  } else if (!zip.file("xl/_rels/workbook.xml.rels") && zip.file("xl/worksheets/sheet1.xml")) {
    // 兼容只有 sheet1 的简化文件。
    sheets.push({ name: "sheet1", file: "xl/worksheets/sheet1.xml" });
  }
  if (!sheets.length) throw Error("xlsx");
  let shared: string[] | undefined;
  async function load(index: number) {
    if (!sheets[index]) throw Error("xlsx");
    const sheet = await read(sheets[index].file);
    if (sheet.documentElement.localName !== "worksheet") throw Error("xlsx");
    shared ??= zip.file(strings)
      ? Array.from((await read(strings)).getElementsByTagNameNS("*", "si"), stringValue)
      : [];
    return { sheet, shared };
  }
  return { names: sheets.map((s) => s.name), load, date1904 };
}

// 拼接富文本片段，不把拼音注音和 XML 缩进当作单元格正文。
function stringValue(node: Element) {
  return Array.from(node.getElementsByTagNameNS("*", "t"))
    .filter((t) => t.parentElement === node || t.parentElement?.localName === "r")
    .map((t) => t.textContent)
    .join("");
}

function cellValue(cell: Element, shared: string[]) {
  const type = cell.getAttribute("t");
  if (type === "inlineStr") {
    const inline = cell.getElementsByTagNameNS("*", "is")[0];
    return inline ? stringValue(inline) : "";
  }
  const value = cell.getElementsByTagNameNS("*", "v")[0]?.textContent ?? "";
  if (type !== "s") return value;
  if (!/^\d+$/.test(value) || shared[Number(value)] === undefined) throw Error("xlsx");
  return shared[Number(value)];
}

// 按地址补齐空行和空列，不让格式化文本或公式的缓存结果代替原值。
export async function openTableBook(bytes: ArrayBuffer, limits = { rows: 20, cols: 20 }) {
  const { names, load, date1904 } = await workbook(bytes);
  return {
    names,
    date1904,
    async read(index: number) {
      const { sheet, shared } = await load(index);
      return sheetRows(sheet, shared, limits);
    },
  };
}

function sheetRows(sheet: Document, shared: string[], limits: { rows: number; cols: number }) {
  const rows: string[][] = [];
  let width = 0;
  let characters = 0;
  for (const cell of sheet.getElementsByTagNameNS("*", "c")) {
    const ref = /^([A-Z]{1,3})([1-9][0-9]{0,3})$/.exec(cell.getAttribute("r") ?? "");
    if (!ref || cell.getElementsByTagNameNS("*", "f").length) throw Error("xlsx");
    const index = Number(ref[2]) - 1;
    const col = Array.from(ref[1]).reduce((n, c) => n * 26 + c.charCodeAt(0) - 64, 0) - 1;
    if (index >= limits.rows || col >= limits.cols) throw Error("xlsx");
    const row = (rows[index] ??= []);
    const value = cellValue(cell, shared);
    characters += value.length;
    if (row[col] !== undefined || value.length > 32767 || characters > 1024 * 1024)
      throw Error("xlsx");
    row[col] = value;
    width = Math.max(width, col + 1);
  }
  if (!width) throw Error("xlsx");
  return Array.from({ length: rows.length }, (_, i) =>
    Array.from({ length: width }, (_, j) => rows[i]?.[j] ?? ""),
  );
}

// 只读模板的标题和表头。不继承宏、公式或外部链接。
export async function readPropertyTemplate(
  bytes: ArrayBuffer,
  start: number,
  headers: string[],
  values: string[][],
) {
  if (!Number.isInteger(start) || start < 1 || start > 1000) throw Error("xlsx");
  const { sheet, shared } = await (await workbook(bytes)).load(0);
  const prefix: string[][] = Array.from({ length: start }, () => []);
  for (const cell of sheet.getElementsByTagNameNS("*", "c")) {
    if (cell.getElementsByTagNameNS("*", "f").length) continue;
    const ref = /^([A-Z]{1,3})([0-9]+)$/.exec(cell.getAttribute("r") ?? "");
    if (!ref || !prefix[Number(ref[2]) - 1]) continue;
    const col = Array.from(ref[1]).reduce((v, ch) => v * 26 + ch.charCodeAt(0) - 64, 0) - 1;
    if (col > 1023) throw Error("xlsx");
    prefix[Number(ref[2]) - 1][col] = cellValue(cell, shared);
  }
  const names = Array.from(prefix.pop()!, (v) => v?.trim() ?? "");
  if (!names.some(Boolean)) throw Error("xlsx");
  const used = new Set<number>();
  const order = names.map((name) => {
    const i = headers.findIndex((key, index) => name === key && !used.has(index));
    if (i !== -1) used.add(i);
    return i;
  });
  headers.forEach((key, i) => {
    if (!used.has(i)) {
      names.push(key);
      order.push(i);
    }
  });
  return { headers: names, values: values.map((row) => order.map((i) => row[i] ?? "")), prefix };
}
