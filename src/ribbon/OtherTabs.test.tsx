import { AiContext } from "@/components/LocalAi";
import { ProjectContext } from "@/components/Projects";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import documentColors from "@/lib/documentColors.json";
import { EditorActionsContext, type RibbonTabId } from "@/lib/editorActions";
import { changeLanguage } from "@/i18n";

import { RIBBON_TAB_CONTENT } from "./RibbonTabs";
import { callCount, makeActions, testScene } from "./testActions";

/** 这一轮接线的五个选项卡（「开始」不在范围内）。 */
const OTHER_TABS: RibbonTabId[] = ["insert", "design", "view", "symbols", "advanced"];

/** 文档色板里的几个色（背景颜色菜单用它们）：白、墨色、浅蓝。 */
const WHITE = documentColors.palette[0];
const INK = documentColors.palette[1];
const LIGHT_BLUE = documentColors.palette[5];

/** 只渲染某个选项卡的内容，动作走替身。 */
function renderTab(tab: RibbonTabId, overrides: Record<string, unknown> = {}) {
  const actions = makeActions(overrides);
  const Content = RIBBON_TAB_CONTENT[tab];
  if (!Content) throw new Error(`选项卡 ${tab} 没有功能区内容`);
  const files = { savePage: vi.fn(), protect:vi.fn(), manage: vi.fn(), recover: vi.fn(), save: vi.fn(), adopt: vi.fn(), pick: vi.fn(), openPath: vi.fn(), openFile: vi.fn() };
  const ai = {task: null, open: vi.fn(), onApply: vi.fn(), preview: () => null};
  const view = render(
    <AiContext.Provider value={ai}>
    <ProjectContext.Provider value={files}>
    <EditorActionsContext.Provider value={actions}>
      <div role="tabpanel">
        <Content />
      </div>
    </EditorActionsContext.Provider>
    </ProjectContext.Provider>
    </AiContext.Provider>,
  );
  return { actions, files, ai, ...view };
}

type Control = HTMLButtonElement | HTMLElement;
const isDisabled = (control: Control) =>
  (control as HTMLButtonElement).disabled || control.getAttribute("aria-disabled") === "true";
const nameOf = (control: Control) =>
  control.getAttribute("aria-label") ?? control.textContent ?? "";

/** 面板里全部可点的控件（没禁用的按钮与勾选项），按文档顺序。 */
function enabledControls(): Control[] {
  return [
    ...screen.getByRole("tabpanel").querySelectorAll<Control>("button, [role='checkbox']"),
  ].filter((control) => !isDisabled(control));
}

/** 面板里全部禁用的控件。 */
function disabledControls(): Control[] {
  return [
    ...screen.getByRole("tabpanel").querySelectorAll<Control>("button, [role='checkbox']"),
  ].filter(isDisabled);
}

beforeEach(async () => {
  await changeLanguage("zh");
  // jsdom 没有布局：画廊的滚动箭头走不到 scrollBy，给个替身好断言「它确实在滚」
  Element.prototype.scrollBy = vi.fn();
});

describe("五个选项卡不留空壳", () => {
  it.each(OTHER_TABS)("「%s」里每个能点的控件都接了动作（执行命令或打开浮层）", (tab) => {
    const probe = renderTab(tab);
    const names = enabledControls().map(nameOf);
    probe.unmount();
    expect(names.length).toBeGreaterThan(0);
    for (let index = 0; index < names.length; index += 1) {
      // 每个控件都从干净的渲染点起：前一个控件打开的浮层不能影响后一个
      // 背景模式互斥。测试切回纯色时从网格开启的状态出发。
      const { actions, files, unmount } = renderTab(tab, names[index] === "纯色背景"
        ? { view: { ...makeActions().view, grid: true } } : {});
      const before = callCount(actions);
      const scrolledBefore = vi.mocked(Element.prototype.scrollBy).mock.calls.length;
      fireEvent.click(enabledControls()[index]);
      const acted = callCount(actions) > before || files.manage.mock.calls.length > 0 || files.recover.mock.calls.length > 0 || files.protect.mock.calls.length > 0;
      const openedMenu = screen.queryAllByRole("menu").length > 0;
      // 主题画廊两端的箭头是滚画廊（维持现状），不算空壳
      const scrolled = vi.mocked(Element.prototype.scrollBy).mock.calls.length > scrolledBefore;
      expect(
        acted || openedMenu || screen.queryAllByRole("dialog").length > 0 || scrolled,
        `「${tab}」里的「${names[index]}」点了既不执行动作，也不打开浮层`,
      ).toBe(true);
      unmount();
    }
  });

  it("禁用项的数量：插入 5、设计 0、视图 0、符号 12、高级 0", () => {
    const expected: Record<string, number> = {
      insert: 5,
      design: 0,
      view: 0,
      symbols: 12,
      advanced: 0,
    };
    for (const tab of OTHER_TABS) {
      const view = renderTab(tab);
      expect(disabledControls().length, tab).toBe(expected[tab]);
      view.unmount();
    }
  });

  it.each(OTHER_TABS)("「%s」里禁用的控件都带统一提示（挂在外层），且不带下拉箭头", (tab) => {
    renderTab(tab);
    for (const control of disabledControls()) {
      if(tab==="symbols" && ["文本工具","连接点工具","文本工具更多选项","连接点工具更多选项"].includes(nameOf(control))){
        expect(control).toBeDisabled();
        if(nameOf(control).endsWith("更多选项"))expect(control).toHaveAttribute("aria-haspopup","menu");
        continue;
      }
      if (tab === "insert" && ["超链接更多选项", "注释更多选项"].includes(nameOf(control))) {
        expect(control).toHaveAttribute("aria-haspopup","menu");
        expect(control).toBeDisabled();
        continue;
      }
      expect(
        control.hasAttribute("aria-haspopup"),
        `禁用的「${nameOf(control)}」不该带下拉箭头`,
      ).toBe(false);
      if (tab === "symbols" && nameOf(control) === "创建智能形状") {
        expect(control.getAttribute("aria-description")).toContain("同一图层");
        continue;
      }
      // 超链接 / 注释是真按钮：只是没选中元素时禁用，提示不是「即将推出」
      if ((tab === "insert" && ["超链接", "注释", "附件"].includes(nameOf(control))) || (tab === "symbols" && ["保存符号","符号数据"].includes(nameOf(control)))) {
        expect(control.parentElement?.getAttribute("title")).not.toBe("即将推出");
        continue;
      }
      if(tab==="symbols" && ["联合","合并","剪除顶层","拆分","相交","剪除底层"].includes(nameOf(control))){
        expect(control.parentElement?.getAttribute("title")).toContain("闭合图形");
        continue;
      }
      // 提示挂在外层（禁用按钮自己的 title 在 WebKit 里不一定显示）
      expect(
        control.parentElement?.getAttribute("title"),
        `禁用的「${nameOf(control)}」缺提示`,
      ).toBe("即将推出");
    }
  });
});

