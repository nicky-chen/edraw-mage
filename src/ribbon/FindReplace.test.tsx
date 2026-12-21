import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi, type Mock } from "vitest";

import { changeLanguage } from "@/i18n";
import type { TextHit } from "@/lib/types/bindings/TextHit";

import { FindReplaceDialog, type ReplaceRequest } from "./FindReplaceDialog";

const HITS: TextHit[] = [
  { page_index: 0, element_id: "e1", start: 2, len: 2 },
  { page_index: 0, element_id: "e2", start: 0, len: 2 },
  { page_index: 1, element_id: "e3", start: 4, len: 2 },
];

const findInput = () => screen.getByRole("searchbox", { name: "查找" });
const replaceInput = () => screen.getByRole("textbox", { name: "替换为" });
/** 结果计数（「第 i / n 个」或无结果提示）。 */
const status = () => screen.getByRole("status");

function setup(
  options: { hits?: TextHit[]; replace?: Mock<(req: ReplaceRequest) => Promise<void>> } = {},
) {
  const find = vi.fn(() => Promise.resolve(options.hits ?? HITS));
  const replace = options.replace ?? vi.fn(() => Promise.resolve(undefined));
  const goTo = vi.fn();
  const onClose = vi.fn();
  const view = render(
    <FindReplaceDialog open find={find} replace={replace} goTo={goTo} onClose={onClose} />,
  );
  return { find, replace, goTo, onClose, ...view };
}

beforeEach(async () => {
  await changeLanguage("zh");
});

