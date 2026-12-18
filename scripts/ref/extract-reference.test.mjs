import { describe, expect, it } from "vitest";

import {
  countGeometryOps,
  decodeEntities,
  parseArgs,
  parseAttrs,
  parseLibraryNames,
  parseLibraryTree,
  parseSettings,
  parseTemplate,
  parseThemeColors,
  parseJson,
  trimUiTree,
} from "./extract-reference.mjs";

describe("extract-reference · 基础解析", () => {
  it("decodeEntities 还原属性里的实体，&amp; 最后处理", () => {
    expect(decodeEntities("a &lt;b&gt; &quot;q&quot; &amp;lt;")).toBe('a <b> "q" &lt;');
  });

  it("parseAttrs 取出全部属性并解码", () => {
    expect(parseAttrs(' NameU="A &amp; B" id="14" templatesIcon="./x.png"')).toEqual({
      NameU: "A & B",
      id: "14",
      templatesIcon: "./x.png",
    });
  });

  it("parseJson 去掉 BOM", () => {
    expect(parseJson('\uFEFF{"a":1}')).toEqual({ a: 1 });
  });

  it("trimUiTree 只留名称、类型与子节点，空类型与空子节点不输出", () => {
    const tree = trimUiTree({
      id: "0",
      name: "",
      type: "",
      children: [
        {
          id: "1",
          name: "开始",
          type: "display",
          children: [{ id: "1.1", name: "复制", type: "click", function: "copy", children: [] }],
        },
      ],
    });
    expect(tree).toEqual({
      name: "",
      children: [{ name: "开始", type: "display", children: [{ name: "复制", type: "click" }] }],
    });
  });

  it("parseArgs 支持 --k v 与 --k=v 两种写法", () => {
    expect(parseArgs(["--app", "/tmp/a.app", "--out=b", "--flag"])).toEqual({
      app: "/tmp/a.app",
      out: "b",
      flag: "",
    });
  });
});

describe("extract-reference · 符号库", () => {
  it("parseLibraryTree 把嵌套 Templates 解析成库 → 分组 → 模板", () => {
    const xml = `<?xml version="1.0"?>
<Library version="1.0">
  <Templates Name="Basic" templatesIcon="./i/basic.png">
    <Templates Name="General">
      <Template Name="Basic Drawing Shapes" Path="./general/basic-drawing-shapes.edt" id="14"/>
      <Template Name="Callouts" Path="./general/callouts.edt" id="276"/>
    </Templates>
    <Template Name="Loose" Path="./loose.edt" id="9"/>
  </Templates>
  <Templates Name="Flowchart"/>
</Library>`;
    expect(parseLibraryTree(xml)).toEqual([
      {
        key: "Basic",
        groups: [
          {
            key: "General",
            groups: [],
            templates: [
              { name: "Basic Drawing Shapes", file: "general/basic-drawing-shapes.edt", id: "14" },
              { name: "Callouts", file: "general/callouts.edt", id: "276" },
            ],
          },
        ],
        templates: [{ name: "Loose", file: "loose.edt", id: "9" }],
      },
      { key: "Flowchart", groups: [], templates: [] },
    ]);
  });

  it("parseLibraryNames 建立原名到本地化名的映射", () => {
    const xml = `<LibNames Version="8.0">
  <Library NameU="Basic" Name="常规" SegName="图表;常用基本符号" SynName="changgui"/>
  <Library NameU="Column Chart" Name="柱状图"/>
</LibNames>`;
    expect(parseLibraryNames(xml)).toEqual({
      Basic: { name: "常规", segments: "图表;常用基本符号" },
      "Column Chart": { name: "柱状图", segments: undefined },
    });
  });

  it("parseTemplate 从注释里的形状 XML 取出清单级字段", () => {
    const xml = `<?xml version="1.0" encoding="utf-8"?>
<Template NameU="Basic Drawing Shapes" Version="11.5.0">
  <Items>
    <Item NameU="Square">
      <!--<Shape Type="Shape" Version="10" ID="101"><Transform><Width V="120"/><Height V="120"/><Angle V="0"/></Transform>
        <CPoints><CPoint Name="Pt1" ID="1" Type="0"><X V="0"/><Y V="60"/></CPoint><CPoint Name="Pt2" ID="2" Type="0"/></CPoints>
        <Texts><Text ID="1" Name="T1"><Transform><Width V="120"/></Transform></Text></Texts>
        <Geometries><Geometry><NoFill V="0"/><NoLine V="0"/><Closed V="1"/>
          <MoveTo><X V="120"/><Y V="120"/></MoveTo><LineTo><X V="120"/><Y V="0"/></LineTo>
          <LineTo><X V="0"/><Y V="0"/></LineTo><CurveTo><X V="1"/><Y V="2"/><A V="3"/><B V="4"/></CurveTo>
        </Geometry></Geometries></Shape>-->
    </Item>
    <Item NameU="Plain"><!--<Shape Type="Group"><Transform><Width V="80"/><Height V="40"/></Transform></Shape>-->
    </Item>
  </Items>
</Template>`;
    expect(parseTemplate(xml)).toEqual({
      name: "Basic Drawing Shapes",
      version: "11.5.0",
      symbols: [
        {
          name: "Square",
          type: "Shape",
          width: 120,
          height: 120,
          angle: 0,
          connectionPoints: 2,
          hasText: true,
          geometry: { MoveTo: 1, LineTo: 2, CurveTo: 1 },
        },
        {
          name: "Plain",
          type: "Group",
          width: 80,
          height: 40,
          angle: null,
          connectionPoints: 0,
          hasText: false,
          geometry: {},
        },
      ],
    });
  });

  it("countGeometryOps 忽略标志与坐标标签", () => {
    expect(countGeometryOps('<Geometry><NoFill V="0"/><MoveTo><X V="1"/><Y V="2"/></MoveTo></Geometry>')).toEqual({
      MoveTo: 1,
    });
  });
});

describe("extract-reference · 主题与设置", () => {
  it("parseThemeColors 解析主题与配色方案，键名转小驼峰", () => {
    const xml = `<ThemeColors Version="8.0">
  <ThemeColor Shadow="#33000000" Name="扁平" ID="1">
    <ColorScheme Accent6="#ffffaf00" Accent1="#ff96a6a6"/>
  </ThemeColor>
  <ThemeColor Shadow="#33000000" Name="通用" ID="3"/>
</ThemeColors>`;
    expect(parseThemeColors(xml)).toEqual([
      { id: "1", name: "扁平", shadow: "#33000000", schemes: [{ accent6: "#ffffaf00", accent1: "#ff96a6a6" }] },
      { id: "3", name: "通用", shadow: "#33000000", schemes: [] },
    ]);
  });

  it("parseSettings 把数值串转成数字，其余保留字符串", () => {
    const xml = `<Settings Version="10.0"><SnapFlags V="127"/><MarginX V="37.7953"/><PaperColor V="#ffffff"/><AntiAlias V="TRUE"/></Settings>`;
    expect(parseSettings(xml)).toEqual({ SnapFlags: 127, MarginX: 37.7953, PaperColor: "#ffffff", AntiAlias: "TRUE" });
  });
});
