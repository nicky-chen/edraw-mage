import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { changeLanguage } from "@/i18n";
import { outlineParse } from "@/lib/ipc";
import type { OutlineRow } from "@/lib/types/bindings/OutlineRow";
import type { PagePreview } from "@/lib/types/bindings/PagePreview";
import type { SceneDto } from "@/lib/types/bindings/SceneDto";

import { OutlinePane } from "./OutlinePane";
import type { EditorSession } from "./useEditorSession";

vi.mock("@/lib/ipc", () => ({ outlineParse: vi.fn() }));

const mocks = vi.mocked(outlineParse);

const row = (id: string, depth: number, owner?: string): OutlineRow => ({
  id,
  depth,
  parent: depth ? "a" : null,
  folded: null,
  indent: null,
  outdent: null,
  ...(owner ? { owner } : {}),
});

/** 一页思维导图：三个主题，文字取自渲染项。 */
const scene = (rows: OutlineRow[]): SceneDto =>
  ({
    doc: { id: "d", title: "计划", workspace: { category: "mindmap", template: "mind" } },
    page: { id: "p", name: "第 1 页" },
    items: rows.map((item, index) => ({
      id: item.id,
      kind: "shape",
      shape: "rounded_rectangle",
      raw_text: `主题${index}`,
      locked: false,
    })),
    outline: rows,
    selection: null,
  }) as unknown as SceneDto;

const preview = { items: [], width: 120, height: 60 } as unknown as PagePreview;

describe("大纲面板的文本模式", () => {
  const session = () =>
    ({
      inGesture: () => false,
      insertOutline: vi.fn(async () => scene([])),
    }) as unknown as EditorSession;

  const mount = (rows: OutlineRow[]) => {
    const current = session();
    const view = render(
      <OutlinePane
        scene={scene(rows)}
        session={current}
        zoom={1}
        reveal={vi.fn()}
        edit={vi.fn()}
        add={vi.fn()}
      />,
    );
    return { ...view, current };
  };

  beforeEach(async () => {
    await changeLanguage("zh");
    mocks.mockReset();
    mocks.mockResolvedValue({ issues: [], topics: 3, preview });
  });

  it("切成文本模式时带出缩进好的大纲，解析后出预览，按钮是「生成」", async () => {
    const { current } = mount([row("a", 0), row("b", 1), row("c", 2)]);
    expect(screen.queryByRole("textbox")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "文本" }));
    const area = screen.getByRole("textbox", { name: "大纲文本" }) as HTMLTextAreaElement;
    expect(area.value).toBe("主题0\n  主题1\n    主题2");
    await waitFor(() =>
      expect(mocks).toHaveBeenCalledWith({ text: "主题0\n  主题1\n    主题2", root: "计划" }),
    );
    expect(await screen.findByRole("img", { name: "大纲预览" })).toBeInTheDocument();
    const generate = screen.getByRole("button", { name: "生成思维导图" });
    expect(generate).toBeEnabled();
    fireEvent.click(generate);
    await waitFor(() =>
      expect(current.insertOutline).toHaveBeenCalledWith(
        "主题0\n  主题1\n    主题2",
        "计划",
        undefined,
        1,
      ),
    );
    await waitFor(() => expect(screen.queryByRole("textbox")).toBeNull());
  });

  it("大纲来自代码生成的思维导图时按钮是「更新这张图」，带着来源", async () => {
    const { current } = mount([row("a", 0, "a"), row("b", 1, "a")]);
    fireEvent.click(screen.getByRole("button", { name: "文本" }));
    const update = await screen.findByRole("button", { name: "更新这张图" });
    await waitFor(() => expect(update).toBeEnabled());
    fireEvent.click(update);
    await waitFor(() =>
      expect(current.insertOutline).toHaveBeenCalledWith("主题0\n  主题1", "计划", "a", 1),
    );
  });

  it("有问题时报出行号、按钮不可点；能切回结构模式", async () => {
    mocks.mockResolvedValue({
      issues: [{ line: 2, message: "大纲只能有一个中心主题" }],
      topics: 0,
      preview: null,
    });
    mount([row("a", 0), row("b", 1)]);
    fireEvent.click(screen.getByRole("button", { name: "文本" }));
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("第 2 行：大纲只能有一个中心主题");
    expect(screen.getByRole("button", { name: "生成思维导图" })).toBeDisabled();
    expect(screen.queryByRole("img", { name: "大纲预览" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "结构" }));
    expect(screen.queryByRole("textbox")).toBeNull();
    expect(screen.getByRole("tree")).toBeInTheDocument();
  });

  it("Tab 缩进两格、Shift + Tab 退两格，焦点留在文本里", async () => {
    mount([row("a", 0)]);
    fireEvent.click(screen.getByRole("button", { name: "文本" }));
    const area = screen.getByRole("textbox", { name: "大纲文本" }) as HTMLTextAreaElement;
    fireEvent.change(area, { target: { value: "甲\n乙" } });
    area.setSelectionRange(2, 2);
    fireEvent.keyDown(area, { key: "Tab" });
    await waitFor(() => expect((area as HTMLTextAreaElement).value).toBe("甲\n  乙"));
    await waitFor(() => expect(area.selectionStart).toBe(5));
    fireEvent.keyDown(area, { key: "Tab", shiftKey: true });
    await waitFor(() => expect((area as HTMLTextAreaElement).value).toBe("甲\n乙"));
  });

  it("引擎拒收时把原因显示出来，留在文本模式", async () => {
    const { current } = mount([row("a", 0)]);
    (current.insertOutline as ReturnType<typeof vi.fn>).mockRejectedValue(
      new Error("第 2 行：大纲最多 400 个主题"),
    );
    fireEvent.click(screen.getByRole("button", { name: "文本" }));
    const generate = await screen.findByRole("button", { name: "生成思维导图" });
    await waitFor(() => expect(generate).toBeEnabled());
    fireEvent.click(generate);
    expect(await screen.findByRole("alert")).toHaveTextContent("第 2 行：大纲最多 400 个主题");
    expect(screen.getByRole("textbox", { name: "大纲文本" })).toBeInTheDocument();
  });
});
