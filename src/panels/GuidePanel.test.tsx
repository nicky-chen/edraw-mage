import { fireEvent, render, screen, within } from "@testing-library/react";
import { beforeEach, describe, expect, it } from "vitest";

import { changeLanguage } from "@/i18n";
import { EDITOR_SHORTCUTS, SLIDESHOW_SHORTCUTS, groupShortcuts } from "@/lib/shortcuts";
import { GuidePanel } from "./panels";

const ENTRIES = ["从模板创建流程图", "从头开始创建流程图", "泳道图（跨职能流程图）"];
const search = () => screen.getByRole("searchbox", { name: "搜索" });

/** 某个条目的分步说明列表（按条目标题找）。 */
function stepsFor(title: string): HTMLElement | null {
  const id = ["howToFromTemplate", "howToFromScratch", "howToSwimlane"][ENTRIES.indexOf(title)];
  return document.getElementById(`guide-steps-${id}`);
}

describe("操作指南面板", () => {
  beforeEach(async () => {
    await changeLanguage("zh");
  });

  it("两页签用方向键循环切换，Home 和 End 跟随焦点", () => {
    render(<GuidePanel />);
    const [guide, keys] = screen.getAllByRole("tab");
    for (const [key, target] of [
      ["ArrowLeft", keys],
      ["ArrowRight", guide],
      ["End", keys],
      ["Home", guide],
    ] as const) {
      fireEvent.keyDown(screen.getByRole("tab", { selected: true }), { key });
      expect(target).toHaveFocus();
      expect(target).toHaveAttribute("aria-selected", "true");
    }
  });

  it("顶层列表：标题 + 三条可点的条目 + 面包屑的首页图标", () => {
    render(<GuidePanel />);
    expect(screen.getByRole("heading", { name: "如何制作流程图？" })).toBeInTheDocument();
    for (const title of ENTRIES) {
      const entry = screen.getByRole("button", { name: title });
      expect(entry).toHaveAttribute("aria-expanded", "false");
    }
    // 面包屑的首页图标是按钮（回到顶层列表）；顶层时禁用态
    expect(screen.getByRole("button", { name: "首页" })).toHaveAttribute("aria-disabled", "true");
    expect(document.querySelector("[id^='guide-steps-']")).toBeNull();
  });

  it("普通文档指南可按说明搜索页面设置、展开五个主题并返回", () => {
    render(<GuidePanel />);
    fireEvent.change(search(), { target: { value: "透明度" } });
    fireEvent.click(screen.getByRole("button", { name: "页面设置" }));
    expect(screen.getByRole("heading", { name: "页面设置" })).toBeInTheDocument();
    expect(screen.getAllByRole("listitem")).toHaveLength(5);
    fireEvent.click(screen.getByRole("button", { name: "水印" }));
    expect(screen.getByText(/预设.*透明度/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "页面布局" }));
    expect(screen.queryByText(/预设.*透明度/)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "首页" }));
    expect(screen.getByRole("heading", { name: "如何制作流程图？" })).toBeInTheDocument();
  });

  it("点一条在面板里展开自写的分步说明，再点收起", () => {
    render(<GuidePanel />);
    const entry = screen.getByRole("button", { name: "从模板创建流程图" });

    fireEvent.click(entry);
    expect(entry).toHaveAttribute("aria-expanded", "true");
    const steps = stepsFor("从模板创建流程图");
    expect(steps).not.toBeNull();
    const items = within(steps as HTMLElement).getAllByRole("listitem");
    expect(items).toHaveLength(6);
    expect(items[0]).toHaveTextContent(/^1\.\s*回到首页/);
    expect(items[5]).toHaveTextContent(/^6\.\s*需要逐页讲解时/);
    // 一次只展开一条：别的条目没有步骤
    expect(stepsFor("从头开始创建流程图")).toBeNull();

    fireEvent.click(entry);
    expect(entry).toHaveAttribute("aria-expanded", "false");
    expect(stepsFor("从模板创建流程图")).toBeNull();
  });

  it("面包屑显示当前条目；点首页图标回到顶层列表", () => {
    render(<GuidePanel />);
    const home = screen.getByRole("button", { name: "首页" });
    fireEvent.click(screen.getByRole("button", { name: "泳道图（跨职能流程图）" }));
    expect(home).toHaveAttribute("aria-disabled", "false");
    // 面包屑上多出一条「泳道图（跨职能流程图）」
    expect(screen.getAllByText("泳道图（跨职能流程图）")).toHaveLength(2);

    fireEvent.click(home);
    expect(stepsFor("泳道图（跨职能流程图）")).toBeNull();
    expect(screen.getAllByText("泳道图（跨职能流程图）")).toHaveLength(1);
    expect(home).toHaveAttribute("aria-disabled", "true");
  });

  it("搜索按标题过滤；只出现在步骤文字里的词也能搜到；无结果有空态", () => {
    render(<GuidePanel />);
    fireEvent.change(search(), { target: { value: "模板" } });
    expect(screen.getByRole("button", { name: "从模板创建流程图" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "从头开始创建流程图" })).not.toBeInTheDocument();

    // 「Shift」只写在「从头开始创建流程图」的步骤里
    fireEvent.change(search(), { target: { value: "shift" } });
    expect(screen.queryByRole("button", { name: "从模板创建流程图" })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "从头开始创建流程图" })).toBeInTheDocument();

    fireEvent.change(search(), { target: { value: "不存在的词条" } });
    expect(screen.queryByRole("button", { name: "从模板创建流程图" })).not.toBeInTheDocument();
    expect(screen.getByText("没有找到与「不存在的词条」相关的内容。")).toBeInTheDocument();

    // 清空搜索回到完整列表
    fireEvent.change(search(), { target: { value: "" } });
    for (const title of ENTRIES) {
      expect(screen.getByRole("button", { name: title })).toBeInTheDocument();
    }
  });

  it("搜索词把展开着的条目滤掉时自动收起", () => {
    render(<GuidePanel />);
    fireEvent.click(screen.getByRole("button", { name: "从头开始创建流程图" }));
    expect(stepsFor("从头开始创建流程图")).not.toBeNull();

    fireEvent.change(search(), { target: { value: "泳道" } });
    expect(screen.queryByRole("button", { name: "从头开始创建流程图" })).not.toBeInTheDocument();
    expect(stepsFor("从头开始创建流程图")).toBeNull();
    // 仍有搜索词，面包屑首页可以回到未筛选的列表。
    const home = screen.getByRole("button", { name: "首页" });
    expect(home).toHaveAttribute("aria-disabled", "false");
    fireEvent.click(home);
    expect(search()).toHaveValue("");
    expect(home).toHaveAttribute("aria-disabled", "true");
    expect(stepsFor("从头开始创建流程图")).toBeNull();
  });

  it("搜索命中步骤文字时，展开后步骤都在", () => {
    render(<GuidePanel />);
    fireEvent.change(search(), { target: { value: "Shift" } });
    fireEvent.click(screen.getByRole("button", { name: "从头开始创建流程图" }));
    expect(
      within(stepsFor("从头开始创建流程图") as HTMLElement).getAllByRole("listitem"),
    ).toHaveLength(6);
  });

  it("「快捷键」页签读真实的快捷键清单：按动作归并，一个动作的几种按法并列", () => {
    render(<GuidePanel />);
    fireEvent.click(screen.getByRole("tab", { name: "快捷键" }));
    expect(screen.queryByRole("heading", { name: "如何制作流程图？" })).not.toBeInTheDocument();

    // 行数 = 清单按动作归并后的条数（编辑器 + 演示）
    const rows = groupShortcuts([...EDITOR_SHORTCUTS, ...SLIDESHOW_SHORTCUTS]);
    expect(screen.getAllByRole("term")).toHaveLength(rows.length);
    expect(document.querySelectorAll("kbd")).toHaveLength(
      EDITOR_SHORTCUTS.length + SLIDESHOW_SHORTCUTS.length,
    );

    // 一个动作的几种按法并列（jsdom 不是 macOS：修饰键写成文字）
    const deleteKeys = screen.getByText("删除选中的元素").nextElementSibling;
    expect(deleteKeys).toHaveTextContent("Delete");
    expect(deleteKeys).toHaveTextContent("Backspace");
    expect(screen.getByText("撤销").nextElementSibling).toHaveTextContent("Ctrl Z");
    expect(screen.getByText("重做").nextElementSibling).toHaveTextContent("Ctrl Shift Z");
    expect(screen.getByText("重做").nextElementSibling).toHaveTextContent("Ctrl Y");
    expect(screen.getByText("大幅微调位置").nextElementSibling).toHaveTextContent("Shift Left");
    expect(screen.getByText("演示：下一步 / 下一页").nextElementSibling).toHaveTextContent(
      "PageDown",
    );
    // 清单里没有其实没接的按键：旧的「新建文档」不在了
    expect(screen.queryByText("新建文档")).not.toBeInTheDocument();
  });

  it("「快捷键」页签也能搜索，无结果有空态", () => {
    render(<GuidePanel />);
    fireEvent.click(screen.getByRole("tab", { name: "快捷键" }));
    fireEvent.change(search(), { target: { value: "组合" } });
    expect(screen.getByText("组合")).toBeInTheDocument();
    expect(screen.getByText("取消组合")).toBeInTheDocument();
    expect(screen.queryByText("撤销")).not.toBeInTheDocument();

    fireEvent.change(search(), { target: { value: "不存在的词条" } });
    expect(screen.queryByText("组合")).not.toBeInTheDocument();
    expect(screen.getByText("没有找到与「不存在的词条」相关的内容。")).toBeInTheDocument();
  });
});