describe("插入选项卡", () => {
  it("箭头只开菜单，菜单执行选中的命令", async () => {
    const {actions,ai} = renderTab("insert");
    const menu = (name: string) => fireEvent.click(screen.getByRole("button",{name:name+"更多选项"}));
    menu("空白页");
    expect(actions.addPage).not.toHaveBeenCalled();
    expect(screen.getAllByRole("menuitem").map(row=>row.textContent)).toEqual(["空白页","复制本页"]);
    fireEvent.click(screen.getByRole("menuitem",{name:"复制本页"}));
    expect(actions.page).toHaveBeenCalledWith({kind:"duplicate", index:0});
    menu("图片");
    expect(actions.insertImage).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("menuitem",{name:"图片库"}));
    expect(actions.openMaterials).toHaveBeenCalledWith("image");
    for (const [name, pane] of [["图标", "icon"], ["剪切画", "sticker"]]) {
      menu("图片");
      fireEvent.click(screen.getByRole("menuitem", { name }));
      expect(actions.openMaterials).toHaveBeenLastCalledWith(pane);
    }
    menu("图片");
    expect(ai.open).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("menuitem",{name:"AI 图片生成"}));
    expect(ai.open).toHaveBeenCalledWith("generate");
    expect(actions.insertImage).not.toHaveBeenCalled();
    expect(screen.queryByRole("menu")).toBeNull();
    menu("图表");
    const charts = await screen.findAllByRole("menuitem");
    expect(charts.map(item => item.textContent)).toEqual(["图示图表", "Apache ECharts图表"]);
    fireEvent.click(charts[1]);
    expect(actions.openMaterials).toHaveBeenCalledWith("echarts");
  });

  it("空白页、矢量文本走已有动作", () => {
    const { actions } = renderTab("insert");
    fireEvent.click(screen.getByRole("button", { name: "空白页" }));
    expect(actions.addPage).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole("button", { name: "矢量文本" }));
    expect(actions.openVectorText).toHaveBeenCalledTimes(1);
  });

  it("「形状」是带下拉的大按钮：浮层是完整的符号选择器，选一个就插入", async () => {
    const { actions } = renderTab("insert");
    const shape = screen.getByRole("button", { name: "形状" });
    expect(shape).toHaveAttribute("aria-haspopup", "menu");
    expect(shape).toHaveTextContent("形状");
    fireEvent.click(shape);
    const menu = await screen.findByRole("menu", { name: "形状" });
    // 全部分类都在
    expect(within(menu).getByRole("group", { name: "基本形状" })).toBeInTheDocument();
    expect(within(menu).getByRole("group", { name: "标题栏与容器" })).toBeInTheDocument();
    const basic = within(menu).getAllByRole("group")[0];
    const [rect, ellipse] = within(basic).getAllByRole("button");
    const container = within(menu).getByRole("button", { name: "容器" });
    fireEvent.keyDown(rect, { key: "ArrowRight" });
    expect(ellipse).toHaveFocus();
    fireEvent.keyDown(ellipse, { key: "ArrowDown" });
    expect(container).toHaveFocus();
    fireEvent.keyDown(container, { key: "ArrowUp" });
    expect(rect).toHaveFocus();
    expect(actions.insertSymbol).not.toHaveBeenCalled();
    fireEvent.click(ellipse);
    expect(actions.insertSymbol).toHaveBeenCalledWith("ellipse");
    // 选完收起
    await waitFor(() => expect(screen.queryByRole("menu")).not.toBeInTheDocument());
  });

  it("「容器」只列「标题栏与容器」分类里的符号", async () => {
    const { actions } = renderTab("insert");
    fireEvent.click(screen.getByRole("button", { name: "容器" }));
    const menu = await screen.findByRole("menu", { name: "容器" });
    const groups = within(menu).getAllByRole("group");
    expect(groups).toHaveLength(1);
    expect(groups[0]).toHaveAccessibleName("标题栏与容器");
    expect(within(menu).queryByRole("group", { name: "基本形状" })).not.toBeInTheDocument();
    fireEvent.click(within(groups[0]).getByRole("button", { name: "容器" }));
    expect(actions.insertSymbol).toHaveBeenCalledWith("container");
  });

  it("模板、图表接到素材栏，时间线打开选择器", () => {
    const {actions}=renderTab("insert");
    for(const [name,id] of [["模板","template"],["图表","chart"]] as const){
      fireEvent.click(screen.getByRole("button",{name}));
      expect(actions.openMaterials).toHaveBeenLastCalledWith(id);
    }
    fireEvent.click(screen.getByRole("button", {name:"时间线"}));
    expect(actions.openTimeline).toHaveBeenCalledOnce();
    fireEvent.click(screen.getByRole("button", {name:"地图"}));
    expect(actions.openMap).toHaveBeenCalledOnce();
    // Mermaid 绘图已经接上：能点，点了打开对话框
    const mermaid = screen.getByRole("button", { name: "Mermaid绘图" });
    expect(mermaid).toBeEnabled();
    expect(mermaid).not.toHaveAttribute("aria-haspopup");
  });

  it("点「Mermaid绘图」打开对话框", () => {
    const { actions } = renderTab("insert");
    fireEvent.click(screen.getByRole("button", { name: "Mermaid绘图" }));
    expect(actions.openMermaid).toHaveBeenCalledTimes(1);
  });

  it("「图片」主体：点一下走插入图片的动作，由它去选文件", () => {
    const { actions } = renderTab("insert");
    const button = screen.getByRole("button", { name: "图片" });
    expect(button).toBeEnabled();
    expect(button).not.toHaveAttribute("aria-haspopup");
    expect(button).toHaveTextContent("图片");
    fireEvent.click(button);
    expect(actions.insertImage).toHaveBeenCalledTimes(1);
    // 落点由动作自己算（可视区正中）：功能区不带参数
    expect(actions.insertImage).toHaveBeenCalledWith();
  });

  it("「二维码」是能点的大按钮（不带下拉箭头）：点一下打开插入二维码对话框", () => {
    const { actions } = renderTab("insert");
    const button = screen.getByRole("button", { name: "二维码" });
    expect(button).toBeEnabled();
    expect(button).not.toHaveAttribute("aria-haspopup");
    fireEvent.click(button);
    // 落点、尺寸与编码都在对话框里定：功能区只负责打开它
    expect(actions.openQrCode).toHaveBeenCalledTimes(1);
  });

  it("「字体符号」是特殊字符网格：对勾、箭头、数学、希腊字母都有，点一下插入", async () => {
    const { actions } = renderTab("insert");
    fireEvent.click(screen.getByRole("button", { name: "字体符号" }));
    const menu = await screen.findByRole("menu", { name: "字体符号" });
    for (const char of ["✓", "✔", "✗", "★", "☐", "→", "↑", "±", "≤", "∞", "α", "Ω"]) {
      expect(within(menu).getByRole("button", { name: char }), char).toBeInTheDocument();
    }
    fireEvent.click(within(menu).getByRole("button", { name: "✓" }));
    expect(actions.insertSymbolChar).toHaveBeenCalledWith("✓");
    await waitFor(() => expect(screen.queryByRole("menu")).not.toBeInTheDocument());
  });

  it("未插入日期时样式和位置可预览，选中创建日期后保留页码设置", async () => {
    const scene = testScene();
    const fields = {number:"total", align:"center",date:null,format:0,position:"top_right"} as const;
    scene.page.fields = fields;
    scene.date_labels = ["2026-12-19","19/12/2026"];
    const {actions} = renderTab("insert",{scene});
    fireEvent.click(screen.getByRole("button",{name:"日期"}));
    expect(isDisabled(screen.getByRole("menuitem",{name:"删除日期"}))).toBe(true);
    for (const name of ["样式","位置"]) {
      const parent=screen.getByRole("menuitem",{name});
      expect(isDisabled(parent)).toBe(false);
      fireEvent.mouseMove(parent);
      const rows = within(screen.getByRole("group",{name})).getAllByRole("menuitemradio");
      expect(rows.length).toBe(name==="样式"?2:6);
      for (const row of rows) {
        expect(isDisabled(row)).toBe(true);
        expect(row).toHaveAttribute("aria-checked","false");
        fireEvent.click(row);
      }
      expect(actions.page).not.toHaveBeenCalled();
    }
    fireEvent.mouseMove(screen.getByRole("menuitem",{name:"类型"}));
    fireEvent.click(await screen.findByRole("menuitemradio",{name:"创建日期"}));
    expect(actions.page).toHaveBeenCalledWith({kind:"set_page_fields",fields:{...fields,date:"created"}});
  });

  it("选区文字全部受保护时，切换文字方向不可用，独立竖排编辑器仍可打开", () => {
    const base = testScene();
    const { actions } = renderTab("insert", { scene: testScene({
      selection: { ids: ["e1"] },
      items: [{ ...base.items[0], id: "e1", protection: { text: true } }],
    }) });
    fireEvent.click(screen.getByRole("button", { name: "竖排文本更多选项" }));
    const toggle = screen.getByRole("menuitem", { name: "切换横排与竖排" });
    expect(isDisabled(toggle)).toBe(true);
    fireEvent.click(toggle);
    expect(actions.toggleVerticalText).not.toHaveBeenCalled();
    expect(isDisabled(screen.getByRole("menuitem", { name: "竖排文本" }))).toBe(false);
  });

  it("竖排文本能切换工具，无选区时禁用元素操作", () => {
    const {actions}=renderTab("insert");
    fireEvent.click(screen.getByRole("button",{name:"竖排文本"}));
    expect(actions.openVertical).toHaveBeenCalledOnce();
    fireEvent.click(screen.getByRole("button",{name:"竖排文本更多选项"}));
    fireEvent.click(screen.getByRole("menuitem",{name:"在画布上绘制竖排文本"}));
    expect(actions.toggleVerticalText).toHaveBeenCalledOnce();
    fireEvent.click(screen.getByRole("button",{name:"评论"}));
    expect(actions.toggleComments).toHaveBeenCalledOnce();
    for (const name of [
      "超链接",
      "附件",
      "注释",
    ]) {
      expect(screen.getByRole("button", { name }), name).toBeDisabled();
    }
  });

  it("超链接与注释箭头读取选择内容，标记可用的命令", () => {
    const scene=testScene({selection:{ids:["e1"],resizable:true,all_locked:false,grouped:false}});
    scene.items[0].link="https://example.com";
    scene.items[0].note="测试";
    const {actions}=renderTab("insert",{scene});
    fireEvent.click(screen.getByRole("button",{name:"附件"}));
    expect(actions.openAttachments).toHaveBeenCalledOnce();
    fireEvent.click(screen.getByRole("button",{name:"超链接更多选项"}));
    fireEvent.click(screen.getByRole("menuitem",{name:"鼠标点击事件映射"}));
    expect(actions.openLinkMapping).toHaveBeenCalledOnce();
    fireEvent.click(screen.getByRole("button",{name:"注释更多选项"}));
    expect(screen.getByRole("menuitem",{name:"插入注释"})).toBeEnabled();
    fireEvent.click(screen.getByRole("menuitem",{name:"注释显示设置"}));
    expect(screen.getByRole("menuitemradio",{name:"显示注释图标"})).toHaveAttribute("aria-checked","true");
    fireEvent.click(screen.getByRole("menuitemradio",{name:"展开注释内容"}));
    expect(actions.setView).toHaveBeenCalledWith({noteDisplay:"expand"});
  });

  it("超链接 / 注释：有选中时能点，各自打开对应的对话框", () => {
    const selected = testScene({
      selection: { ids: ["e1"], resizable: true, all_locked: false, grouped: false },
    });
    const { actions } = renderTab("insert", { scene: selected });
    for (const name of ["超链接", "注释"]) {
      expect(screen.getByRole("button", { name }), name).toBeEnabled();
    }
    fireEvent.click(screen.getByRole("button", { name: "超链接" }));
    expect(actions.openLinkDialog).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole("button", { name: "注释" }));
    expect(actions.openNoteDialog).toHaveBeenCalledTimes(1);
  });
});

