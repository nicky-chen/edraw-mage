// 预设源是离线内容，名称走语言包。所有预设与用户输入共用同一个排版器。
export const equations = [
  ["geometry", "pythagoras", "a^2+b^2=c^2"],
  ["algebra", "quadratic", "x=\\frac{-b\\pm\\sqrt{b^2-4ac}}{2a}"],
  ["geometry", "area", "S=\\pi r^2"],
  ["geometry", "circle", "C=2\\pi r"],
  ["algebra", "square", "(a+b)^2=a^2+2ab+b^2"],
  ["algebra", "squares", "a^2-b^2=(a-b)(a+b)"],
  ["geometry", "distance", "d=\\sqrt{x^2+y^2}"],
  ["algebra", "root", "\\sqrt[n]{x}=x^{1/n}"],
  ["analysis", "power", "(x^n)'=n x^{n-1}"],
  ["algebra", "gauss", "\\sum_{i=1}^{n}i=\\frac{n(n+1)}2"],
  ["analysis", "integral", "\\int_a^b f(x)\\,dx"],
  ["analysis", "limit", "\\lim_{x\\to 0}\\frac{\\sin x}{x}=1"],
] as const;

const symbols = {
  symbols:
    "+ − ± ∓ × ÷ = ≠ ≈ ∼ < > ≤ ≥ ∞ ∑ ∏ ∫ ∬ ∭ ∮ √ ∛ ∜ ∂ ∇ Δ ∆ ∀ ∃ ∄ ∅ ∈ ∉ ∩ ∪ ⊂ ⊃ ⊆ ⊇ ∧ ∨ ¬ ∴ ∵ α β γ δ θ λ μ π σ φ ω Γ Θ Λ Π Σ Φ Ω ← → ↔ ↦ ⇒ ⇔ ↑ ↓ ⊥ ∥ ∠ °",
  greek:
    "α β γ δ ε ζ η θ ι κ λ μ ν ξ ο π ρ σ τ υ φ χ ψ ω ϵ ϑ ϕ ϖ ϱ ς Α Β Γ Δ Ε Ζ Η Θ Ι Κ Λ Μ Ν Ξ Ο Π Ρ Σ Τ Υ Φ Χ Ψ Ω",
  relations: "= ≠ < > ≤ ≥ ≈ ∼ ≡ ∝ ≅ ≃ ≪ ≫ ≲ ≳ ⪯ ⪰ ⊂ ⊃ ⊆ ⊇ ∈ ∉ ∋ ∣ ∤ ∥ ∦ ⊥ ⋈",
  arrows: "← ↑ → ↓ ↔ ↕ ↖ ↗ ↘ ↙ ⇐ ⇑ ⇒ ⇓ ⇔ ⇕ ↦ ⟵ ⟶ ⟷ ⟹ ⟺ ↩ ↪ ⇄ ⇆ ↝ ⇌",
  operators: "+ − × ÷ ± ∓ ⋅ ∘ ∗ ⋆ ⨯ ⊕ ⊖ ⊗ ⊘ ⊙ ⊚ ⊛ ∑ ∏ ∐ ⋀ ⋁ ⋂ ⋃ ∫ ∬ ∭ ∮",
  logic: "∀ ∃ ∄ ∧ ∨ ¬ ⊢ ⊣ ⊤ ⊥ ⊨ ∴ ∵ ⇒ ⇔ → ↔",
  sets: "∅ ∈ ∉ ∋ ∩ ∪ ⊂ ⊃ ⊆ ⊇ ⊊ ⊋ ∖ ℕ ℤ ℚ ℝ ℂ ℙ ∞",
  structure: "a/b √x ⁿ√x x² xᵢ ∑ ∏ ∫ lim sin cos tan log ln (x) [x] |x| ‖x‖ 2×2",
  accents: "â ā ȧ ä ã →a ⏞ ⏟ ⌈x⌉ ⌊x⌋",
  math: "∞ ∂ ∇ ∠ ∡ ⊥ ∥ ∆ △ □ ◇ ⊙ ° ′ ″ ‴ % ‰ ℏ ℓ ℜ ℑ … ⋯ ⋱ ⋮ ∎",
};
export const symbolGroups = Object.entries(symbols).map(([key, values]) => ({
  key,
  items: values.split(" "),
}));
const structures: Record<string, string> = {
  "a/b": "\\frac{a}{b}",
  "√x": "\\sqrt{x}",
  "ⁿ√x": "\\sqrt[n]{x}",
  "x²": "x^2",
  xᵢ: "x_i",
  "∑": "\\sum_{i=1}^n ",
  "∏": "\\prod_{i=1}^n ",
  "∫": "\\int_a^b ",
  lim: "\\lim_{x\\to 0} ",
  sin: "\\sin x",
  cos: "\\cos x",
  tan: "\\tan x",
  log: "\\log_a x",
  ln: "\\ln x",
  "(x)": "\\left(x\\right)",
  "[x]": "\\left[x\\right]",
  "|x|": "\\left|x\\right|",
  "‖x‖": "\\lVert x\\rVert",
  "2×2": "\\begin{pmatrix}a&b\\\\c&d\\end{pmatrix}",
  â: "\\hat{a}",
  ā: "\\bar{a}",
  ȧ: "\\dot{a}",
  ä: "\\ddot{a}",
  ã: "\\tilde{a}",
  "→a": "\\vec{a}",
  "⏞": "\\overbrace{a+b}",
  "⏟": "\\underbrace{a+b}",
  "⌈x⌉": "\\lceil x\\rceil",
  "⌊x⌋": "\\lfloor x\\rfloor",
};
const special: Record<string, string> = {
  "%": "\\%",
  "√": "\\sqrt{x}",
  "∛": "\\sqrt[3]{x}",
  "∜": "\\sqrt[4]{x}",
};
export function symbolSource(group: string, symbol: string) {
  return (
    (group === "structure" || group === "accents" ? structures[symbol] : special[symbol]) ?? symbol
  );
}

// 只剥离成对的展示标记，保留公式内部的转义字符。
export function recognizedFormula(reply: string) {
  const text = reply
    .trim()
    .replace(/^\x60{3}(?:latex|tex)?\s*([\s\S]*?)\s*\x60{3}$/i, "$1")
    .trim();
  for (const [open, close] of [
    ["$$", "$$"],
    ["$", "$"],
    ["\\[", "\\]"],
    ["\\(", "\\)"],
  ]) {
    if (text.startsWith(open) && text.endsWith(close)) {
      return text.slice(open.length, -close.length).trim();
    }
  }
  return text;
}
