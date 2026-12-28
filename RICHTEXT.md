# 行内富文本（Inline rich text）分期方案

> 状态：**方案，未动工**。本文只定取舍与分期，不含实现。动手前先读 `AGENTS.md` 的架构边界与 `DESIGN.md` 的设计契约；
> 零期要改契约时按「先改 `DESIGN.md`，再改令牌 / 组件，最后改回归锁」的顺序。

## 目标

一段文字里可以分别给某几个字加粗、斜体、下划线、删除线、高光，改颜色 / 字号，做上下标，挂链接。
段落级的东西——对齐、列表、行距、缩进、段距、字体——仍然属于整段（`TextStyle`），不在这份方案里拆到段落上。

## 现状（动工前的事实）

- **模型**：`TextProps { content, style: TextStyle, wrap, auto_fit }`，一份文字只有一套 `TextStyle`。
  上标 / 下标、高光、删除线都是整段的（`model.rs` 里写着「文字没有行内样式」）。
- **排版**：`engine/text/wrap.rs` 把 `content` 折成 `LaidOutText { lines, widths, … }`；渲染项下发的
  `TextLine { content, x, y, width, baseline_shift, highlight, style }` 是「一行一个样式」。
- **编辑**：`editor/CanvasStage.tsx` 的 `TextEditor` 是纯文本的 contenteditable，提交 `text_commit { id, content }`；
  格式走 `text_style_set`（`TextStylePatch`，整段）。⌘ / Ctrl + B / I / U 作用于选中元素的整段文字。
- **导出**：SVG、PDF、图片都按 `TextLine` 画；PDF 的 `text_line` 一行只用一种字体、一种字号。
- **互通**：drawio 导入把标注里的 HTML 标签剥掉（`drawio/graph.rs` 的 `label`，记一条 `drawio:style` 警告）；
  Mermaid 标注里的 `**` 只是去掉。注释（`NoteContent`）已经有一套「受限的排版片段」，是现成的先例。
- **读文字的其它功能都只看 `content`**：查找替换、大纲、AI 的画布上下文、形状统计、符号表公式……
  这是行内样式必须「不碰 `content`」的原因。

## 取舍

1. **文字存成片段（runs），不存区间标记。**
   `TextProps` 增加 `runs: Option<Vec<TextRun>>`，`TextRun { text, inline }`；`content` 仍是纯文本的真源，
   所有片段拼起来必须等于 `content`。区间标记（起止下标）在任何一侧改一个字就会错位，UTF-8 与字素群的下标
   在 Rust 与 TypeScript 之间也容易对不齐；片段自带文字，局部编辑只动相邻的几个。代价是文字存两份，
   用「装载时校验，对不上就退回整段样式」兜底（与宽松恢复同一条路）。
2. **行内样式只管「字的样子」**：粗体、斜体、下划线、删除线、上划线、文字色、高光色、字号、上标 / 下标、链接。
   对齐、列表、行距、缩进、段距不进行内；字体族也不做（要逐片段量宽、字体回退多一倍复杂度，放到三期以后再看）。
3. **几何与排版只在 Rust**（不变）：片段怎么折行、每段落在哪、行高多少，全由 `engine/text` 算，前端只照渲染项设属性。

## 数据模型（草案）

```rust
/// 一段同一样式的文字。`inline` 全是默认值时不写（与整段样式相同）。
pub struct TextRun {
    pub text: String,
    #[serde(default, skip_serializing_if = "InlineStyle::is_empty")]
    pub inline: InlineStyle,
}

/// 行内样式：相对整段 `TextStyle` 的覆盖，`None` 表示跟随整段。
pub struct InlineStyle {
    pub bold: Option<bool>,
    pub italic: Option<bool>,
    pub underline: Option<bool>,
    pub strike: Option<bool>,
    pub overline: Option<bool>,
    pub color: Option<String>,
    pub highlight: Option<String>,
    pub font_size: Option<f64>,
    pub script: Option<Script>,
    /// 规则与 `ElementBase.link` 相同（`engine` 侧同一套校验）。
    pub link: Option<String>,
}
```

