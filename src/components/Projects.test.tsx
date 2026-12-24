import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
import { changeLanguage } from "@/i18n";
import { project } from "@/lib/ipc";
import type { SceneDto } from "@/lib/types/bindings/SceneDto";
import { useProjectFiles } from "./Projects";

vi.mock("@tauri-apps/api/core", () => ({ isTauri: () => true }));
vi.mock("@/lib/ipc", () => ({ project: vi.fn(), docList: vi.fn() }));

const command = vi.mocked(project);
const proceed = vi.fn();
function Harness() {
  const { dialogs, files, saveTab, beforeClose } = useProjectFiles(
    { doc: { id: "active" } } as SceneDto,
    vi.fn(),
    vi.fn(),
  );
  return (
    <>
      <button onClick={() => files.save()}>save</button>
      <button onClick={() => void saveTab("background")}>other</button>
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
  await changeLanguage("zh");
  render(<Harness />);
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