describe("查找和替换对话框", () => {
  it("打开时提示输入；查找内容为空不发请求", () => {
    const { find } = setup();
    expect(screen.getByRole("dialog", { name: "查找和替换" })).toBeInTheDocument();
    expect(status()).toHaveTextContent("输入要查找的内容");
    expect(find).not.toHaveBeenCalled();
    // 没有结果时跳转与替换都不可用
    expect(screen.getByRole("button", { name: "下一个" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "替换" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "全部替换" })).toBeDisabled();
  });

  it("输入即查（引擎在原文里搜）：结果计数「第 1 / n 个」，输入阶段不跳转", async () => {
    const { find, goTo } = setup();
    fireEvent.change(findInput(), { target: { value: "节点" } });
    await waitFor(() => expect(status()).toHaveTextContent("第 1 / 3 个"));
    expect(find).toHaveBeenCalledWith({ query: "节点", case_sensitive: false, whole_word: false });
    expect(goTo).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "下一个" })).toBeEnabled();
  });

  it("回车 / 下一个往后走，到头循环；上一个往前走；每一步都跳到那一处", async () => {
    const { goTo } = setup();
    fireEvent.change(findInput(), { target: { value: "节点" } });
    await waitFor(() => expect(status()).toHaveTextContent("第 1 / 3 个"));
    fireEvent.keyDown(findInput(), { key: "Enter" });
    expect(goTo).toHaveBeenLastCalledWith(HITS[1]);
    expect(status()).toHaveTextContent("第 2 / 3 个");
    fireEvent.click(screen.getByRole("button", { name: "下一个" }));
    expect(goTo).toHaveBeenLastCalledWith(HITS[2]);
    expect(status()).toHaveTextContent("第 3 / 3 个");
    fireEvent.click(screen.getByRole("button", { name: "下一个" }));
    expect(goTo).toHaveBeenLastCalledWith(HITS[0]);
    expect(status()).toHaveTextContent("第 1 / 3 个");
    fireEvent.click(screen.getByRole("button", { name: "上一个" }));
    expect(goTo).toHaveBeenLastCalledWith(HITS[2]);
    // Shift + 回车是上一个
    fireEvent.keyDown(findInput(), { key: "Enter", shiftKey: true });
    expect(goTo).toHaveBeenLastCalledWith(HITS[1]);
  });

  it("区分大小写 / 全字匹配勾选后带着选项重查", async () => {
    const { find } = setup();
    fireEvent.change(findInput(), { target: { value: "node" } });
    await waitFor(() => expect(find).toHaveBeenCalledTimes(1));
    fireEvent.click(screen.getByRole("checkbox", { name: "区分大小写" }));
    await waitFor(() =>
      expect(find).toHaveBeenLastCalledWith({
        query: "node",
        case_sensitive: true,
        whole_word: false,
      }),
    );
    fireEvent.click(screen.getByRole("checkbox", { name: "全字匹配" }));
    await waitFor(() =>
      expect(find).toHaveBeenLastCalledWith({
        query: "node",
        case_sensitive: true,
        whole_word: true,
      }),
    );
  });

  it("没有匹配时提示「没有找到」", async () => {
    setup({ hits: [] });
    fireEvent.change(findInput(), { target: { value: "不存在" } });
    await waitFor(() => expect(status()).toHaveTextContent("没有找到「不存在」"));
    expect(screen.getByRole("button", { name: "替换" })).toBeDisabled();
  });

  it("「替换」只换当前这一处：带上它所在的元素与位置；替换后重查并跳到下一处", async () => {
    const { replace, goTo } = setup();
    fireEvent.change(findInput(), { target: { value: "节点" } });
    await waitFor(() => expect(status()).toHaveTextContent("第 1 / 3 个"));
    fireEvent.change(replaceInput(), { target: { value: "步骤" } });
    fireEvent.click(screen.getByRole("button", { name: "替换" }));
    await waitFor(() => expect(replace).toHaveBeenCalledTimes(1));
    expect(replace).toHaveBeenCalledWith({
      query: "节点",
      replacement: "步骤",
      case_sensitive: false,
      whole_word: false,
      scope: "current",
      element_id: "e1",
      start: 2,
    } satisfies ReplaceRequest);
    expect(await screen.findByText("替换完成，剩余 3 处")).toBeInTheDocument();
    // 重查后当前项落在同一位置的下一处
    expect(goTo).toHaveBeenLastCalledWith(HITS[0]);
  });

  it("「本页全部替换」的范围是当前页；「全部替换」的范围是全部页面", async () => {
    const { replace } = setup();
    fireEvent.change(findInput(), { target: { value: "节点" } });
    await waitFor(() => expect(status()).toHaveTextContent("第 1 / 3 个"));
    fireEvent.click(screen.getByRole("button", { name: "本页全部替换" }));
    await waitFor(() => expect(replace).toHaveBeenCalledTimes(1));
    expect(replace.mock.calls[0][0]).toMatchObject({ scope: "page" });
    expect(replace.mock.calls[0][0]).not.toHaveProperty("element_id");
    expect(await screen.findByText("替换完成，剩余 3 处")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "全部替换" }));
    await waitFor(() => expect(replace).toHaveBeenCalledTimes(2));
    expect(replace.mock.calls[1][0]).toMatchObject({ scope: "all" });
  });

  it("全部替换后没有剩余：提示并禁用替换类按钮", async () => {
    const find = vi.fn().mockResolvedValueOnce(HITS).mockResolvedValue([]);
    const replace = vi.fn(() => Promise.resolve(undefined));
    render(
      <FindReplaceDialog open find={find} replace={replace} goTo={vi.fn()} onClose={vi.fn()} />,
    );
    fireEvent.change(findInput(), { target: { value: "节点" } });
    await waitFor(() => expect(status()).toHaveTextContent("第 1 / 3 个"));
    fireEvent.click(screen.getByRole("button", { name: "全部替换" }));
    expect(await screen.findByText("替换完成，没有剩余的匹配")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "替换" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "全部替换" })).toBeDisabled();
  });

  it("替换失败（比如这一处文字已经变了）：消息显示出来，并重查回到现状", async () => {
    const find = vi.fn().mockResolvedValueOnce(HITS).mockResolvedValue([]);
    const replace = vi.fn(() =>
      Promise.reject(new Error("未找到: 这一处文字已经变了，请重新查找")),
    );
    render(
      <FindReplaceDialog open find={find} replace={replace} goTo={vi.fn()} onClose={vi.fn()} />,
    );
    fireEvent.change(findInput(), { target: { value: "节点" } });
    await waitFor(() => expect(status()).toHaveTextContent("第 1 / 3 个"));
    fireEvent.click(screen.getByRole("button", { name: "替换" }));
    expect(await screen.findByText("未找到: 这一处文字已经变了，请重新查找")).toBeInTheDocument();
    await waitFor(() => expect(status()).toHaveTextContent("没有找到「节点」"));
    expect(find).toHaveBeenCalledTimes(2);
  });

  it("先发的查找后到时不能盖掉新结果", async () => {
    let resolveFirst: (hits: TextHit[]) => void = () => undefined;
    const find = vi
      .fn()
      .mockImplementationOnce(() => new Promise<TextHit[]>((resolve) => (resolveFirst = resolve)))
      .mockImplementation(() => Promise.resolve([HITS[2]]));
    const goTo = vi.fn();
    render(<FindReplaceDialog open find={find} replace={vi.fn()} goTo={goTo} onClose={vi.fn()} />);
    fireEvent.change(findInput(), { target: { value: "节" } });
    fireEvent.change(findInput(), { target: { value: "节点" } });
    await waitFor(() => expect(status()).toHaveTextContent("第 1 / 1 个"));
    resolveFirst(HITS);
    // 旧结果到达后计数仍是新结果的
    await Promise.resolve();
    expect(status()).toHaveTextContent("第 1 / 1 个");
  });

  it("关闭按钮收起对话框", () => {
    const { onClose } = setup();
    fireEvent.click(screen.getByRole("button", { name: "关闭" }));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("open 为假时不渲染，但输入留着：关掉再打开还是刚才的内容", async () => {
    const find = vi.fn(() => Promise.resolve(HITS));
    const props = { find, replace: vi.fn(), goTo: vi.fn(), onClose: vi.fn() };
    const view = render(<FindReplaceDialog open {...props} />);
    fireEvent.change(findInput(), { target: { value: "节点" } });
    await waitFor(() => expect(status()).toHaveTextContent("第 1 / 3 个"));
    view.rerender(<FindReplaceDialog open={false} {...props} />);
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    view.rerender(<FindReplaceDialog open {...props} />);
    expect(findInput()).toHaveValue("节点");
  });
});

