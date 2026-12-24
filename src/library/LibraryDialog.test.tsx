import { fireEvent, render, screen, within } from "@testing-library/react";
import type { ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { changeLanguage } from "@/i18n";
import { EditorActionsContext, useEditorActions, type EditorActions } from "@/lib/editorActions";
import type { SymbolGroup } from "@/lib/types/bindings/SymbolGroup";

import { symbolLists, saveSymbolPins } from "@/lib/symbolDiscovery";
import { LibraryDialog } from "./LibraryDialog";

const symbol = (id: string, name: string, width = 100, height = 80) => ({
  id,
  name,
  width,
  height,
  path: `M0 0 H${width} V${height} H0 Z`,
  details: "",
  filled: true,
});
const BASIC: SymbolGroup = {
  category: "basic",
  name: "",
  symbols: [symbol("rectangle", ""), symbol("ellipse", ""), symbol("diamond", "")],
};
const FLOW: SymbolGroup = {
  category: "flowchart",
  name: "",
  symbols: [symbol("decision", "", 140, 80)],
};
const PACK: SymbolGroup = {
  category: "pack/demo",
  name: "演示符号",
  symbols: [symbol("demo/hex", "六边形")],
};
const mineWith = (count: number): SymbolGroup => ({
  category: "pack/my_library",
  name: "",
  symbols: Array.from({ length: count }, (_, index) =>
    symbol(`my_library/s_${index}`, `符号${index}`),
  ),
});

/** 给对话框一份动作：没给的用空实现（没有编辑器时的占位）。 */
function Harness({ actions, children }: { actions?: Partial<EditorActions>; children: ReactNode }) {
  const base = useEditorActions();
  return (
    <EditorActionsContext.Provider value={{ ...base, ...actions }}>
      {children}
    </EditorActionsContext.Provider>
  );
}

const renderDialog = (symbols: SymbolGroup[], libraryCategories: string[]) => {
  const setLibraryCategories = vi.fn();
  const onClose = vi.fn();
  render(
    <Harness actions={{ symbols, libraryCategories, setLibraryCategories }}>
      <LibraryDialog open onClose={onClose} />
    </Harness>,
  );
  return { setLibraryCategories, onClose };
};

const tree = () => screen.getByRole("navigation", { name: "符号库列表" });

describe("「添加符号库」对话框", () => {
  beforeEach(async () => {
    await changeLanguage("zh");
  });

  it("左树分三组：内置符号库、已导入的符号库、「我的库」（有符号时才出现，且不套组头）", () => {
    renderDialog(
      [BASIC, FLOW, PACK, mineWith(2)],
      ["basic", "flowchart", "pack/demo", "pack/my_library"],
    );
    expect(screen.getByRole("dialog", { name: "添加符号库" })).toBeInTheDocument();
    expect(screen.getByText("勾选符号库并点确定，即可在左侧面板添加图形")).toBeInTheDocument();
    // 前两组各有一个带折叠箭头的组头
    for (const name of ["内置符号库", "已导入的符号库"]) {
      expect(within(tree()).getByRole("button", { name })).toHaveAttribute("aria-expanded", "true");
    }
    // 「我的库」只有一个库、名字相同：直接一行（复选框 + 名称），没有带折叠箭头的组头
    const mine = within(tree()).getByRole("button", { name: "我的库" });
    expect(mine).not.toHaveAttribute("aria-expanded");
    expect(within(tree()).getAllByRole("checkbox", { name: "我的库" })).toHaveLength(1);
    for (const name of ["基本形状", "流程图", "演示符号", "我的库"]) {
      expect(within(tree()).getByRole("checkbox", { name })).toBeChecked();
    }
    // 预览区只有固定复选框，不提供插入按钮
    const preview = screen.getByRole("region", { name: "基本形状" });
    expect(preview.querySelectorAll("svg")).toHaveLength(3);
    expect(within(preview).queryByRole("button")).not.toBeInTheDocument();
  });

  it("工程库按行业分组，支持跨语言搜索并只添加勾选的分类", () => {
    const pro = {
      category: "pack/industry_electrical_resistors",
      name: "electrical/resistors.xml",
      symbols: [symbol("industry_electrical_resistors/electrical_resistors_attenuator", "Attenuator")],
    };
    const { setLibraryCategories } = renderDialog([BASIC, pro], ["basic"]);
    expect(within(tree()).getByRole("button", { name: "电气工程" })).toBeInTheDocument();
    expect(screen.queryByText("已导入的符号库")).not.toBeInTheDocument();
    const query = screen.getByRole("searchbox");
    for (const text of ["電阻器", "resistors", "Attenuator"]) {
      fireEvent.change(query, { target: { value: text } });
      expect(screen.getByRole("region", { name: "电阻器" })).toBeInTheDocument();
    }
    fireEvent.click(within(tree()).getByRole("checkbox", { name: "电阻器" }));
    fireEvent.click(screen.getByRole("button", { name: "确定" }));
    expect(setLibraryCategories).toHaveBeenCalledWith(["basic", pro.category]);
  });

  it("单项固定与整库启用分开，取消不落盘", () => {
    const initial = symbolLists().pinned;
    try {
      saveSymbolPins([]);
      const { setLibraryCategories } = renderDialog([BASIC, FLOW], ["flowchart"]);
      fireEvent.click(
        within(screen.getByRole("region", { name: "基本形状" })).getAllByRole("checkbox")[0],
      );
      expect(symbolLists().pinned).toEqual([]);
      fireEvent.click(screen.getByRole("button", { name: "取消" }));
      expect(symbolLists().pinned).toEqual([]);
      expect(setLibraryCategories).not.toHaveBeenCalled();
    } finally {
      saveSymbolPins(initial);
    }
  });

  it("「我的库」里一个符号都没有时，对话框里没有它；没装过符号包就没有「已导入的符号库」这一组", () => {
    renderDialog([BASIC, mineWith(0)], ["basic"]);
    expect(screen.queryByRole("checkbox", { name: "我的库" })).not.toBeInTheDocument();
    expect(screen.queryByText("我的库")).not.toBeInTheDocument();
    expect(
      within(tree()).queryByRole("button", { name: "已导入的符号库" }),
    ).not.toBeInTheDocument();
  });

  it("支持按别名筛选库内图形，预览与整库勾选独立", () => {
    const equipment = {
      category: "equipment",
      name: "",
      symbols: [symbol("wireless_ap", ""), symbol("firewall", "")],
    };
    const { setLibraryCategories } = renderDialog([BASIC, equipment], ["basic"]);
    const search = screen.getByRole("searchbox", { name: "搜索想要的符号库" });
    for (const value of ["Wi-Fi", "无线", "無線", "Wireless AP"]) {
      fireEvent.change(search, { target: { value } });
      const section = screen.getByRole("region", { name: "网络设备" });
      expect(within(section).getByText("无线接入点")).toBeVisible();
      expect(within(section).queryByText("防火墙")).toBeNull();
      expect(within(tree()).getByRole("checkbox", { name: "网络设备" })).not.toBeChecked();
    }
    fireEvent.click(within(tree()).getByRole("checkbox", { name: "网络设备" }));
    fireEvent.change(search, { target: { value: "" } });
    expect(within(tree()).getByRole("checkbox", { name: "网络设备" })).toBeChecked();
    fireEvent.click(screen.getByRole("button", { name: "取消" }));
    expect(setLibraryCategories).not.toHaveBeenCalled();
  });

  it("组头的复选框：全选 → 半选 → 点一下整组勾上、全勾时点一下整组勾掉；折叠组头藏起各行", () => {
    const { setLibraryCategories } = renderDialog([BASIC, FLOW], ["basic", "flowchart"]);
    const group = () => within(tree()).getByRole("checkbox", { name: "内置符号库" });
    expect(group()).toBeChecked();

    // 取消一个：组头半选
    fireEvent.click(within(tree()).getByRole("checkbox", { name: "流程图" }));
    expect(group()).toBePartiallyChecked();
    // 点组头：没全勾 → 整组勾上
    fireEvent.click(group());
    expect(within(tree()).getByRole("checkbox", { name: "流程图" })).toBeChecked();
    expect(group()).toBeChecked();
    // 全勾时点组头：整组勾掉
    fireEvent.click(group());
    expect(within(tree()).getByRole("checkbox", { name: "基本形状" })).not.toBeChecked();
    expect(group()).not.toBeChecked();

    // 折叠 / 展开组头：只是藏起各行，勾选不变
    fireEvent.click(within(tree()).getByRole("button", { name: "内置符号库" }));
    expect(within(tree()).queryByRole("checkbox", { name: "流程图" })).not.toBeInTheDocument();
    fireEvent.click(within(tree()).getByRole("button", { name: "内置符号库" }));
    expect(within(tree()).getByRole("checkbox", { name: "流程图" })).not.toBeChecked();

    // 到这里都没动面板：点确定才交出去
    expect(setLibraryCategories).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "确定" }));
    expect(setLibraryCategories).toHaveBeenCalledWith([]);
  });

  it("点左列的行切换右侧预览（不动勾选）；搜索按库名过滤，没有结果有空态", () => {
    renderDialog([BASIC, FLOW, PACK], ["basic", "flowchart", "pack/demo"]);
    fireEvent.click(within(tree()).getByRole("button", { name: "演示符号" }));
    expect(screen.getByRole("region", { name: "演示符号" }).querySelectorAll("svg")).toHaveLength(
      1,
    );
    expect(screen.queryByRole("region", { name: "基本形状" })).not.toBeInTheDocument();
    expect(within(tree()).getByRole("checkbox", { name: "演示符号" })).toBeChecked();
    // 被点的行标成当前行
    expect(within(tree()).getByRole("button", { name: "演示符号" })).toHaveAttribute(
      "aria-current",
      "true",
    );

    const search = screen.getByRole("searchbox", { name: "搜索想要的符号库" });
    fireEvent.change(search, { target: { value: "流程" } });
    expect(within(tree()).queryByRole("checkbox", { name: "基本形状" })).not.toBeInTheDocument();
    expect(within(tree()).getByRole("checkbox", { name: "流程图" })).toBeInTheDocument();
    // 被滤掉的库不再预览：换成看得见的第一个
    expect(screen.getByRole("region", { name: "流程图" })).toBeInTheDocument();
    expect(screen.queryByRole("region", { name: "演示符号" })).not.toBeInTheDocument();

    fireEvent.change(search, { target: { value: "没有这个库" } });
    expect(screen.getAllByText("没有匹配的符号库").length).toBeGreaterThan(0);
    expect(screen.queryByRole("region")).not.toBeInTheDocument();
  });

  it("取消丢弃勾选：不调设置，只关掉对话框", () => {
    const { setLibraryCategories, onClose } = renderDialog([BASIC, FLOW], ["basic", "flowchart"]);
    fireEvent.click(within(tree()).getByRole("checkbox", { name: "流程图" }));
    fireEvent.click(screen.getByRole("button", { name: "取消" }));
    expect(setLibraryCategories).not.toHaveBeenCalled();
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("确定按勾选交出去：没在面板里的库勾选框没勾，勾上才跟着确定生效", () => {
    const { setLibraryCategories, onClose } = renderDialog([BASIC, FLOW], ["basic"]);
    expect(within(tree()).getByRole("checkbox", { name: "流程图" })).not.toBeChecked();
    fireEvent.click(within(tree()).getByRole("checkbox", { name: "流程图" }));
    fireEvent.click(screen.getByRole("button", { name: "确定" }));
    expect(setLibraryCategories).toHaveBeenCalledWith(["basic", "flowchart"]);
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});
