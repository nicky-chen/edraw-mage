import { expect, it } from "vitest";
import { readTaskSheet, taskSheet } from "./taskSheet";
import { delimitedData } from "@/lib/shapeData";
import { readTableText } from "@/lib/parseCardRows";
import { officePackage, openTableBook } from "@/lib/officePackage";
import JSZip from "jszip";

const start = "2024-01-01";
const header = ["name", "start", "end"];
const row = ["Task", start, start];
it("三语混排列名与重排的引用按文件编号解析", () => {
  const file = readTaskSheet([
    ["上级任务", "taskId", "工作名稱", "结束日期", "Start date", "Predecessor", "进度", "休息日"],
    ["B", "A", "Detail", start, start, "B;C", "75%", start],
    ["", "C", "Review", start, start, "", "", ""],
    ["", "B", "Plan", start, start, "", "", ""],
  ]);
  expect(file.tasks[0].plan).toMatchObject({
    parent: "B",
    predecessors: ["B", "C"],
    holidays: [start],
  });
  const values = taskSheet(file, false);
  expect(readTaskSheet(values, false).tasks[0]).toMatchObject({
    progress: 75,
    plan: { parent: "3", predecessors: ["3", "2"] },
  });
});
it("CSV 任务名中的引号、逗号、公式前缀、前置引号往返", () => {
  const names = ["=1+1", "'=1+1", "''@x", "-20", 'a,"b"', "+task", " +item"];
  const file = readTaskSheet([header, ...names.map((n) => [n, start, start])], false);
  const text = new TextDecoder().decode(delimitedData(taskSheet(file, true), ","));
  expect(text).toContain(`"'=1+1"`);
  expect(readTaskSheet(readTableText(text, ",")!).tasks.map((t) => t.name)).toEqual(names);
});
it("不接受缺列、重复列、无效编号和超限，512 行可读", () => {
  expect(
    readTaskSheet([header, ...Array.from({ length: 512 }, () => [...row])]).tasks,
  ).toHaveLength(512);
  for (const rows of [
    [],
    [header],
    [header, ...Array.from({ length: 513 }, () => [...row])],
    [header, ["", start, start]],
    [["name", "name", "end"], row],
    [header, ["X", "45292", start]],
    ...[
      ["progress", "101"],
      ["priority", "3"],
      ["weekdays", "2"],
      ["previous", "0"],
      ["parent", "missing"],
      ["milestone", "Y"],
      ["progress", "%"],
    ].map(([key, v]) => [
      [...header, key],
      [...row, v],
    ]),
    [
      [...header, "taskId"],
      [...row, "A"],
      [...row, "A"],
    ],
  ])
    expect(() => readTaskSheet(rows)).toThrow();
});
it("Excel 两种日期系统正确转换，虚构的闰日与小数日期拒绝", async () => {
  const book = officePackage("xlsx", header);
  book.addTable("tasks", [["A", "43830", "43830"]], [], 1);
  const zip = await JSZip.loadAsync(await book.finish());
  const path = "xl/workbook.xml";
  zip.file(
    path,
    (await zip.file(path)!.async("string")).replace(
      "<sheets>",
      '<workbookPr date1904="1"/><sheets>',
    ),
  );
  const input = await openTableBook(await zip.generateAsync({ type: "arraybuffer" }));
  expect(input.date1904).toBe(true);
  expect(readTaskSheet(await input.read(0), input.date1904).tasks[0].start).toBe(start);
  expect(readTaskSheet([header, ["A", "45292", start]], false).tasks[0].start).toBe(start);
  for (const bad of ["60", "45292.5"])
    expect(() => readTaskSheet([header, ["A", bad, start]], false)).toThrow();
});
