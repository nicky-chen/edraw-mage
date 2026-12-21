import { equations, recognizedFormula, symbolGroups, symbolSource } from "./formulaCatalog";
import { expect, it } from "vitest";
import { readFormula, mathColor, replaceMathColor, matrixSource } from "./formulaSpec";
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

it("自定义矩阵行列上限及两种源码回编", async () => {
  for (const mode of ["tex", "mathml"] as const) {
    const text = matrixSource(10, 10, mode);
    expect(text.length).toBeLessThan(4096);
    const spec = { text, mode, size: 36, color: "#1256ab", inline: true };
    const image = await renderFormula(text, mode, 36, spec.color, true);
    expect(readFormula(image.data_url)).toEqual(spec);
  }
  for (const n of [0, 0.5, 11, Infinity]) {
    expect(() => matrixSource(n, 1, "tex")).toThrow();
    expect(() => matrixSource(1, n, "mathml")).toThrow();
  }
});
it("MathML 根颜色允许六位色值，不能引入资源地址", async () => {
  const text = '<math mathcolor="#126498"><mi>x</mi></math>';
  expect(mathColor(text)).toBe("#126498");
  const updated = replaceMathColor(text, "#123abc");
  expect(mathColor(updated)).toBe("#123abc");
  expect((await renderFormula(updated, "mathml", 36, "#123abc")).width).toBeGreaterThan(0);
  expect(readFormula("data:image/svg+xml;base64,%%%")).toBeUndefined();
  await expect(renderFormula(text.replace("#126498", "url(file)"), "mathml")).rejects.toThrow();
});