- `TextProps.runs` 加在末尾：Rust 侧 `#[serde(default, skip_serializing_if = "Option::is_none")]`，
  ts-rs 侧 `#[ts(optional)]`；`None` 就是「整段一个样式」，所有旧文档读得回来。
- 不变量：`runs` 为空、拼起来不等于 `content`、或者某个片段的文字为空 → 当作没有行内样式。
  校验放在 `TextProps` 的反序列化与命令入口两处，`old_json_without_*` 那组测试钉着缺省值。
- 位置约定：命令里的「选区」用 `content` 里 Unicode 标量值的下标（从 0 数），两端都按字素群边界取整
  （不会把组合符号或表情序列从中间切开）。Rust 与 TypeScript 各有一个换算函数，单测互相对照。
- 落库不用改表：片段随元素 JSON 一起进 `pages.content`，`PRAGMA user_version` 不动。

## 排版

- `wrap.rs` 的输入从「一个字符串 + 一个样式」变成「片段序列」：先按片段切开，片段内部照原规则
  （拉丁词、CJK 单字、字素群）出断行单元；片段边界是可以断的位置，但不强制断。
- 每个单元带自己的样式；一行里取最大的字号定行高，基线统一。上标 / 下标变成片段自己的基线位移
  （现在是整段的 `baseline_shift`），高光块按片段给矩形。
- `LaidOutText` 与渲染项的 `TextLine` 增加 `spans: Vec<TextSpan { text, x, width, inline }>`；
  `TextLine.style` 保留为这一行的段落样式，前端每行一个 `<text>`、每段一个 `<tspan>`。
- 自动缩排（`text::shrink_style_to_fit`）按比例缩放整行里的所有字号。
- 竖排（`writing_mode`）与沿路径（`text_path`）一期不做：这两种文字带着行内样式时退回整段样式，三期补。
- 量宽按「字体 + 字号 + 文本」缓存；`TextMeasurer` 已经要求同一文本多次调用结果一致，缓存放在它外面一层。

## 命令

- `text_commit` 多带一个 `runs`（`#[ts(optional)]`，不给就是整段样式）：编辑框提交时把文字和片段一起交上来。
- 新命令 `text_inline_set { id, range, patch: InlineStylePatch, zoom }`：把选中的那几个字的行内样式改掉，
  跨片段的选区先切开再合并相邻同样式的片段；一步撤销，`HistoryKind::TextInline`（`history.text_inline`，三语词条）。
- `text_style_set` 不变；整段的 `script` / `highlight` / `strike` 与行内同时存在时，行内覆盖整段。
- 保护清单按现有口径：「编辑文字」受保护时不能改行内样式，「样式」受保护时不能改行内的颜色 / 高光 / 字号。
- ⌘ / Ctrl + B / I / U：编辑框里有选区就只作用于选区，没有选区还是整段（现在的行为）。
  这三张快捷键表不用加键，只是处理分支多一条。

## 界面

- 编辑框按片段渲染成 `<span data-run="i">`；DOM 选区 → 「片段下标 + 片段内偏移 → `content` 的标量下标」
  是纯函数（`lib/textSelection.ts`，单测盖住跨片段、空选区、折叠到换行处几种情况）。
- 选区浮动条（`components/InlineToolbar.tsx`，业务无关）：粗体、斜体、下划线、删除线、高光、文字色、字号、
  上标 / 下标、链接；选区里只有一部分字带某样式时半选；取色与字号复用 `StyleControls`。
- **输入法**：组合期间（compositionstart → compositionend）编辑框临时按纯文本渲染，组合结束再按片段重排——
  否则 span 会切断组合串。这是整个方案里最容易出事的一处，必须起联调桥在真实浏览器里冒烟。
