import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { useState, type ComponentProps } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { DocumentMeta } from "@/lib/types/bindings/DocumentMeta";
import type { PagePreview } from "@/lib/types/bindings/PagePreview";

import { changeLanguage } from "@/i18n";
import { OpenDialog } from "./OpenDialog";

const { mocks } = vi.hoisted(() => ({
  mocks: { docList: vi.fn<typeof DocListFn>(), docThumbnail: vi.fn() },
}));

vi.mock("@/lib/ipc", () => ({
  docList: mocks.docList,
  docThumbnail: mocks.docThumbnail,
}));

import type { docList as DocListFn } from "@/lib/ipc";

const NOW = Date.UTC(2026, 11, 20, 8, 30);
const meta = (
  id: string,
  title: string,
  open: boolean,
  extra: Partial<DocumentMeta> = {},
): DocumentMeta => ({
  id,
  title,
  page_count: 1,
  updated_at: BigInt(NOW),
  open,
  tags: [],
  ...extra,
});

/** 引擎给的顺序：开着的在前（按打开先后），收起的在后。 */
const LIBRARY: DocumentMeta[] = [
  meta("a", "周报", true, { page_count: 3 }),
  meta("b", "订单流程", true),
  meta("c", "请假流程", false, { page_count: 2 }),
  meta("d", "架构图", false, { updated_at: BigInt(NOW - 86_400_000) }),
];

/** 按界面语言格式化的修改时间（与组件用的是同一套格式）。 */
const modified = (millis: number, locale = "zh") =>
  new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeStyle: "short" }).format(millis);

type Props = ComponentProps<typeof OpenDialog>;

/** 外壳的替身：对话框的开关是外壳的状态，`onClose` 真的把它关掉。 */
function Shell({
  initialOpen,
  onClose,
  onOpen,
  onNew,
}: {
  initialOpen: boolean;
  onClose: () => void;
  onOpen: Props["onOpen"];
  onNew: () => void;
}) {
  const [open, setOpen] = useState(initialOpen);
  return (
    <OpenDialog
      open={open}
      onClose={() => {
        onClose();
        setOpen(false);
      }}
      onOpen={onOpen}
      onNew={() => {
        setOpen(false);
        onNew();
      }}
    />
  );
}

function renderDialog(initialOpen = true) {
  const callbacks = {
    onClose: vi.fn(),
    onOpen: vi.fn<Props["onOpen"]>().mockResolvedValue(true),
    onNew: vi.fn(),
  };
  const view = render(
    <Shell
      initialOpen={initialOpen}
      onClose={callbacks.onClose}
      onOpen={callbacks.onOpen}
      onNew={callbacks.onNew}
    />,
  );
  return { ...view, callbacks };
}

const dialog = () => screen.findByRole("dialog", { name: "打开" });
/** 文档行（空态与错误态里的按钮不在列表里，不算）。 */
const rows = (root: HTMLElement) =>
  within(root)
    .getAllByRole("button")
    .filter((button) => button.closest("li") !== null);

beforeEach(async () => {
  await changeLanguage("zh");
  window.localStorage.setItem("language", "zh");
  mocks.docList.mockReset();
  mocks.docList.mockResolvedValue(LIBRARY);
  mocks.docThumbnail.mockReset();
  mocks.docThumbnail.mockRejectedValue(new Error("未接缩略图"));
});