it("只查当前页时不跨页，替换框回车使用这一页的命中，组字回车不替换", async () => {
  const replace = vi.fn().mockResolvedValue(undefined);
  const goTo = vi.fn();
  render(
    <FindReplaceDialog
      open
      activePage={1}
      find={vi.fn().mockResolvedValue(HITS)}
      replace={replace}
      goTo={goTo}
      onClose={vi.fn()}
    />,
  );
  fireEvent.change(findInput(), { target: { value: "节点" } });
  await waitFor(() => expect(status()).toHaveTextContent("第 1 / 3 个"));
  fireEvent.click(screen.getByRole("checkbox", { name: "所有页面" }));
  expect(status()).toHaveTextContent("第 1 / 1 个");
  expect(screen.queryByRole("button", { name: "全部替换" })).toBeNull();
  fireEvent.keyDown(findInput(), { key: "Enter" });
  expect(goTo).toHaveBeenLastCalledWith(HITS[2]);
  fireEvent.change(replaceInput(), { target: { value: "流程" } });
  fireEvent.keyDown(replaceInput(), { key: "Enter", isComposing: true });
  expect(replace).not.toHaveBeenCalled();
  fireEvent.keyDown(replaceInput(), { key: "Enter" });
  expect(replace).toHaveBeenCalledWith(
    expect.objectContaining({ element_id: "e3", start: 4, replacement: "流程", scope: "current" }),
  );
  await screen.findByText("替换完成，剩余 1 处");
});
it("等待新查询期间不可替换旧命中", async () => {
  const find = vi
    .fn()
    .mockResolvedValueOnce(HITS)
    .mockReturnValueOnce(new Promise(() => {}));
  render(<FindReplaceDialog open find={find} replace={vi.fn()} goTo={vi.fn()} onClose={vi.fn()} />);
  fireEvent.change(findInput(), { target: { value: "节" } });
  await waitFor(() => expect(status()).toHaveTextContent("第 1 / 3 个"));
  fireEvent.change(findInput(), { target: { value: "节点" } });
  expect(screen.getByRole("button", { name: "替换" })).toBeDisabled();
});