- 编辑框里粘贴只取纯文本（现状不变）；带入片段的粘贴与系统剪贴板的 HTML 读写放三期。
- 不在编辑状态时，功能区「字体」组的按钮仍作用于选中元素的整段文字（现状）。

## 互通与导出

- drawio 导入：`html = "1"` 的标注把 `<b> <i> <u> <s> <font color size> <sub> <sup> <a href>` 映射成片段，
  其余标签照旧剥掉并记 `drawio:style`。
- Mermaid 标注：`**粗体**`、`*斜体*`、`_斜体_` 映射成片段（现在只是去掉）。
- 剪贴板导出 / 导入：片段随元素 JSON 走，格式不用改。
- SVG：每段一个 `<tspan>`（`font-weight`、`font-style`、`fill`、`font-size`、`baseline-shift`）。
- PDF：逐片段换字体。粗体 / 斜体要真实的字体面，系统字体拿得到就用，拿不到用合成加粗 / 斜切；
  `engine/export.rs` 的 `text_line` 从「一行一种字体」改成「一行若干段」。
- 图片导出走 SVG 栅格化，不用另写。
- 查找替换只读 `content`；替换命中片段内部时，替换进去的文字继承命中处第一个字的行内样式。
- 主题套色与格式刷：片段里只存「相对整段的覆盖」，主题改整段文字色时片段里没覆盖颜色的字自动跟着变；
  格式刷整套套用时一并套片段里的颜色 / 高光。

## 分期

| 期  | 内容                                                                                                                                    | 验收                                                                                                              |
| --- | --------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------- |
| 零  | 契约：`DESIGN.md` 写选区浮动条、混合态、与功能区字体组的关系。不动代码。                                                                | `pnpm exec prettier --check` 过；回归锁按契约改。                                                                 |
| 一  | 能画不能改：数据模型与装载校验、`wrap.rs` 片段排版、`TextLine.spans`、前端与 SVG / PDF / 图片按片段画、drawio 与 Mermaid 导入产出片段。 | 带粗体 / 颜色的 drawio 标注导进来是对的；SVG、PDF、图片与画布一致；旧文档原样；400 个主题的图排版耗时不多花一成。 |
| 二  | 编辑：编辑框片段渲染、选区映射、浮动条、⌘B / I / U 按选区、`text_inline_set` 与带片段的 `text_commit`、撤销种类、保护清单。             | jsdom 盖浮动条、映射、命令；真实浏览器冒烟盖输入法、跨片段选区、撤销重做、保护清单。                              |
| 三  | 链接与互通：行内链接（规则复用 `lib/linkRules.ts`，⌘ + 点击打开）、剪贴板读写 HTML、竖排与沿路径下的行内样式；视情况加行内字体族。      | 链接的角标与右键菜单；剪贴板往返不丢样式；竖排图里行内样式与横排一致。                                            |

每期自成一次提交、过一遍 `pnpm verify`，期与期之间不留半截的命令或界面。段落模型（按段落对齐 / 列表 / 缩进）
不在本方案里，只是 `InlineStyle` 不含段落属性，给将来留口子。

## 风险

- **组合输入与 span**：最大的坑。一期不碰编辑，二期用「组合期纯文本」，并且必须起联调桥在真实浏览器里冒烟。
- **排版成本**：逐片段量宽。靠缓存，并在一期验收里钉住耗时。
- **两份文字对不上**：装载校验 + 退回整段；命令入口再校验一次。
- **主题套色后有的字不跟着变**：片段只存覆盖项，整段颜色变了没覆盖的字自动跟着变。
- **PDF 的粗体 / 斜体字形**：系统字体缺字体面时的合成效果要在导出里实测。

## 明确不做

- 存档或粘贴任意 HTML（安全面大，也和「引擎只认结构化数据」相悖）。
- 文字里的表格、图片。
- 双向文字（RTL）。
