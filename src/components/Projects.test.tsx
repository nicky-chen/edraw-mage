import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { changeLanguage } from "@/i18n";
import { project } from "@/lib/ipc";
import type { ProjectReply } from "@/lib/types/bindings/ProjectReply";
import type { SceneDto } from "@/lib/types/bindings/SceneDto";
import { useEffect, type ContextType } from "react";
import { useProjectFiles, type ProjectContext } from "./Projects";

vi.mock("@tauri-apps/api/core", () => ({ isTauri: () => true }));
vi.mock("@/lib/ipc", () => ({ project: vi.fn(), docList: vi.fn() }));

type Files = NonNullable<ContextType<typeof ProjectContext>>;

const command = vi.mocked(project);
const proceed = vi.fn();
/** hook 装场景的出口（App 里换编辑器的那一步）：要按调用顺序断言。 */
const open = vi.fn();
/** Harness 最近一次渲染拿到的动作表：测试直接调 `files.*`。 */
let files!: Files;
function Harness() {
  const { dialogs, beforeClose, ...rest } = useProjectFiles(
    { doc: { id: "active" } } as SceneDto,
    open,
    vi.fn(),
  );
  useEffect(() => {
    files = rest.files;
  });
  return (
    <>
      <button onClick={() => files.save()}>save</button>
      <button onClick={() => void rest.saveTab("background")}>other</button>
      <button onClick={() => files.savePage("p")}>page</button>
      <button onClick={() => void beforeClose("background", "文档 B", proceed)}>close</button>
      {dialogs}
    </>
  );
}

const click = async (name: string) => fireEvent.click(await screen.findByRole("button", { name }));
beforeEach(async () => {
  command.mockReset();
  proceed.mockReset();
  open.mockReset();
  await changeLanguage("zh");
  render(<Harness />);
});

/** 一个由测试决定何时返回的 IPC 应答。 */
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}
const opened = (id: string): Extract<ProjectReply, { kind: "opened" }> => ({
  kind: "opened",
  scene: { doc: { id } } as SceneDto,
  warnings: [],
});

it.each([
  ["save", "active", false],
  ["other", "background", true],
] as const)("%s 保存失败后重试只针对原标签", async (button, id, saveAs) => {
  command
    .mockRejectedValueOnce(new Error("只读"))
    .mockRejectedValueOnce(new Error("目录失效"))
    .mockResolvedValueOnce({ kind: "done" });
  await click(button);
  await screen.findByText("只读");
  await click("另存为");
  await screen.findByText("目录失效");
  await click("另存为");
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(command.mock.calls.map(([req]) => req)).toEqual([
    { kind: "save", id, save_as: saveAs },
    { kind: "save", id, save_as: true },
    { kind: "save", id, save_as: true },
  ]);
});

it("关闭前保存失败，取消另存仍可返回确认，只有保存成功才继续关闭", async () => {
  command
    .mockResolvedValueOnce({ kind: "changed", changed: true })
    .mockRejectedValueOnce(new Error("只读"))
    .mockResolvedValueOnce({ kind: "cancelled" })
    .mockRejectedValueOnce(new Error("只读"))
    .mockResolvedValueOnce({ kind: "done" });
  await click("close");
  await click("保存");
  await click("另存为");
  await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
  expect(screen.getByRole("dialog", { name: "文档 B" })).toBeTruthy();
  expect(proceed).not.toHaveBeenCalled();
  await click("保存");
  await click("另存为");
  await waitFor(() => expect(proceed).toHaveBeenCalledTimes(1));
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(command).toHaveBeenLastCalledWith({ kind: "save", id: "background", save_as: true });
});

it("取消错误提示不丢弃修改，单页保存失败不提供整份工程另存", async () => {
  command.mockRejectedValue(new Error("无权限"));
  await click("save");
  await click("取消");
  expect(command).toHaveBeenCalledTimes(1);
  await click("page");
  await screen.findByText("无权限");
  expect(screen.queryByRole("button", { name: "另存为" })).toBeNull();
  expect(command).toHaveBeenLastCalledWith({ kind: "save_page", id: "active", page: "p" });
});

