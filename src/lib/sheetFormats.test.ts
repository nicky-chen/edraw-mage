import { describe, expect, it } from "vitest";
import { PAGE_PRESETS, PAGE_SIZE_LIMITS } from "./pageSizes";
import { SHEET_FORMATS, sheetCode, sheetFor } from "./sheetFormats";

describe("页面设置和快捷菜单共用纸型", () => {
  it("每项的标识唯一，换方向也能按原名回显", () => {
    expect(new Set(SHEET_FORMATS.map((p) => p.id)).size).toBe(SHEET_FORMATS.length);
    for (const paper of SHEET_FORMATS) {
      expect(paper.width).toBeGreaterThanOrEqual(PAGE_SIZE_LIMITS.min);
      expect(paper.height).toBeLessThanOrEqual(PAGE_SIZE_LIMITS.max);
      expect(sheetFor(paper.height, paper.width, paper.id)).toBe(paper);
    }
  });
  it("旧的整数尺寸与所有 17 个短代号兼容", () => {
    for (const p of PAGE_PRESETS) {
      const format = SHEET_FORMATS.find((row) => sheetCode(row.id) === p.id);
      expect(format, p.id).toBeDefined();
      expect(sheetFor(p.width, p.height, format?.id), p.id).toBe(format);
    }
  });
  it("自定义与同尺寸别名不混，自动扩展以后不显示过期的纸型", () => {
    expect(sheetFor(612, 792, null)).toBeUndefined();
    expect(sheetFor(612, 792)?.id).toBe("Letter");
    expect(sheetFor(612, 792, "Letter Small")?.id).toBe("Letter Small");
    expect(sheetFor(612, 1008, "Letter Small")?.id).toBe("Legal");
    expect(sheetFor(675, 375)?.id).toBe("poster");
  });
});
