import { createFileSink, fileStem } from "@/lib/export";
import { delimitedData } from "@/lib/shapeData";
import { readTableText } from "./parseCardRows";

export interface TableSource {
  name: string;
  names: string[];
  date1904?: boolean;
  read: (index: number) => Promise<string[][]>;
}

interface TableLimits {
  rows: number;
  cols: number;
  allowText?: boolean;
}

function checked(values: string[][] | null) {
  if (!values || new TextEncoder().encode(values.flat().join("")).length > 1024 * 1024)
    throw Error("table");
  return values;
}

async function openTableFile(
  file: File,
  limits: TableLimits = { rows: 20, cols: 20 },
): Promise<TableSource> {
  const plain = limits.allowText && /\.txt$/i.test(file.name);
  if (file.size > 5 * 1024 * 1024 || (!plain && !/\.(csv|tsv|xlsx)$/i.test(file.name)))
    throw Error("table");
  const bytes = await file.arrayBuffer();
  const name = file.name;
  if (/\.xlsx$/i.test(name)) {
    const book = await (await import("@/lib/officePackage")).openTableBook(bytes, limits);
    return {
      name,
      names: book.names,
      date1904: book.date1904,
      read: async (index) => checked(await book.read(index)),
    };
  }
  const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  const tab = /\.tsv$/i.test(name) || (plain && text.split(/[\r\n]/, 1)[0].includes("\t"));
  return {
    name,
    names: [],
    read: async () => checked(readTableText(text, tab ? "\t" : ",", limits)),
  };
}

/** 多表先交给界面选择。只解析用户选中的工作表，失败后可换表再读。 */
export async function readTableFile(
  file: File | TableSource,
  index: number,
  limits: TableLimits = { rows: 20, cols: 20 },
): Promise<{ book: TableSource } | { name: string; values: string[][]; date1904?: boolean }> {
  const existing = "names" in file;
  const source = existing ? file : await openTableFile(file, limits);
  if (!existing && source.names.length > 1) return { book: source };
  const values = await source.read(index);
  const name = source.names.length > 1 ? source.name + " · " + source.names[index] : source.name;
  return { values, name, date1904: source.date1904 };
}

export async function saveTableFile(
  extension: "xlsx" | "csv",
  values: string[][],
  title: string,
  label: string,
) {
  let data: Uint8Array<ArrayBuffer>;
  if (extension === "xlsx") {
    if (values.some((row) => row.some((value) => value.length > 32767))) throw Error("xlsx");
    const { officePackage } = await import("@/lib/officePackage");
    const file = officePackage("xlsx", values[0]);
    file.addTable(label, values.slice(1), [], 1);
    data = await file.finish();
  } else data = delimitedData(values, ",");
  return createFileSink({ untitled: label, filterName: (ext) => ext.toUpperCase() }).open({
    stem: fileStem(title, label) + "-" + label,
    number: null,
    extension,
    data,
  });
}