describe("一次拖进多个工程文件：逐个打开", () => {
  it("桌面端按路径打开：后一个的 IPC 在前一个装进编辑器之后才发，应答顺序 = 文件顺序", async () => {
    const a = deferred<ProjectReply>();
    const b = deferred<ProjectReply>();
    // 每次装场景时已经发出去几个 IPC、每次发 IPC 时已经装了几次场景：两边互相印证「先后」
    const sentWhenOpened: number[] = [];
    const openedWhenSent: number[] = [];
    open.mockImplementation(() => {
      sentWhenOpened.push(command.mock.calls.length);
    });
    command
      .mockImplementationOnce(() => a.promise)
      .mockImplementationOnce(() => {
        openedWhenSent.push(open.mock.calls.length);
        return b.promise;
      });
    files.openPath("a");
    files.openPath("b");
    // 两个都调了，IPC 只发出 a 的那一个（b 要等 a 装进编辑器）
    await waitFor(() => expect(command).toHaveBeenCalledTimes(1));
    expect(command.mock.calls.map(([req]) => req)).toEqual([{ kind: "open_path", path: "a" }]);
    a.resolve(opened("a"));
    await waitFor(() => expect(open).toHaveBeenCalledTimes(1));
    expect(open).toHaveBeenLastCalledWith(opened("a").scene);
    // a 装进编辑器之后 b 的 IPC 才发
    await waitFor(() => expect(command).toHaveBeenCalledTimes(2));
    expect(command).toHaveBeenLastCalledWith({ kind: "open_path", path: "b" });
    expect(sentWhenOpened).toEqual([1]);
    expect(openedWhenSent).toEqual([1]);
    b.resolve(opened("b"));
    await waitFor(() => expect(open).toHaveBeenCalledTimes(2));
    // 最终停在编辑器里的是最后拖进来的那一份
    expect(open.mock.calls.map(([scene]) => (scene as SceneDto).doc.id)).toEqual(["a", "b"]);
    expect(sentWhenOpened).toEqual([1, 2]);
  });

  it("浏览器里拖进多个文件：读完各自排进同一条队，前一份装进编辑器之后才导入下一份", async () => {
    const first = deferred<ProjectReply>();
    const second = deferred<ProjectReply>();
    command
      .mockImplementationOnce(() => first.promise)
      .mockImplementationOnce(() => second.promise);
    files.openFile(new File(["a"], "a.emage"));
    files.openFile(new File(["b"], "b.emage"));
    // 读文件是各读各的：第一份读完就发，第二份读完也得等
    await waitFor(() => expect(command).toHaveBeenCalledTimes(1));
    expect(command.mock.calls[0][0].kind).toBe("import");
    first.resolve(opened("first"));
    await waitFor(() => expect(command).toHaveBeenCalledTimes(2));
    expect(command.mock.calls[1][0].kind).toBe("import");
    // 两次导入的 data 都是自己的文件（不串）
    expect((command.mock.calls[0][0] as { data: string }).data).not.toBe(
      (command.mock.calls[1][0] as { data: string }).data,
    );
    second.resolve(opened("second"));
    await waitFor(() => expect(open).toHaveBeenCalledTimes(2));
    expect(open.mock.calls.map(([scene]) => (scene as SceneDto).doc.id)).toEqual([
      "first",
      "second",
    ]);
  });

  it("前一个打开失败：报错，但不挡队列后面的文件", async () => {
    command.mockRejectedValueOnce(new Error("格式不认识")).mockResolvedValueOnce(opened("b"));
    files.openPath("a");
    files.openPath("b");
    await screen.findByText("格式不认识");
    await waitFor(() => expect(open).toHaveBeenCalledWith(opened("b").scene));
    expect(command).toHaveBeenCalledTimes(2);
  });
});
