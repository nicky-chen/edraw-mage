import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { mocks } = vi.hoisted(() => {
  /** 目录里的一个模板：缩略图是一块 rect，记下自己的标识与宽高，方便断言。 */
  const summary = (id: string, width = 200, height = 100) => ({
    id,
    width,
    height,
    thumbnail: `<rect data-tpl="${id}" width="${width}" height="${height}" />`,
  });
  /** 模板目录替身：精选推荐 5 张；流程图分 4 个子分类（同一个模板可以出现在多个子分类里）+ 一个空子分类；
   *  思维导图没有「全部」；图表的「全部」是空的；组织结构图整类没有模板。 */
  const catalog: TemplateCatalog = {
    categories: [
      {
        id: "featured",
        subcategories: [
          {
            id: "all",
            templates: ["weekly", "order", "release", "leave", "support"].map((id) =>
              summary(id, 842, 595),
            ),
          },
        ],
      },
      {
        id: "flowchart",
        subcategories: [
          {
            id: "all",
            templates: [summary("fx_basic"), summary("fx_swim"), summary("fx_event")],
          },
          { id: "basic", templates: [summary("fx_basic")] },
          { id: "creative", templates: [summary("fx_creative")] },
          { id: "swimlane", templates: [summary("fx_swim")] },
          { id: "audit", templates: [] },
        ],
      },
      {
        id: "mindmap",
        subcategories: [{ id: "tree", templates: [summary("mx_tree", 595, 842)] }],
      },
      {
        id: "chart",
        subcategories: [
          { id: "all", templates: [] },
          { id: "bar", templates: [summary("cx_bar")] },
        ],
      },
      { id: "org", subcategories: [] },
    ],
  };
  return {
    catalog,
    mocks: {
      templateCatalog: vi.fn<typeof TemplateCatalogFn>(() => Promise.resolve(catalog)),
    },
  };
});

vi.mock("@/lib/ipc", () => ({
  IpcError: class IpcError extends Error {
    code: string;
    constructor(code: string, message: string) {
      super(message);
      this.code = code;
    }
  },
  templateCatalog: mocks.templateCatalog,
}));

import { IpcError } from "@/lib/ipc";
import type { templateCatalog as TemplateCatalogFn } from "@/lib/ipc";
import type { TemplateCatalog } from "@/lib/types/bindings/TemplateCatalog";
import { changeLanguage } from "@/i18n";
import { StartPage, type StartPageProps } from "./StartPage";

const FEATURED_NAMES = [
  "项目周报流程",
  "订单处理流程",
  "系统上线流程",
  "请假审批流程",
  "客户支持流程",
];

/** 「精选模板」标题下面那一片网格（分类视图里模板 / 空白 / 社区卡都在这里）。 */
function featuredGrid(): HTMLElement {
  const heading = screen.getByRole("heading", { name: "精选模板" });
  const grid = heading.parentElement?.nextElementSibling;
  if (!(grid instanceof HTMLElement)) throw new Error("精选模板的网格没有渲染出来");
  return grid;
}

/** 横幅上的一级分类按钮（按从左到右）。横幅 = 搜索框所在的区块，分类行是它的最后一行。 */
function categoryBar(): string[] {
  const bar = screen.getByRole("search").parentElement?.lastElementChild;
  if (!(bar instanceof HTMLElement)) throw new Error("分类横幅没有渲染出来");
  return within(bar)
    .getAllByRole("button")
    .map((button) => button.getAttribute("aria-label") ?? button.textContent ?? "");
}

