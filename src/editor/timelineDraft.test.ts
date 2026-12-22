import { expect, it } from "vitest";
import { dateSeries, pasteTimeline, swapEvents } from "./timelineDraft";
const rows = [
  { date: "A", event: "1", note: null },
  { date: "B", event: "2", note: "test" },
  { date: "C", event: "3", note: "" },
];
it("按首日生成逐月日期，跨二月、跨年与无效日期", () => {
  expect(dateSeries("2028-01-31", "month", rows)?.map((r) => r.date)).toEqual([
    "2028-01-31",
    "2028-02-29",
    "2028-03-31",
  ]);
  expect(dateSeries("2024-02-29", "year", rows)?.[1].date).toBe("2025-02-28");
  expect(dateSeries("2026-12-25", "week", rows)?.[1].date).toBe("2027-01-01");
  expect(dateSeries("2026-02-29", "day", rows)).toBeNull();
  expect(dateSeries("9999-11-29", "quarter", rows)).toBeNull();
});
it("粘贴从焦点起整块更新，越界或缺少备注位置时保留原表", () => {
  expect(pasteTimeline(rows, 0, 0, "X\t一\t\r\nY\t二\t说明\r\n")?.slice(0, 2)).toEqual([
    { date: "X", event: "一", note: null },
    { date: "Y", event: "二", note: "说明" },
  ]);
  expect(pasteTimeline(rows, 0, 1, "标题\t备注")).toBeNull();
  expect(pasteTimeline(rows, 2, 0, "a\nb")).toBeNull();
  expect(rows[0].event).toBe("1");
});

it("移动事件、日期及备注，不把文字挪到没有备注框的位置", () => {
  expect(swapEvents(rows, 0, -1)).toBeNull();
  expect(swapEvents(rows, 1, -1)).toBeNull();
  expect(swapEvents(rows, 1, 1)).toEqual([rows[0], rows[2], rows[1]]);
  const empty = [rows[0], rows[2]];
  expect(swapEvents(empty, 1, -1)).toEqual([
    { ...rows[2], note: null }, { ...rows[0], note: "" },
  ]);
  expect(rows[1].note).toBe("test");
});