describe("设计选项卡", () => {
  it("主题展开后支持键盘导航，选择后收起", () => {
    const {actions}=renderTab("design");
    const trigger=screen.getByRole("button", {name:"主题"});
    fireEvent.click(trigger);
    const menu=screen.getByRole("menu");
    expect(within(menu).getByRole("menuitemradio",{name:"商务蓝"})).toHaveFocus();
    const last=within(menu).getAllByRole("menuitemradio").at(-1)!;
    fireEvent.keyDown(document.activeElement!,{key:"End"});
    expect(last).toHaveFocus();
    fireEvent.click(last);
    expect(actions.applyTheme).toHaveBeenLastCalledWith("warm");
    expect(trigger).toHaveAttribute("aria-expanded","false");
  });

  it("美化菜单区分主题、布局预览、换色与直接整理，关闭后保留焦点", () => {
    const {actions} = renderTab("design");
    const trigger = screen.getByRole("button", {name:"一键美化更多选项"});
    const names = ["一键美化", "一键调整布局", "批量替换颜色", "一键整理"];
    for (const name of names) {
      fireEvent.click(trigger);
      const menu = within(screen.getByRole("menu"));
      const items = menu.getAllByRole("menuitem");
      expect(items.map(nameOf)).toEqual(names);
      expect(items[0]).toHaveFocus();
      fireEvent.keyDown(items[0], {key:"End"});
      expect(items[3]).toHaveFocus();
      fireEvent.click(menu.getByRole("menuitem", {name}));
      expect(trigger).toHaveAttribute("aria-expanded","false");
    }
    expect(actions.applyTheme).toHaveBeenCalledWith("violet");
    expect(actions.openLayout).toHaveBeenCalledTimes(1);
    expect(actions.openColorReplacement).toHaveBeenCalledTimes(1);
    expect(actions.arrange).toHaveBeenCalledWith({kind:"auto_layout",plan:{mode:"tree_down",gap:32}});
  });

  it("空页仍可美化，禁用依赖图形的三项", () => {
    renderTab("design", {scene: testScene({items:[]})});
    fireEvent.click(screen.getByRole("button", {name:"一键美化更多选项"}));
    const items = within(screen.getByRole("menu")).getAllByRole("menuitem");
    expect(items.map(isDisabled)).toEqual([false,true,true,true]);
  });

  it("一键美化：套用排在当前主题后面的下一套，到头循环", () => {
    const next = renderTab("design");
    fireEvent.click(screen.getByRole("button", { name: "一键美化" }));
    expect(next.actions.applyTheme).toHaveBeenCalledWith("violet");
    next.unmount();

    const wrap = renderTab("design", { theme: "warm" });
    fireEvent.click(screen.getByRole("button", { name: "一键美化" }));
    expect(wrap.actions.applyTheme).toHaveBeenCalledWith("business");
    wrap.unmount();

    // 没套过主题：从第一套开始
    const first = renderTab("design", { theme: null });
    fireEvent.click(screen.getByRole("button", { name: "一键美化" }));
    expect(first.actions.applyTheme).toHaveBeenCalledWith("business");
  });

  it("背景颜色：无背景色 + 色板，当前色高亮，取色走页面命令", async () => {
    const { actions } = renderTab("design", {
      scene: testScene({
        page: { ...testScene().page, background: INK },
      }),
    });
    const trigger = screen.getByRole("button", { name: "背景颜色" });
    expect(trigger).toHaveAttribute("aria-haspopup", "menu");
    fireEvent.click(trigger);
    const menu = await screen.findByRole("menu", { name: "背景颜色" });
    expect(within(menu).getByRole("menuitem", { name: "无背景色" })).not.toHaveAttribute(
      "aria-current",
    );
    expect(within(menu).getByRole("button", { name: INK })).toHaveAttribute("aria-pressed", "true");
    expect(within(menu).getByRole("button", { name: WHITE })).toHaveAttribute(
      "aria-pressed",
      "false",
    );
    fireEvent.click(within(menu).getByRole("button", { name: LIGHT_BLUE }));
    expect(actions.page).toHaveBeenLastCalledWith({ kind: "background", color: LIGHT_BLUE });
    // 没有背景色时「无背景色」是当前值
    await waitFor(() => expect(screen.queryByRole("menu")).not.toBeInTheDocument());
    fireEvent.click(trigger);
    const again = await screen.findByRole("menu", { name: "背景颜色" });
    expect(within(again).getByRole("menuitem", { name: "无背景色" })).not.toHaveAttribute(
      "aria-current",
    );
    fireEvent.click(within(again).getByRole("menuitem", { name: "无背景色" }));
    expect(actions.page).toHaveBeenLastCalledWith({ kind: "background", color: null });
  });

  it("背景颜色：没有背景色时「无背景色」高亮", async () => {
    renderTab("design");
    fireEvent.click(screen.getByRole("button", { name: "背景颜色" }));
    const menu = await screen.findByRole("menu", { name: "背景颜色" });
    expect(within(menu).getByRole("menuitem", { name: "无背景色" })).toHaveAttribute(
      "aria-current",
      "true",
    );
  });

  it("纯色背景只隐藏网格，不写入或清除纸张颜色", () => {
    const empty = renderTab("design");
    const solid = screen.getByRole("button", { name: "纯色背景" });
    expect(solid).toHaveAttribute("aria-pressed", "true");
    fireEvent.click(solid);
    expect(empty.actions.page).not.toHaveBeenCalled();
    expect(empty.actions.setView).not.toHaveBeenCalled();
    empty.unmount();

    const colored = renderTab("design", {
      scene: testScene({ page: { ...testScene().page, background: INK } }),
      view: { ...makeActions().view, grid: true },
    });
    const button = screen.getByRole("button", { name: "纯色背景" });
    expect(button).toHaveAttribute("aria-pressed", "false");
    fireEvent.click(button);
    expect(colored.actions.setView).toHaveBeenCalledWith({ grid: false });
    expect(colored.actions.page).not.toHaveBeenCalled();
  });

  it("页面设置：自动扩展的按下态读页面真实值，点一下翻转；页面适应到绘图", () => {
    const on = renderTab("design");
    const auto = screen.getByRole("button", { name: "自动扩展" });
    expect(auto).toHaveAttribute("aria-pressed", "true");
    fireEvent.click(auto);
    expect(on.actions.page).toHaveBeenLastCalledWith({ kind: "set_auto_expand", enabled: false });
    fireEvent.click(screen.getByRole("button", { name: "页面适应到绘图" }));
    expect(on.actions.page).toHaveBeenLastCalledWith({ kind: "fit_to_drawing" });
    on.unmount();

    renderTab("design", {
      scene: testScene({ page: { ...testScene().page, auto_expand: false } }),
    });
    expect(screen.getByRole("button", { name: "自动扩展" })).toHaveAttribute(
      "aria-pressed",
      "false",
    );
  });

  it("页面设置保持草稿，Esc 先退列表再退窗口，重开后只在确定时合并提交", () => {
    const { actions } = renderTab("design");
    const open = screen.getByRole("button", {name:"页面设置"});
    fireEvent.click(open);
    const combo = (name:string) => screen.getByRole("combobox", {name});
    expect(combo("预设页面大小")).toHaveTextContent("A4 sheet, 210 毫米 x 297 毫米");
    fireEvent.click(combo("预设页面大小"));
    fireEvent.keyDown(combo("预设页面大小"), {key:"End"});
    fireEvent.keyDown(combo("预设页面大小"), {key:"Escape"});
    expect(screen.queryByRole("listbox")).toBeNull();
    expect(combo("预设页面大小")).toHaveTextContent("A4 sheet");
    fireEvent.keyDown(window, {key:"Escape"});
    expect(open).toHaveFocus();
    expect(actions.page).not.toHaveBeenCalled();
    fireEvent.click(open);
    fireEvent.click(screen.getByRole("radio", {name:"自定义大小"}));
    fireEvent.click(combo("单位"));
    fireEvent.click(screen.getByRole("option", {name:"厘米"}));
    const width=screen.getByRole("spinbutton",{name:"宽度"});
    expect(width).toHaveValue(21);
    fireEvent.change(width,{target:{value:"0"}});
    expect(screen.getByRole("button",{name:"确定"})).toBeDisabled();
    fireEvent.change(width,{target:{value:"12.7"}});
    fireEvent.click(screen.getByRole("radio",{name:"所有页面"}));
    fireEvent.click(screen.getByRole("tab",{name:"跳线样式"}));
    fireEvent.click(combo("设置跳线逻辑"));
    fireEvent.click(screen.getByRole("option",{name:"显示在水平线条上"}));
    fireEvent.click(combo("交点样式"));
    expect(screen.getAllByRole("option")).toHaveLength(6);
    fireEvent.click(screen.getByRole("option",{name:"三面"}));
    fireEvent.click(screen.getByRole("button",{name:"确定"}));
    expect(actions.page).toHaveBeenCalledTimes(1);
    expect(actions.page).toHaveBeenCalledWith(expect.objectContaining({
      kind:"setup",all:true,line_jump:"three_side",height:expect.closeTo(360),
      setup:{scale:1,rule:"horizontal",paper:null},
    }));
  });

  it("方向是大按钮下拉：换成纵向时宽高对调", async () => {
    const { actions } = renderTab("design");
    const trigger = screen.getByRole("button", { name: "方向" });
    expect(trigger).toHaveAttribute("aria-haspopup", "menu");
    expect(trigger).toHaveTextContent("方向");
    fireEvent.click(trigger);
    const menu = await screen.findByRole("menu", { name: "方向" });
    expect(within(menu).getByRole("button", { name: "横向" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    fireEvent.click(within(menu).getByRole("button", { name: "纵向" }));
    expect(actions.page).toHaveBeenLastCalledWith({ kind: "resize", width: 595, height: 842 });
  });

  it("页面大小是大按钮下拉：全部纸型 + 自定义页面大小，当前纸型高亮", async () => {
    const { actions } = renderTab("design");
    fireEvent.click(screen.getByRole("button", { name: "页面大小" }));
    const menu = await screen.findByRole("menu", { name: "页面大小" });
    const options = within(menu).getAllByRole("option");
    expect(options.length).toBeGreaterThan(65);
    expect(options.map((option) => option.getAttribute("aria-label"))).toEqual(expect.arrayContaining([
      "A0","A1","A2","A3","A4","A5","A6","B0","B1","B2","B3","B4","B5","B6","Letter","Legal","Tabloid","Letter Small","横版海报",
    ]));
    expect(within(menu).getByRole("option", { name: "A4" })).toHaveFocus();
    expect(within(menu).getByRole("option", { name: "A4" })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    const custom = within(menu).getByRole("button", { name: "自定义页面大小…" });
    expect(custom).not.toHaveAttribute("aria-current");
    // 保持横向换成 A5：595×420
    fireEvent.click(within(menu).getByRole("option", { name: "A5" }));
    expect(actions.page).toHaveBeenLastCalledWith({ kind: "resize", width: 595, height: 420 });
  });

  it("页面大小：当前是自定义尺寸时高亮「自定义页面大小…」，点开能填宽高", async () => {
    const { actions } = renderTab("design", {
      scene: testScene({ page: { ...testScene().page, width: 1000, height: 700 } }),
    });
    fireEvent.click(screen.getByRole("button", { name: "页面大小" }));
    const menu = await screen.findByRole("menu", { name: "页面大小" });
    const custom = within(menu).getByRole("button", { name: "自定义页面大小…" });
    expect(custom).toHaveAttribute("aria-current", "true");
    for (const option of within(menu).getAllByRole("option")) {
      expect(option).not.toHaveAttribute("aria-selected", "true");
    }
    fireEvent.click(custom);
    const form = await screen.findByRole("group", { name: "自定义页面大小…" });
    const width = within(form).getByRole("textbox", { name: "宽度" });
    expect(width).toHaveValue("1000");
    fireEvent.change(width, { target: { value: "1200" } });
    fireEvent.keyDown(width, { key: "Enter" });
    fireEvent.click(within(form).getByRole("button", { name: "应用" }));
    expect(actions.page).toHaveBeenLastCalledWith({ kind: "resize", width: 1200, height: 700 });
    await waitFor(() => expect(screen.queryByRole("menu")).not.toBeInTheDocument());
  });

  it("自定义页面大小：宽高卡在引擎允许的范围内（50–20000）", async () => {
    const { actions } = renderTab("design");
    fireEvent.click(screen.getByRole("button", { name: "页面大小" }));
    const menu = await screen.findByRole("menu", { name: "页面大小" });
    fireEvent.click(within(menu).getByRole("button", { name: "自定义页面大小…" }));
    const form = await screen.findByRole("group", { name: "自定义页面大小…" });
    const height = within(form).getByRole("textbox", { name: "高度" });
    fireEvent.change(height, { target: { value: "10" } });
    fireEvent.keyDown(height, { key: "Enter" });
    fireEvent.click(within(form).getByRole("button", { name: "应用" }));
    expect(actions.page).toHaveBeenLastCalledWith({ kind: "resize", width: 842, height: 50 });
  });

  it("颜色：列出当前主题的配色方案，当前方案高亮，选了带方案套用", async () => {
    const { actions } = renderTab("design");
    const trigger = screen.getByRole("button", { name: "颜色" });
    expect(trigger).toBeEnabled();
    expect(trigger).toHaveAttribute("aria-haspopup", "menu");
    fireEvent.click(trigger);
    const menu = await screen.findByRole("menu", { name: "颜色" });
    // 小标题是当前主题的名字
    expect(within(menu).getByText("商务蓝")).toBeInTheDocument();
    const light = within(menu).getByRole("menuitem", { name: "浅色" });
    const dark = within(menu).getByRole("menuitem", { name: "深色" });
    // 替身里当前是第 0 组（浅色）
    expect(light).toHaveAttribute("aria-current", "true");
    expect(dark).not.toHaveAttribute("aria-current");
    fireEvent.click(dark);
    expect(actions.applyTheme).toHaveBeenLastCalledWith("business", 1);
    await waitFor(() => expect(screen.queryByRole("menu")).not.toBeInTheDocument());
  });

  it("颜色：文档未指定且目录里缺少默认主题时禁用并提示「先选一个主题」，不带下拉箭头", () => {
    renderTab("design", { theme: null, themeScheme: 0 });
    const color = screen.getByRole("button", { name: "颜色" });
    expect(color).toBeDisabled();
    expect(color).not.toHaveAttribute("aria-haspopup");
    expect(color.parentElement?.getAttribute("title")).toBe("先选一个主题");
  });

  it("连接线预览分两列，键盘沿同列移动，只改默认样式", async () => {
    const saveStyleDefault = vi.fn().mockResolvedValue(true);
    const { actions } = renderTab("design", {
      scene:testScene({connector_defaults:{kind:"orthogonal",width:1,dash:"solid",end_arrow:"triangle"}}),
      saveStyleDefault,
    });
    fireEvent.click(screen.getByRole("button",{name:"连接线"}));
    const lines=screen.getAllByRole("menuitemradio");
    expect(lines).toHaveLength(12);
    expect(lines[0]).toHaveFocus();
    expect(lines[0]).toHaveAttribute("aria-checked","true");
    fireEvent.keyDown(lines[0],{key:"ArrowDown"});
    expect(lines[2]).toHaveFocus();
    fireEvent.click(lines[2]);
    await waitFor(()=>expect(screen.queryByRole("menu")).toBeNull());
    expect(saveStyleDefault).toHaveBeenCalledWith({kind:"connector",style:{
      kind:"orthogonal",width:1.5,dash:"dash",end_arrow:"open",
    }});
    expect(actions.setStyle).not.toHaveBeenCalled();
  });

  it("文本显示当前与本机字体，搜索后确定，保存失败保留菜单", async () => {
    const saveStyleDefault=vi.fn().mockResolvedValue(false);
    const {actions}=renderTab("design",{fonts:["Test Serif","Test Sans"],saveStyleDefault});
    fireEvent.click(screen.getByRole("button",{name:"文本"}));
    expect(actions.loadFonts).toHaveBeenCalledOnce();
    const input=screen.getByRole("searchbox");
    fireEvent.change(input,{target:{value:"serif"}});
    expect(screen.getAllByRole("menuitemradio")).toHaveLength(1);
    fireEvent.keyDown(input,{key:"Enter"});
    expect(saveStyleDefault).toHaveBeenCalledWith({kind:"font",family:"Test Serif"});
    await waitFor(()=>expect(screen.getByRole("menuitemradio")).toHaveAttribute("aria-disabled","false"));
    expect(actions.setTextStyle).not.toHaveBeenCalled();
  });
});

describe("视图选项卡", () => {
  it("缩放列表保留八档，下方命令与状态栏共用视角切换", () => {
    const scene = testScene({
      selection: { ids: ["e1"], resizable: true, all_locked: false, grouped: false },
      content_bounds: {x: 0, y: 0, width: 200, height: 100},
    });
    const { actions } = renderTab("view", { scene, canRestoreView: true });
    for (const [name, target] of [["放大到选区", "selection"], ["适应全部内容", "content"], ["返回原视角", "previous"]]) {
      fireEvent.click(screen.getByRole("button", { name: "缩放预设" }));
      expect(screen.getAllByRole("option")).toHaveLength(8);
      fireEvent.click(screen.getByRole("menuitem", {name}));
      expect(actions.frameView).toHaveBeenLastCalledWith(target);
      expect(screen.queryByRole("menu", { name: "缩放预设" })).toBeNull();
    }
    expect(actions.setZoom).not.toHaveBeenCalled();
  });

  it("缩放整键打开下拉，只有点选才改变缩放", async () => {
    const { actions } = renderTab("view", { zoom: 1 });
    expect(screen.queryByRole("button", { name: "缩小" })).toBeNull();
    expect(screen.getByRole("button", { name: "缩放预设" })).toHaveTextContent("缩放");
    expect(actions.setZoom).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "缩放预设" }));
    const menu = await screen.findByRole("menu", { name: "缩放预设" });
    expect(
      within(menu)
        .getAllByRole("option")
        .map((option) => option.textContent),
    ).toEqual(["400%", "200%", "150%", "125%", "100%", "75%", "50%", "25%"]);
    expect(within(menu).getByRole("option", { name: "100%" })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    fireEvent.click(within(menu).getByRole("option", { name: "150%" }));
    expect(actions.setZoom).toHaveBeenLastCalledWith(1.5);
  });

  it("当前缩放不是预设档时没有高亮项", async () => {
    renderTab("view", { zoom: 0.96 });
    fireEvent.click(screen.getByRole("button", { name: "缩放预设" }));
    const menu = await screen.findByRole("menu", { name: "缩放预设" });
    for (const option of within(menu).getAllByRole("option")) {
      expect(option).not.toHaveAttribute("aria-selected", "true");
    }
  });

  it("背景视图：淡化页面内容，并把功能区带到「设计」（背景颜色与页面设置在那里）", () => {
    const { actions } = renderTab("view");
    const background = screen.getByRole("button", { name: "背景视图" });
    expect(background).toHaveAttribute("aria-pressed", "false");
    fireEvent.click(background);
    expect(actions.setView).toHaveBeenCalledWith({ background: true });
    expect(actions.selectRibbonTab).toHaveBeenCalledWith("design");
    expect(actions.openPanel).not.toHaveBeenCalled();
  });

  it("普通视图：按下态按当前视图算", () => {
    const { actions } = renderTab("view", { view: { ...makeActions().view, background: true } });
    expect(screen.getByRole("button", { name: "背景视图" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    const normal = screen.getByRole("button", { name: "普通视图" });
    expect(normal).toHaveAttribute("aria-pressed", "false");
    fireEvent.click(normal);
    expect(actions.setView).toHaveBeenCalledWith({ background: false });
  });

  it("显示开关照常作用；自动扩展按页面真实值显示", () => {
    const { actions } = renderTab("view");
    const ruler = screen.getByRole("checkbox", { name: "标尺" });
    expect(ruler).toHaveAttribute("aria-checked", "true");
    fireEvent.click(ruler);
    expect(actions.setView).toHaveBeenLastCalledWith({ ruler: false });
    const auto = screen.getByRole("checkbox", { name: "自动扩展" });
    expect(auto).toHaveAttribute("aria-checked", "true");
    fireEvent.click(auto);
    expect(actions.page).toHaveBeenLastCalledWith({ kind: "set_auto_expand", enabled: false });
  });

  it("幻灯片三个入口与页宽 / 整页照常", () => {
    const { actions } = renderTab("view");
    fireEvent.click(screen.getByRole("button", { name: "从首页开始" }));
    fireEvent.click(screen.getByRole("button", { name: "从当前页开始" }));
    fireEvent.click(screen.getByRole("button", { name: "自定义幻灯片" }));
    expect(actions.present).toHaveBeenNthCalledWith(1, "first");
    expect(actions.present).toHaveBeenNthCalledWith(2, "current");
    expect(actions.openCustomSlideshow).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole("button", { name: "页宽" }));
    fireEvent.click(screen.getByRole("button", { name: "整页" }));
    expect(actions.fitWidth).toHaveBeenCalledTimes(1);
    expect(actions.fitPage).toHaveBeenCalledTimes(1);
  });

  it("显示组八项、流向开关与预览和页面导航器的分工", () => {
    const { actions } = renderTab("view");
    expect(screen.getAllByRole("checkbox").map(el=>el.textContent)).toEqual([
      "标尺","分页符","参考线","页边距","网格线","自动扩展","动作按钮","极速连接模式","流向动效"
    ]);
    fireEvent.click(screen.getByRole("checkbox",{name:"流向动效"}));
    expect(actions.setView).toHaveBeenCalledWith({animateFlow:true,highlightFlow:true});
    expect(screen.getByRole("button",{name:"更多视图选项"})).toHaveTextContent("更多视图选项");
    fireEvent.click(screen.getByRole("button", { name: "页面预览" }));
    expect(actions.togglePagePreview).toHaveBeenCalledOnce();
    expect(actions.setPageNav).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "更多视图选项" }));
    fireEvent.click(screen.getByRole("menuitemcheckbox", { name: "粘附" }));
    expect(actions.setView).toHaveBeenCalledWith({snap:false});
  });

  it("网格和页边距主按钮直接展开设置，角标打开有确认步骤的对话框", () => {
    const { actions } = renderTab("view");
    const trigger = screen.getByRole("button", { name: "网格和页边距" });
    fireEvent.click(trigger);
    expect(actions.setView).not.toHaveBeenCalled();
    const popup = within(screen.getByRole("menu", { name: "网格和页边距" }));
    expect(popup.getByLabelText("根据标尺自动计算")).toBeDisabled();
    expect(popup.getByLabelText("页边距（左）")).toHaveValue("10.00");
    fireEvent.click(popup.getByLabelText("显示背景网格线"));
    expect(actions.setView).toHaveBeenCalledWith({grid: true});
    fireEvent.click(trigger);
    fireEvent.click(screen.getByRole("button", { name: "打开网格和页边距设置" }));
    expect(actions.openGridSetup).toHaveBeenCalledOnce();
  });

  it("幻灯片方案下拉：保存过方案才出现，选一套直接放映；页面全删光的不出现", async () => {
    const none = renderTab("view");
    expect(screen.queryByRole("button", { name: "放映方案" })).not.toBeInTheDocument();
    none.unmount();

    const { actions } = renderTab("view", {
      slideshows: [
        { id: "s1", name: "汇报", pages: [2, 0] },
        { id: "s2", name: "空的", pages: [] },
      ],
    });
    fireEvent.click(screen.getByRole("button", { name: "放映方案" }));
    const menu = await screen.findByRole("menu", { name: "放映方案" });
    expect(within(menu).getByRole("menuitem", { name: "汇报" })).toBeInTheDocument();
    expect(within(menu).queryByRole("menuitem", { name: "空的" })).not.toBeInTheDocument();
    fireEvent.click(within(menu).getByRole("menuitem", { name: "汇报" }));
    expect(actions.presentSlideshow).toHaveBeenCalledWith([2, 0]);
    // 单独的「放映方案」入口与「自定义幻灯片」都还在
    expect(screen.getByRole("button", { name: "自定义幻灯片" })).toBeInTheDocument();
  });

  it("单位（设计 → 页面设置）：四个单位单选，当前值打勾，选了记成本地偏好", async () => {
    const { actions } = renderTab("design");
    fireEvent.click(screen.getByRole("button", { name: "单位" }));
    const menu = await screen.findByRole("menu", { name: "单位" });
    expect(within(menu).getByRole("menuitemradio", { name: "毫米" })).toHaveAttribute(
      "aria-checked",
      "true",
    );
    fireEvent.click(within(menu).getByRole("menuitemradio", { name: "英寸" }));
    expect(actions.setRulerUnit).toHaveBeenLastCalledWith("in");
  });

  it("视图里的页面设置与设计共用：方向、页面大小都是大按钮下拉", () => {
    renderTab("view");
    expect(screen.getByRole("button", { name: "方向" })).toHaveAttribute("aria-haspopup", "menu");
    expect(screen.getByRole("button", { name: "页面大小" })).toHaveAttribute(
      "aria-haspopup",
      "menu",
    );
    // 视图选项卡里自动扩展是「显示」组的勾选项，不再单列一个按钮
    expect(screen.queryByRole("button", { name: "自动扩展" })).not.toBeInTheDocument();
    // 跳线样式 / 单位只在设计选项卡里有
    expect(screen.queryByRole("button", { name: "跳线样式" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "单位" })).not.toBeInTheDocument();
  });
});

describe("符号选项卡", () => {
  it("预定义库打开符号库目录对话框；新建库调用创建动作", () => {
    const { actions } = renderTab("symbols");
    fireEvent.click(screen.getByRole("button", { name: "预定义库" }));
    expect(actions.openLibraryDialog).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole("button", { name: "新建库" }));
    expect(actions.newLibrary).toHaveBeenCalledOnce();
  });

  it("「选择」是切换按钮：从别的工具切回选择，按下态跟着工具走", () => {
    const text = renderTab("symbols", { tool: "text" });
    const select = screen.getByRole("button", { name: "选择" });
    expect(select).toHaveAttribute("aria-pressed", "false");
    fireEvent.click(select);
    expect(text.actions.setTool).toHaveBeenCalledWith("select");
    text.unmount();

    renderTab("symbols", { tool: "select" });
    expect(screen.getByRole("button", { name: "选择" })).toHaveAttribute("aria-pressed", "true");
  });

  it("空选区及锁定时，符号工具的主体和下拉都不能触发",()=>{
    for(const locked of [false,true]){
      const scene=testScene({selection:locked?{ids:["e1"]}:null});
      scene.items[0].locked=locked;
      const {unmount,actions}=renderTab("symbols",{scene});
      for(const name of ["文本工具","连接点工具","文本工具更多选项","连接点工具更多选项"]){
        const control=screen.getByRole("button",{name});
        expect(control).toBeDisabled();
        fireEvent.click(control);
      }
      expect(actions.setTool).not.toHaveBeenCalled();
      expect(screen.queryByRole("menu")).toBeNull();
      unmount();
    }
  });

  it("文本工具切到文本工具", () => {
    const { actions } = renderTab("symbols",{scene:testScene({selection:{ids:["e1"]}})});
    const text = screen.getByRole("button", { name: "文本工具" });
    expect(text).toHaveAttribute("aria-pressed", "false");
    expect(text).toBeEnabled();
    fireEvent.click(text);
    expect(actions.setTool).toHaveBeenCalledWith("text");
  });

  it("文本工具箭头只打开三项菜单，选中后各自进入独立模式",()=>{
    const {actions}=renderTab("symbols",{scene:testScene({selection:{ids:["e1"]}})});
    for(const [i,mode] of ["textFrame","shapeText","textAdjust"].entries()){
      fireEvent.click(screen.getByRole("button",{name:"文本工具更多选项"}));
      const rows=screen.getAllByRole("menuitem");
      expect(rows.map(row=>row.textContent)).toEqual(["添加带有控制点的文本框","在形状上添加文本框","文本框调整工具"]);
      fireEvent.click(rows[i]);
      expect(actions.setTool).toHaveBeenCalledTimes(i+1);
      expect(actions.setTool).toHaveBeenLastCalledWith(mode);
    }
  });
  it("连接点工具切换到连接点工具", () => {
    const { actions } = renderTab("symbols",{scene:testScene({selection:{ids:["e1"]}})});
    const port = screen.getByRole("button", { name: "连接点工具" });
    expect(port).toHaveAttribute("aria-pressed", "false");
    expect(port).toBeEnabled();
    fireEvent.click(port);
    expect(actions.setTool).toHaveBeenCalledWith("ports");
  });

  it("连接点下拉可以按轮廓等分，删除只对已有的自定义点可用", () => {
    const scene = testScene({ selection: { ids: ["e1"] } });
    const { actions } = renderTab("symbols", {scene});
    fireEvent.click(screen.getByRole("button",{name:"连接点工具更多选项"}));
    expect(screen.getByRole("menuitem",{name:"删除全部连接点"})).toBeDisabled();
    fireEvent.click(screen.getByRole("menuitem",{name:"自动添加连接点"}));
    fireEvent.click(screen.getByRole("menuitem",{name:"添加 8 等分连接点"}));
    expect(actions.editPorts).toHaveBeenCalledWith({kind:"distribute", id:"e1", count:8});
  });

  it("两排工具依次能选择对应形状，铅笔独立于连接线", () => {
    const { actions } = renderTab("symbols");
    const tools = screen.getByRole("tabpanel").querySelectorAll<HTMLButtonElement>("[data-symbol-tools] button");
    expect(Array.from(tools, nameOf)).toEqual(["矩形", "五边形", "五角星", "线条工具", "圆角矩形", "椭圆", "弧线", "螺旋线"]);
    for (const node of tools) fireEvent.click(node);
    fireEvent.click(screen.getByRole("button", { name: "铅笔工具" }));
    expect(vi.mocked(actions.setDrawTool).mock.calls.flat()).toEqual(["rectangle","pentagon","star5","line","rounded_rectangle","ellipse","quarter_arc","spiral","pencil"]);
  });

  it("单选图形能展开底部工作表",()=>{
    const scene=testScene({selection:{ids:["e1"]}});
    const {actions}=renderTab("symbols",{scene});
    fireEvent.click(screen.getByRole("button",{name:"符号数据"}));
    expect(actions.toggleSymbolSheet).toHaveBeenCalledOnce();
  });

  it("单选图形从符号页存到我的库", () => {
    const scene = testScene({ selection: { ids: ["e1"] } });
    const { actions } = renderTab("symbols", { scene });
    fireEvent.click(screen.getByRole("button", { name: "保存符号" }));
    expect(actions.saveSelectionAsSymbol).toHaveBeenCalledOnce();
  });

  it("闭合图形选区的六种运算分别交给引擎",()=>{
    const scene = testScene({ selection:{ids:["e1","e2"],can_boolean:true} });
    const {actions}=renderTab("symbols",{scene});
    for(const [name,operation] of [["联合","union"],["合并","combine"],["剪除顶层","clip_top"],["拆分","split"],["相交","intersect"],["剪除底层","clip_bottom"]]){
      fireEvent.click(screen.getByRole("button",{name}));
      expect(actions.arrange).toHaveBeenLastCalledWith({kind:"boolean",operation});
    }
  });

  it("钢笔与四种锚点工具可先选工具再点图形", () => {
    const {actions} = renderTab("symbols");
    for(const [name,tool] of [["钢笔工具","penTool"],["移动锚点","moveAnchor"],["添加锚点","addAnchor"],["删除锚点","deleteAnchor"],["转换锚点类型","convertAnchor"]]){
      fireEvent.click(screen.getByRole("button",{name}));
      expect(actions.setTool).toHaveBeenLastCalledWith(tool);
    }
  });

  it("空选区可以从图库创建智能形状，已有不合格选区时禁用", () => {
    const empty = renderTab("symbols");
    fireEvent.click(screen.getByRole("button", {name: "创建智能形状"}));
    expect(empty.actions.openSmartShape).toHaveBeenCalledOnce();
    empty.unmount();
    renderTab("symbols", { scene: testScene({selection: {ids: ["x"]}}) });
    expect(screen.getByRole("button", {name: "创建智能形状"})).toBeDisabled();
  });

  it("空选区布尔操作六项、符号数据、保存符号禁用", () => {
    renderTab("symbols");
    for (const name of [
      "联合",
      "合并",
      "剪除顶层",
      "拆分",
      "相交",
      "剪除底层",
      "符号数据",
      "保存符号",
    ]) {
      expect(screen.getByRole("button", { name }), name).toBeDisabled();
    }
  });
});