describe("「打开」对话框", () => {
  it("关着不渲染，也不去取列表", () => {
    renderDialog(false);
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(mocks.docList).not.toHaveBeenCalled();
  });

  it("列出库里的全部文档：收起的在前（保持引擎给的顺序），开着的在后并带「已打开」", async () => {
    renderDialog();
    const root = await dialog();
    const [list] = await within(root).findAllByRole("list");
    expect(
      within(list)
        .getAllByRole("listitem")
        .map((item) => item.textContent),
    ).toEqual([
      `请假流程2${modified(NOW)}`,
      `架构图1${modified(NOW - 86_400_000)}`,
      `周报已打开3${modified(NOW)}`,
      `订单流程已打开1${modified(NOW)}`,
    ]);
    // 列头：标题 / 页数 / 修改时间
    for (const label of ["标题", "页数", "修改时间"]) {
      expect(within(root).getByText(label)).toBeInTheDocument();
    }
  });

  it("点一行就交给外壳打开，带这份文档的 id；打开成功后对话框关掉", async () => {
    const { callbacks } = renderDialog();
    const root = await dialog();
    fireEvent.click(await within(root).findByRole("button", { name: /请假流程/ }));
    expect(callbacks.onOpen).toHaveBeenCalledWith("c");
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(callbacks.onClose).toHaveBeenCalledTimes(1);
    expect(callbacks.onNew).not.toHaveBeenCalled();
  });

  it("打不开（外壳返回 false）：对话框留着并提示，可以改选别的", async () => {
    const { callbacks } = renderDialog();
    callbacks.onOpen.mockResolvedValueOnce(false);
    const root = await dialog();
    fireEvent.click(await within(root).findByRole("button", { name: /请假流程/ }));
    expect(await within(root).findByRole("alert")).toHaveTextContent("这份文档打不开");
    expect(screen.getByRole("dialog", { name: "打开" })).toBeInTheDocument();
    expect(callbacks.onClose).not.toHaveBeenCalled();
    // 改选另一份：这次成了
    fireEvent.click(within(root).getByRole("button", { name: /架构图/ }));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
  });

  it("按标题过滤：不区分大小写；没有匹配时给提示；清空后全部回来", async () => {
    renderDialog();
    const root = await dialog();
    await within(root).findByRole("button", { name: /架构图/ });
    expect(rows(root)).toHaveLength(4);
    const search = within(root).getByRole("searchbox", { name: "按标题过滤" });

    fireEvent.change(search, { target: { value: "流程" } });
    expect(rows(root).map((row) => row.textContent)).toEqual([
      `请假流程2${modified(NOW)}`,
      `订单流程已打开1${modified(NOW)}`,
    ]);

    fireEvent.change(search, { target: { value: "不存在的" } });
    expect(rows(root)).toHaveLength(0);
    expect(await within(root).findByRole("status")).toHaveTextContent(
      "没有标题包含「不存在的」的文档",
    );

    fireEvent.change(search, { target: { value: "" } });
    expect(rows(root)).toHaveLength(4);
  });

  it("一份文档都没有：一句空态提示加「新建空白绘图」，点了交给外壳新建并关对话框", async () => {
    mocks.docList.mockResolvedValue([]);
    const { callbacks } = renderDialog();
    const root = await dialog();
    expect(await within(root).findByText("库里还没有文档。")).toBeInTheDocument();
    expect(within(root).queryByRole("list")).not.toBeInTheDocument();
    fireEvent.click(within(root).getByRole("button", { name: "新建空白绘图" }));
    expect(callbacks.onNew).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
  });

  it("读取失败：给出原因，点「重试」重新取", async () => {
    mocks.docList.mockRejectedValueOnce(new Error("库文件被占用"));
    renderDialog();
    const root = await dialog();
    expect(await within(root).findByRole("alert")).toHaveTextContent(
      "读取文档列表失败：库文件被占用",
    );
    fireEvent.click(within(root).getByRole("button", { name: "重试" }));
    expect(await within(root).findByRole("button", { name: /周报/ })).toBeInTheDocument();
    expect(mocks.docList).toHaveBeenCalledTimes(2);
  });

  it("Esc 关闭对话框", async () => {
    const { callbacks } = renderDialog();
    await dialog();
    fireEvent.keyDown(window, { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(callbacks.onClose).toHaveBeenCalledTimes(1);
  });

  it("行里列标签并按标签筛选；左侧按需取首页缩略图", async () => {
    mocks.docList.mockResolvedValue([
      meta("a", "带标签的", false, { tags: ["设计", "归档"] }),
      meta("b", "别的", false, { tags: ["设计"] }),
    ]);
    mocks.docThumbnail.mockResolvedValue({
      index: 0,
      id: "p",
      name: "页面-1",
      width: 100,
      height: 80,
      background: null,
      frame: null,
      watermark: null,
      decorations: [],
      items: [],
      background_image: null,
    } as unknown as PagePreview);
    renderDialog();
    const root = await dialog();
    const filter = await within(root).findByRole("group", { name: "按标签筛选" });
    await waitFor(() => expect(mocks.docThumbnail).toHaveBeenCalledWith({ id: "a" }));
    expect(mocks.docThumbnail).toHaveBeenCalledWith({ id: "b" });
    expect(root.querySelectorAll("[data-doc-thumb]")).toHaveLength(2);
    expect(rows(root)).toHaveLength(2);
    fireEvent.click(within(filter).getByRole("button", { name: "归档" }));
    expect(rows(root)).toHaveLength(1);
    expect(rows(root)[0]?.textContent).toContain("带标签的");
    // 再点一下取消筛选，全部回来
    fireEvent.click(within(filter).getByRole("button", { name: "归档" }));
    expect(rows(root)).toHaveLength(2);
    // 没有命中的标签筛选给出提示
    mocks.docList.mockResolvedValue([meta("c", "只有设计", false, { tags: ["设计"] })]);
  });

  it("缩略图滚到看得见才取；过滤把行卸掉再挂回来不重取", async () => {
    // 替身：只记下观察的对象，由测试决定哪一行「进了视口」
    const watched: { el: Element; cb: IntersectionObserverCallback }[] = [];
    class StubObserver {
      private readonly cb: IntersectionObserverCallback;
      constructor(cb: IntersectionObserverCallback) {
        this.cb = cb;
      }
      observe(el: Element) {
        watched.push({ el, cb: this.cb });
      }
      unobserve() {}
      disconnect() {}
      takeRecords() {
        return [];
      }
    }
    const original = globalThis.IntersectionObserver;
    globalThis.IntersectionObserver = StubObserver as unknown as typeof IntersectionObserver;
    try {
      mocks.docList.mockResolvedValue([meta("a", "甲", false), meta("b", "乙", false)]);
      mocks.docThumbnail.mockResolvedValue({
        index: 0,
        id: "p",
        name: "页面-1",
        width: 100,
        height: 80,
        background: null,
        frame: null,
        watermark: null,
        decorations: [],
        items: [],
        background_image: null,
      } as unknown as PagePreview);
      renderDialog();
      const root = await dialog();
      await within(root).findByRole("button", { name: /甲/ });
      // 列表画出来了，但还没有一行进视口：一个缩略图都不取
      expect(root.querySelectorAll("[data-doc-thumb]")).toHaveLength(2);
      expect(mocks.docThumbnail).not.toHaveBeenCalled();
      const scrollIntoView = (id: string) => {
        const el = root.querySelector(`[data-doc-thumb="${id}"]`);
        watched
          .find((entry) => entry.el === el)
          ?.cb(
            [{ target: el, isIntersecting: true } as unknown as IntersectionObserverEntry],
            {} as IntersectionObserver,
          );
      };
      scrollIntoView("b");
      await waitFor(() => expect(mocks.docThumbnail).toHaveBeenCalledWith({ id: "b" }));
      expect(mocks.docThumbnail).not.toHaveBeenCalledWith({ id: "a" });
      scrollIntoView("a");
      await waitFor(() => expect(mocks.docThumbnail).toHaveBeenCalledTimes(2));
      // 按标题过滤把「甲」卸掉，再清掉：「甲」挂回来，缩略图用缓存，不重取
      const search = within(root).getByRole("searchbox", { name: "按标题过滤" });
      fireEvent.change(search, { target: { value: "乙" } });
      expect(rows(root)).toHaveLength(1);
      fireEvent.change(search, { target: { value: "" } });
      expect(rows(root)).toHaveLength(2);
      await waitFor(() => expect(root.querySelector('[data-doc-thumb="a"]')?.childElementCount).toBe(1));
      expect(mocks.docThumbnail).toHaveBeenCalledTimes(2);
    } finally {
      globalThis.IntersectionObserver = original;
    }
  });

  it("切到英文后标题、搜索框、列头与标记都换语言", async () => {
    await changeLanguage("en");
    renderDialog();
    const root = await screen.findByRole("dialog", { name: "Open" });
    expect(within(root).getByRole("searchbox", { name: "Filter by title" })).toBeInTheDocument();
    expect(within(root).getByText("Modified")).toBeInTheDocument();
    expect(
      within(within(root).getByRole("button", { name: /订单流程/ })).getByText("Open"),
    ).toBeInTheDocument();
  });
});
