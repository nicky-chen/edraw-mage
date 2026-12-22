import { createFileSink, fileStem } from "@/lib/export";
import { delimitedData } from "@/lib/shapeData";
import { readTableText } from "./parseCardRows";

export async function readTableFile(file: File, limits = { rows: 20, cols: 20 }) {
  if (file.size > 5 * 1024 * 1024 || !/\.(csv|tsv|xlsx)$/i.test(file.name)) throw Error("table");
  const bytes = await file.arrayBuffer();
  const values = /\.xlsx$/i.test(file.name)
    ? await (await import("@/lib/officePackage")).readTableSheet(bytes, limits)
    : readTableText(
        new TextDecoder("utf-8", { fatal: true }).decode(bytes),
        /\.tsv$/i.test(file.name) ? "\t" : ",",
        limits,
      );
  if (!values || new TextEncoder().encode(values.flat().join("")).length > 1024 * 1024)
    throw Error("table");
  return values;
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