describe("高级选项卡", () => {
  it("查找和替换打开对话框", () => {
    const { actions } = renderTab("advanced");
    fireEvent.click(screen.getByRole("button", { name: "查找和替换" }));
    expect(actions.openFindReplace).toHaveBeenCalledTimes(1);
  });

  it("形状统计：独立对话框列出每一页的图形 / 连接线 / 文字 / 图片数量与合计（数字来自引擎）", async () => {
    const stats = [
      { index: 0, name: "页面-1", shapes: 3, connectors: 2, texts: 1, images: 2 },
      { index: 1, name: "页面-2", shapes: 1, connectors: 0, texts: 2, images: 0 },
    ];
    const { actions } = renderTab("advanced", { pageStats: vi.fn(() => Promise.resolve(stats)) });
    expect(actions.pageStats).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "形状统计" }));
    const menu = await screen.findByRole("dialog", { name: "形状数量统计" });
    expect(screen.getByRole("button",{name:"形状统计"})).not.toHaveAttribute("aria-haspopup");
    fireEvent.click(within(menu).getByRole("button",{name:"各页统计"}));
    expect(actions.pageStats).toHaveBeenCalledTimes(1);
    const table = within(menu).getByRole("table");
    const rows = within(table)
      .getAllByRole("row")
      .map((row) => [...row.querySelectorAll("th, td")].map((cell) => cell.textContent));
    expect(rows).toEqual([
      ["页面", "图形", "连接线", "文字", "图片"],
      ["页面-1", "3", "2", "1", "2"],
      ["页面-2", "1", "0", "2", "0"],
      ["合计", "4", "2", "3", "2"],
    ]);
  });

  it("历史版本管理当前文档的快照，文件恢复单独打开自动保存列表", () => {
    const { files } = renderTab("advanced");
    fireEvent.click(screen.getByRole("button", { name: "历史版本" }));
    expect(files.manage).toHaveBeenCalledWith(false);
    fireEvent.click(screen.getByRole("button", { name: "文件恢复" }));
    expect(files.recover).toHaveBeenCalledOnce();
  });

  it("形状数据直接切换属性面板，不显示下拉", () => {
    const {actions}=renderTab("advanced");
    const button=screen.getByRole("button",{name:"形状数据"});
    expect(button).not.toHaveAttribute("aria-haspopup");
    fireEvent.click(button);
    expect(actions.openPanel).toHaveBeenCalledWith("properties");
  });

  it("截取屏幕分离按钮主区直接选屏，下拉独立选择本地图片",async()=>{
    const {actions}=renderTab("advanced");
    fireEvent.click(screen.getByRole("button",{name:"截取屏幕"}));
    expect(actions.openCapture).toHaveBeenCalledWith();
    fireEvent.click(screen.getByRole("button",{name:"截取屏幕更多选项"}));
    expect(actions.openCapture).toHaveBeenCalledTimes(1);
    fireEvent.click(await screen.findByText("标注本地图片…"));
    expect(actions.openCapture).toHaveBeenLastCalledWith(true);
  });

  it("文件加密和拼写检查分别打开对应工具", () => {
    const {files,actions}=renderTab("advanced");
    fireEvent.click(screen.getByRole("button",{name:"文件加密"}));
    expect(files.protect).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole("button",{name:"拼写检查"}));
    expect(actions.openSpelling).toHaveBeenCalledTimes(1);
  });
});