describe("首页", () => {
  const callbacks = {
    onNew: vi.fn(),
    onOpen: vi.fn(),
    onOpenSettings: vi.fn(),
    onCheckUpdate: vi.fn(),
    onOpenTemplate: vi.fn<(template: string) => Promise<void>>(),
    onHelpCenter: vi.fn(),
  };
  /** jsdom 没有 scrollIntoView：记下谁被要求滚动。 */
  let scrollIntoView: ReturnType<typeof vi.fn>;

  const renderPage = (overrides: Partial<StartPageProps> = {}) => {
    const props: StartPageProps = { ...callbacks, ...overrides };
    const view = render(<StartPage {...props} />);
    return { ...view, props };
  };
  /** 等目录到位（fx_basic 只存在于目录里）。 */
  const loaded = () => screen.findByRole("button", { name: "fx_basic" });

  beforeEach(async () => {
    await changeLanguage("zh");
    window.localStorage.setItem("language", "zh");
    window.localStorage.removeItem("start.favoriteTemplates");
    window.localStorage.removeItem("start.recentTemplates");
    for (const fn of Object.values(callbacks)) fn.mockReset();
    callbacks.onOpenTemplate.mockResolvedValue(undefined);
    mocks.templateCatalog.mockReset();
    scrollIntoView = vi.fn();
    Element.prototype.scrollIntoView = scrollIntoView as unknown as Element["scrollIntoView"];
  });
  afterEach(() => {
    delete (Element.prototype as { scrollIntoView?: unknown }).scrollIntoView;
  });

  it("进入首页取一次目录：横幅只摆有模板的分类，子分类卡片与网格都来自目录", async () => {
    renderPage();
    // 目录到位前不白屏：横幅是全部一级分类，标题照常
    expect(screen.getByRole("button", { name: "常用图示" })).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "流程图" })).toBeInTheDocument();

    await loaded();
    expect(mocks.templateCatalog).toHaveBeenCalledTimes(1);
    // 缩略图的显示比例：默认页面等比放进 216×136 的缩略卡片
    expect(mocks.templateCatalog.mock.calls[0]?.[0].zoom).toBeCloseTo(
      Math.min(216 / 842, 136 / 595),
      6,
    );

    // 横幅：只留目录里有模板的分类，顺序照参考软件的首页；空分类（组织结构图）与目录里没有的不摆
    expect(categoryBar()).toEqual(["精选推荐", "AI", "流程图", "思维导图", "图表"]);
    for (const name of ["组织结构图", "常用图示", "网络图"]) {
      expect(screen.queryByRole("button", { name })).not.toBeInTheDocument();
    }
    // 流程图默认选「全部」；子分类卡片是目录给的，不是固定的 11 张
    expect(screen.getByRole("button", { name: "全部" })).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByRole("button", { name: "泳道图" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "数据流程图" })).not.toBeInTheDocument();
    // 网格是「全部」下的模板
    for (const id of ["fx_basic", "fx_swim", "fx_event"]) {
      expect(screen.getByRole("button", { name: id })).toBeInTheDocument();
    }
    expect(screen.queryByRole("button", { name: "fx_creative" })).not.toBeInTheDocument();
  });

  it("从分类行末可聚焦更多，选中外溢分类后显示当前名称且不创建文档", async () => {
    const categories = Array.from({ length: 9 }, (_, i) => ({
      id: i === 0 ? "flowchart" : "绘图类别" + i,
      subcategories: [
        { id: "all", templates: [{ id: "sample" + i, width: 200, height: 100, thumbnail: "<rect/>" }] },
      ],
    }));
    mocks.templateCatalog.mockResolvedValueOnce({ categories });
    renderPage();
    const last = await screen.findByRole("button", { name: "绘图类别7" });
    const more = screen.getByRole("combobox");
    act(() => last.focus());
    fireEvent.keyDown(last, { key: "ArrowRight" });
    expect(more).toHaveFocus();
    expect(fireEvent.keyDown(more, { key: "ArrowDown" })).toBe(true);
    fireEvent.change(more, { target: { value: "绘图类别8" } });
    expect(more.parentElement).toHaveAttribute("title", "绘图类别8");
    expect(screen.getByRole("button", { name: "sample8" })).toBeInTheDocument();
    expect(callbacks.onNew).not.toHaveBeenCalled();
    expect(callbacks.onOpenTemplate).not.toHaveBeenCalled();
    fireEvent.click(last);
    expect(more.parentElement).not.toHaveAttribute("title", "绘图类别8");
  });

  it("模板聚焦、预览翻页和搜索键盘操作不会提前创建文档", async () => {
    renderPage();
    const first = await loaded();
    act(() => first.focus());
    fireEvent.keyDown(first, { key: "ArrowRight" });
    const second = screen.getByRole("button", {name:"fx_swim"});
    expect(second).toHaveFocus();
    fireEvent.keyDown(second, {key:" "});
    expect(screen.getByRole("dialog",{name:"fx_swim"})).toBeInTheDocument();
    fireEvent.keyDown(window,{key:"ArrowRight"});
    const last = screen.getByRole("dialog",{name:"fx_event"});
    expect(within(last).getByRole("button",{name:"下一张模板"})).toBeDisabled();
    fireEvent.keyDown(window,{key:"Escape"});
    expect(second).toHaveFocus();
    fireEvent.keyDown(second, { key: "ArrowLeft" });
    await act(async () => new Promise<void>(resolve => requestAnimationFrame(() => resolve())));
    expect(first).toHaveFocus();
    const search=screen.getByRole("searchbox");
    fireEvent.change(search,{target:{value:"fx_"}});
    fireEvent.keyDown(search,{key:"ArrowDown"});
    expect(screen.getByRole("button",{name:"fx_basic"})).toHaveFocus();
    fireEvent.click(screen.getByRole("button",{name:"预览fx_basic"}));
    expect(callbacks.onOpenTemplate).not.toHaveBeenCalled();
    await act(async () => fireEvent.click(screen.getByRole("button",{name:"使用模板"})));
    expect(callbacks.onOpenTemplate).toHaveBeenCalledExactlyOnceWith("fx_basic");
  });

  it("收藏支持跨分类取回，预览和比较不写入最近使用", async () => {
    renderPage();
    const first = await loaded();
    const click = (name: string) => fireEvent.click(screen.getByRole("button", { name }));
    fireEvent.keyDown(first, { key: " " });
    click("收藏「fx_basic」");
    click("放大预览");
    expect(document.querySelector(".template-magnified")).not.toBeNull();
    click("对比模板");
    const compare = screen.getByRole("dialog", { name: "fx_swim" });
    expect(within(compare).getByText("fx_basic")).toBeVisible();
    click("结束对比");
    fireEvent.keyDown(window, {key:"Escape"});
    expect(callbacks.onOpenTemplate).not.toHaveBeenCalled();
    click("最近使用");
    expect(screen.getByText("使用过的模板会显示在这里。")).toBeVisible();
    click("收藏模板");
    expect(screen.queryByRole("button", { name:"fx_swim" })).toBeNull();
    await act(async () => { click("fx_basic"); });
    click("最近使用");
    expect(screen.getByRole("button",{name:"fx_basic"})).toBeVisible();
    click("收藏模板");
    click("取消收藏「fx_basic」");
    expect(screen.getByText(/在模板上点击星标/)).toBeVisible();
  });

  it("分类与子分类卡片是带选中态的按钮", async () => {
    renderPage();
    await loaded();
    const pressed = screen
      .getAllByRole("button", { pressed: true })
      .map((button) => button.textContent);
    expect(pressed).toEqual(["流程图", "全部"]);

    fireEvent.click(screen.getByRole("button", { name: "思维导图" }));
    expect(screen.getByRole("button", { name: "思维导图" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    expect(screen.getByRole("button", { name: "流程图" })).toHaveAttribute("aria-pressed", "false");
  });

  it("点子分类卡片只显示该子分类的模板，首尾是「新建空白绘图」与社区模板入口；「全部」回到全部", async () => {
    renderPage();
    await loaded();
    fireEvent.click(screen.getByRole("button", { name: "基本流程图" }));
    expect(screen.getByRole("button", { name: "基本流程图" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    expect(screen.getByRole("button", { name: "fx_basic" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "fx_swim" })).not.toBeInTheDocument();

    // 每个子分类的网格都是三段：空白卡 → 模板 → 社区模板入口
    const cards = within(featuredGrid()).getAllByRole("button");
    expect(cards.map((card) => card.textContent)).toEqual([
      "新建空白绘图",
      "fx_basic",
      "更多社区模板",
    ]);
    // 社区模板还没有来源：摆成不可用并说明来由
    expect(cards[2]).toHaveAttribute("aria-disabled", "true");
    expect(cards[2]).toHaveAttribute("title", "即将推出");
    fireEvent.click(cards[2]);
    expect(callbacks.onNew).not.toHaveBeenCalled();
    // 空白卡 = 新建空白文档
    fireEvent.click(cards[0]);
    expect(callbacks.onNew).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole("button", { name: "全部" }));
    expect(screen.getByRole("button", { name: "fx_swim" })).toBeInTheDocument();
    // 「全部」同样有空白卡与社区模板入口
    expect(within(featuredGrid()).getAllByRole("button").map((card) => card.textContent)).toEqual([
      "新建空白绘图",
      "fx_basic",
      "fx_swim",
      "fx_event",
      "更多社区模板",
    ]);
    expect(callbacks.onNew).toHaveBeenCalledTimes(1);
  });

  it("换分类：标题、子分类卡片、网格一起换；没有「全部」的分类默认选第一个子分类", async () => {
    renderPage();
    await loaded();
    fireEvent.click(screen.getByRole("button", { name: "思维导图" }));
    expect(screen.getByRole("heading", { name: "思维导图" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "基本流程图" })).not.toBeInTheDocument();
    // 子分类没有词条时显示标识
    expect(screen.getByRole("button", { name: "树形思维导图" })).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByRole("button", { name: "mx_tree" })).toBeInTheDocument();
    expect(
      within(featuredGrid()).getByRole("button", { name: "新建空白绘图" }),
    ).toBeInTheDocument();
  });

  it("每个子分类的网格：开头「新建空白绘图」、末尾「更多社区模板」，「全部」也一样；空的子分类只剩这两张", async () => {
    renderPage();
    await loaded();
    // 默认视图（流程图 → 全部）
    let cards = within(featuredGrid()).getAllByRole("button");
    expect(cards.map((card) => card.textContent)).toEqual([
      "新建空白绘图",
      "fx_basic",
      "fx_swim",
      "fx_event",
      "更多社区模板",
    ]);
    // 点「新建空白绘图」直接新建文档
    fireEvent.click(cards[0]);
    expect(callbacks.onNew).toHaveBeenCalledTimes(1);

    // 空的「全部」与空的子分类：没有模板，两张入口卡照摆
    fireEvent.click(screen.getByRole("button", { name: "图表" }));
    expect(screen.queryByText("这里还没有模板")).not.toBeInTheDocument();
    cards = within(featuredGrid()).getAllByRole("button");
    expect(cards.map((card) => card.textContent)).toEqual(["新建空白绘图", "更多社区模板"]);

    fireEvent.click(screen.getByRole("button", { name: "柱状图" }));
    cards = within(featuredGrid()).getAllByRole("button");
    expect(cards.map((card) => card.textContent)).toEqual([
      "新建空白绘图",
      "cx_bar",
      "更多社区模板",
    ]);
  });

  it("精选推荐：上面是精选模板，「个人模板」点开是空态、能返回", async () => {
    renderPage();
    await loaded();
    fireEvent.click(screen.getByRole("button", { name: "精选推荐" }));
    expect(screen.getByRole("heading", { name: "精选推荐" })).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "精选模板" })).toBeInTheDocument();
    for (const name of FEATURED_NAMES) {
      expect(screen.getByRole("button", { name })).toBeInTheDocument();
    }

    fireEvent.click(screen.getByRole("button", { name: "个人模板" }));
    expect(screen.getByRole("heading", { name: "个人模板" })).toBeInTheDocument();
    expect(screen.getByText("暂无个人模板")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "订单处理流程" })).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "返回" }));
    expect(screen.getByRole("heading", { name: "精选模板" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "订单处理流程" })).toBeInTheDocument();
  });

  it("点模板卡片把点的那一个交给外壳打开；缩略图照引擎给的 SVG 片段画", async () => {
    renderPage();
    const card = await loaded();
    // 缩略图：viewBox 是目录给的宽高，片段原样画进去
    const svg = card.querySelector("svg");
    expect(svg).toHaveAttribute("viewBox", "0 0 200 100");
    expect(svg?.querySelector("rect")).toHaveAttribute("data-tpl", "fx_basic");

    fireEvent.click(screen.getByRole("button", { name: "fx_swim" }));
    expect(callbacks.onOpenTemplate).toHaveBeenCalledTimes(1);
    expect(callbacks.onOpenTemplate).toHaveBeenCalledWith("fx_swim");
    expect(callbacks.onNew).not.toHaveBeenCalled();

    // 竖版模板按自己的宽高
    fireEvent.click(screen.getByRole("button", { name: "思维导图" }));
    expect(screen.getByRole("button", { name: "mx_tree" }).querySelector("svg")).toHaveAttribute(
      "viewBox",
      "0 0 595 842",
    );
  });

  it("打开模板期间不重复发；打不开就留在首页提示原因，可关闭", async () => {
    let finish: (() => void) | undefined;
    const onOpenTemplate = vi.fn<(template: string) => Promise<void>>(
      () =>
        new Promise<void>((resolve) => {
          finish = resolve;
        }),
    );
    renderPage({ onOpenTemplate });
    const card = await loaded();

    fireEvent.click(card);
    fireEvent.click(screen.getByRole("button", { name: "fx_swim" }));
    expect(onOpenTemplate).toHaveBeenCalledTimes(1);
    expect(card).toHaveAttribute("aria-busy", "true");
    await act(async () => {
      finish?.();
    });
    await waitFor(() => expect(card).not.toHaveAttribute("aria-busy"));

    // 失败：首页就地提示后端消息
    onOpenTemplate.mockRejectedValueOnce(new IpcError("not_found", "未找到: 模板"));
    fireEvent.click(card);
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("模板打开失败：未找到: 模板");
    expect(screen.getByRole("heading", { name: "精选模板" })).toBeInTheDocument();

    fireEvent.click(within(alert).getByRole("button", { name: "关闭" }));
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    // 非 IpcError 的失败也给出消息
    onOpenTemplate.mockRejectedValueOnce(new Error("网络断了"));
    fireEvent.click(card);
    expect(await screen.findByRole("alert")).toHaveTextContent("模板打开失败：网络断了");
  });

  it("搜索：输入即筛，按模板名或分类名跨分类匹配；清空回到分类视图；无结果有空态", async () => {
    renderPage();
    await loaded();
    const search = screen.getByRole("searchbox", { name: "搜索" });
    expect(search).toHaveAttribute("placeholder", "搜索模板名称、标题或关键词");

    // 按模板名：结果跨分类，分类标题与子分类卡片让位给结果
    fireEvent.change(search, { target: { value: "订单" } });
    expect(screen.getByRole("heading", { name: "搜索结果" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "订单处理流程" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "fx_basic" })).not.toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: "流程图" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "全部" })).not.toBeInTheDocument();

    // 按分类名：这一类的模板都筛出来
    fireEvent.change(search, { target: { value: "思维导图" } });
    expect(screen.getByRole("button", { name: "mx_tree" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "订单处理流程" })).not.toBeInTheDocument();

    // 同一个模板出现在多个子分类里，结果里只出现一次
    fireEvent.change(search, { target: { value: "fx_" } });
    expect(screen.getAllByRole("button", { name: "fx_basic" })).toHaveLength(1);
    expect(screen.getAllByRole("button", { name: /^fx_/ })).toHaveLength(4);

    // 无结果
    fireEvent.change(search, { target: { value: "不存在的模板" } });
    expect(screen.getByText("没有找到与「不存在的模板」匹配的模板")).toBeInTheDocument();

    // 清空：回到当前分类视图
    fireEvent.change(search, { target: { value: "" } });
    expect(screen.getByRole("heading", { name: "流程图" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "fx_basic" })).toBeInTheDocument();

    // 搜索结果里点卡片照样打开；点分类则退出搜索
    fireEvent.change(search, { target: { value: "订单" } });
    fireEvent.click(screen.getByRole("button", { name: "订单处理流程" }));
    expect(callbacks.onOpenTemplate).toHaveBeenCalledWith("order");
    fireEvent.click(screen.getByRole("button", { name: "思维导图" }));
    expect(search).toHaveValue("");
    expect(screen.getByRole("heading", { name: "思维导图" })).toBeInTheDocument();
  });

  it("搜索按当前语言的名称匹配：英文界面用英文名", async () => {
    await changeLanguage("en");
    renderPage();
    await screen.findByRole("button", { name: "fx_basic" });
    const search = screen.getByRole("searchbox", { name: "Search" });
    expect(search).toHaveAttribute("placeholder", "Search template names, titles or keywords");

    // 大小写不敏感
    fireEvent.change(search, { target: { value: "ORDER" } });
    expect(screen.getByRole("heading", { name: "Search results" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Order processing" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "fx_basic" })).not.toBeInTheDocument();
    // 分类名也是当前语言
    fireEvent.change(search, { target: { value: "mind map" } });
    expect(screen.getByRole("button", { name: "mx_tree" })).toBeInTheDocument();
    fireEvent.change(search, { target: { value: "no such template" } });
    expect(screen.getByText("No templates match “no such template”")).toBeInTheDocument();
  });

  it("输入法组字期间不筛，组完字再筛", async () => {
    renderPage();
    await loaded();
    const search = screen.getByRole("searchbox", { name: "搜索" });

    // 打拼音的过程中：输入框跟着变，结果不被拼音筛空
    fireEvent.compositionStart(search);
    fireEvent.input(search, {
      isComposing: true,
      target: { value: "ding" } as unknown as EventTarget,
    });
    expect(search).toHaveValue("ding");
    expect(screen.getByRole("heading", { name: "流程图" })).toBeInTheDocument();

    // 选字上屏（组字结束时的输入事件带 isComposing = false）
    fireEvent.input(search, {
      isComposing: false,
      target: { value: "订单" } as unknown as EventTarget,
    });
    fireEvent.compositionEnd(search, { target: { value: "订单" } as unknown as EventTarget });
    expect(screen.getByRole("heading", { name: "搜索结果" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "订单处理流程" })).toBeInTheDocument();
  });

  it("目录拉取失败：显示静态占位与可重试的提示，重试成功后换成目录内容", async () => {
    mocks.templateCatalog.mockImplementationOnce(() =>
      Promise.reject(new IpcError("unknown", "命令不存在")),
    );
    renderPage();
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("模板目录加载失败");
    expect(within(alert).getByRole("button", { name: "重试" })).toBeInTheDocument();
    // 静态占位：横幅是全部一级分类，流程图是固定的 11 张子分类卡片，网格里是五张精选模板
    expect(screen.getByRole("button", { name: "常用图示" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "数据流程图" })).toBeInTheDocument();
    expect(within(featuredGrid()).getAllByRole("button")).toHaveLength(5);
    for (const name of FEATURED_NAMES) {
      expect(screen.getByRole("button", { name })).toBeInTheDocument();
    }
    // 占位卡片也认得出来：点了照样把模板交给外壳
    fireEvent.click(screen.getByRole("button", { name: "订单处理流程" }));
    expect(callbacks.onOpenTemplate).toHaveBeenCalledWith("order");

    // 重试：拿到目录后换成目录内容，提示消失
    fireEvent.click(within(alert).getByRole("button", { name: "重试" }));
    await loaded();
    expect(mocks.templateCatalog).toHaveBeenCalledTimes(2);
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "数据流程图" })).not.toBeInTheDocument();
  });

  it("目录返回的不是合法结构：按没拿到处理，页面不崩", async () => {
    mocks.templateCatalog.mockImplementationOnce(() =>
      Promise.resolve({ categories: "坏的" } as unknown as TemplateCatalog),
    );
    renderPage();
    expect(await screen.findByRole("alert")).toHaveTextContent("模板目录加载失败");
    expect(screen.getByRole("heading", { name: "精选模板" })).toBeInTheDocument();

    // 结构对但有残缺条目：残缺的条目跳过，其余照常显示
    mocks.templateCatalog.mockImplementationOnce(() =>
      Promise.resolve({
        categories: [
          {
            id: "flowchart",
            subcategories: [
              {
                id: "all",
                templates: [{ id: "bad" }, { id: "ok", width: 10, height: 10, thumbnail: "" }],
              },
            ],
          },
          null,
          { subcategories: [] },
        ],
      } as unknown as TemplateCatalog),
    );
    fireEvent.click(screen.getByRole("button", { name: "重试" }));
    await waitFor(() => expect(screen.queryByRole("alert")).not.toBeInTheDocument());
    expect(categoryBar()).toEqual(["AI", "流程图"]);
    expect(screen.getByRole("heading", { name: "流程图" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "bad" })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "ok" })).toBeInTheDocument();
  });

  it("左侧导航：「导入」可用；「打开」交给外壳；示例滚到精选模板区；帮助中心交给外壳", async () => {
    renderPage();
    await loaded();
    // 边栏的「打开」是可用的：点一下把「打开」对话框交给外壳去开
    const open = screen.getByRole("button", { name: "打开" });
    expect(open).not.toHaveAttribute("aria-disabled");
    fireEvent.click(open);
    expect(callbacks.onOpen).toHaveBeenCalledTimes(1);
    // 导入与新建文档相互独立。
    const item = screen.getByRole("button", { name: "导入" });
    expect(item).not.toHaveAttribute("aria-disabled");
    expect(item).toBeEnabled();
    fireEvent.click(item);
    expect(callbacks.onNew).not.toHaveBeenCalled();
    expect(callbacks.onHelpCenter).not.toHaveBeenCalled();

    // 示例：把「精选模板」那一行滚到眼前
    fireEvent.click(screen.getByRole("button", { name: "示例" }));
    expect(scrollIntoView).toHaveBeenCalledTimes(1);
    expect(scrollIntoView.mock.instances[0]).toBe(
      screen.getByRole("heading", { name: "精选模板" }).parentElement,
    );

    // 在搜索视图里点示例：先回到分类视图再滚
    fireEvent.change(screen.getByRole("searchbox", { name: "搜索" }), {
      target: { value: "订单" },
    });
    scrollIntoView.mockClear();
    fireEvent.click(screen.getByRole("button", { name: "示例" }));
    await waitFor(() => expect(scrollIntoView).toHaveBeenCalledTimes(1));
    expect(screen.getByRole("heading", { name: "精选模板" })).toBeInTheDocument();

    // 在个人模板视图里点示例同理
    fireEvent.click(screen.getByRole("button", { name: "个人模板" }));
    scrollIntoView.mockClear();
    fireEvent.click(screen.getByRole("button", { name: "示例" }));
    await waitFor(() => expect(scrollIntoView).toHaveBeenCalledTimes(1));
    expect(screen.getByRole("heading", { name: "精选模板" })).toBeInTheDocument();

    // 帮助中心交给外壳；首页回到默认视图
    fireEvent.click(screen.getByRole("button", { name: "帮助中心" }));
    expect(callbacks.onHelpCenter).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole("button", { name: "思维导图" }));
    fireEvent.change(screen.getByRole("searchbox", { name: "搜索" }), {
      target: { value: "订单" },
    });
    fireEvent.click(screen.getByRole("button", { name: "首页" }));
    expect(screen.getByRole("heading", { name: "流程图" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "全部" })).toHaveAttribute("aria-pressed", "true");

    fireEvent.click(screen.getByRole("button", { name: "选项" }));
    expect(callbacks.onOpenSettings).toHaveBeenCalledTimes(1);
  });

  it("左栏有「检查更新」：点一下交给外壳（打开「关于」并发起检查），首页自己不碰更新器", () => {
    renderPage();
    fireEvent.click(screen.getByRole("button", { name: "检查更新" }));
    expect(callbacks.onCheckUpdate).toHaveBeenCalledTimes(1);
    expect(callbacks.onOpenSettings).not.toHaveBeenCalled();
  });
});
