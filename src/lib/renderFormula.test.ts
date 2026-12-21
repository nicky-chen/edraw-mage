import { equations, recognizedFormula, symbolGroups, symbolSource } from "./formulaCatalog";
import { expect, it } from "vitest";
import { renderFormula, toMathML } from "./renderFormula";

it("公式输出嵌入 SVG 路径，字号影响尺寸", async () => {
  const small = await renderFormula("x^2+y^2=z^2", "tex", 12);
  const big = await renderFormula("x^2+y^2=z^2", "tex", 24);
  expect(big.width).toBeGreaterThan(small.width);
  expect(atob(big.data_url.split(",")[1])).toContain("<path");
  const mml = await renderFormula("<math><mfrac><mi>a</mi><mi>b</mi></mfrac></math>", "mathml");
  expect(mml.height).toBeGreaterThan(20);
});
it("拒绝无效输入和包含外部内容的标记", async () => {
  await expect(renderFormula("\\frac{", "tex")).rejects.toThrow();
  await expect(
    renderFormula("<math><mtext href='file'>x</mtext></math>", "mathml"),
  ).rejects.toThrow();
  await expect(renderFormula("<math><img/></math>", "mathml")).rejects.toThrow();
});
// 每组独立校验，避免把整本符号表共用一个用例的超时额度。
it.each([
  { name: "预设", sources: equations.map((e) => e[2]) },
  ...symbolGroups.map((group) => ({
    name: group.key,
    sources: group.items.map((s) => symbolSource(group.key, s)),
  })),
])("公式预览与 MathML 回读 · $name", async ({ sources }) => {
  for (const s of sources) {
    await renderFormula(s, "tex");
    const mml = toMathML(s);
    await expect(renderFormula(mml, "mathml"), s + mml).resolves.toHaveProperty("width");
  }
});
it("识别草稿去掉成对的代码块与数学定界符", () => {
  expect(recognizedFormula("\x60\x60\x60latex\n$$x$$\n\x60\x60\x60")).toBe("x");
  expect(recognizedFormula("\\[ x \\]")).toBe("x");
  expect(recognizedFormula("\\(x\\)")).toBe("x");
  expect(recognizedFormula("x+\\$")).toBe("x+\\$");
});
