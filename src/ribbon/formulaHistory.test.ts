import { describe, expect, it } from "vitest";
import { editFormula, formulaHistory, stepFormula } from "./formulaHistory";

const end = (text: string) => ({ text, start: text.length, end: text.length });
describe("公式草稿", () => {
  it("连续键入合并，预设与分式各占一步，撤销恢复原选区", () => {
    const a = editFormula(formulaHistory(""), end("x"), undefined, "insertText", 1);
    const b = editFormula(a, end("xy"), undefined, "insertText", 100);
    expect(stepFormula(b, false).current.text).toBe("");
    const preset = editFormula(b, end("a+b"), { start: 0, end: 2 });
    const result = editFormula(preset, end("a+b/c"));
    const back = stepFormula(result, false);
    expect(back.current).toEqual(end("a+b"));
    expect(stepFormula(back, false).current).toEqual({ text: "xy", start: 0, end: 2 });
    expect(stepFormula(back, true).current).toEqual(result.current);
    expect(editFormula(back, end("another")).future).toHaveLength(0);
  });

  it("移动光标、长停顿和粘贴分别开始新步骤，组词期间保留候选前的内容", () => {
    const a = editFormula(formulaHistory(""), end("x"), undefined, "insertText", 10);
    const b = editFormula(a, end("xy"), undefined, "insertText", 1500);
    const c = editFormula(
      b,
      { text: "zxy", start: 1, end: 1 },
      { start: 0, end: 0 },
      "insertText",
      1600,
    );
    const d = editFormula(c, end("ztxy"), undefined, "insertFromPaste");
    const e = editFormula(d, end("ztxysh"), undefined, "insertCompositionText", 2000);
    const f = editFormula(e, end("ztxy式"), undefined, "insertCompositionText", 3200);
    expect(f.past.map((row) => row.text)).toEqual(["", "x", "xy", "zxy", "ztxy"]);
  });

  it("不重复记录相同的值，保留最近一百步", () => {
    let history = formulaHistory("");
    for (let i = 0; i < 110; i++) history = editFormula(history, end(String(i)));
    expect(editFormula(history, end("109")).past).toHaveLength(100);
    expect(history.past[0].text).toBe("9");
    expect(stepFormula(history, true)).toBe(history);
  });
});
