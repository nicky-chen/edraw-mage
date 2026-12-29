import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const { mocks } = vi.hoisted(() => ({
  mocks: {
    list: vi.fn(),
    add: vi.fn(),
    remove: vi.fn(),
  },
}));

vi.mock("@/lib/ipc", () => ({
  scratchList: mocks.list,
  scratchAdd: mocks.add,
  scratchRemove: mocks.remove,
}));

import { changeLanguage } from "@/i18n";
import { EditorActionsContext, type EditorActions } from "@/lib/editorActions";
import type { SceneDto } from "@/lib/types/bindings/SceneDto";
import { ScratchPane } from "./ScratchPane";

function mount(onPut = vi.fn(), selection: string[] = ["e1"]) {
  const scene = {
    page: { width: 842, height: 595 },
    selection: { ids: selection },
  } as unknown as SceneDto;
  const actions = { scene } as unknown as EditorActions;
  render(
    <EditorActionsContext.Provider value={actions}>
      <ScratchPane onPut={onPut} />
    </EditorActionsContext.Provider>,
  );
  return onPut;
}

describe("便签簿面板", () => {
  beforeEach(async () => {
    await changeLanguage("zh");
    mocks.list.mockReset().mockResolvedValue([]);
    mocks.add.mockReset();
    mocks.remove.mockReset();
  });

  it("空列表给提示；有选区时「存入便签簿」可用，存完显示新条目", async () => {
    mocks.add.mockResolvedValue([{ id: "s1", created_at: BigInt(1_700_000_000_000), count: 2 }]);
    mount();
    expect(await screen.findByText(/还没有便签/)).toBeInTheDocument();
    const add = screen.getByRole("button", { name: "存入便签簿" });
    expect(add).toBeEnabled();
    fireEvent.click(add);
    await waitFor(() => expect(mocks.add).toHaveBeenCalledWith({}));
    expect(await screen.findByText("2 个图形")).toBeInTheDocument();
  });

  it("没有选区时存不进去；点条目把它放到落点、点删除调 scratchRemove", async () => {
    mocks.list.mockResolvedValue([{ id: "s1", created_at: BigInt(1_700_000_000_000), count: 1 }]);
    mocks.remove.mockResolvedValue([]);
    const onPut = vi.fn();
    mount(onPut, []);
    expect(screen.getByRole("button", { name: "存入便签簿" })).toBeDisabled();
    const item = await screen.findByRole("button", { name: /1 个图形/ });
    fireEvent.click(item);
    expect(onPut).toHaveBeenCalledWith("s1", { x: 421, y: 297.5 });
    expect(screen.getByRole("button", { name: "删除这条便签" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "删除这条便签" }));
    await waitFor(() => expect(mocks.remove).toHaveBeenCalledWith({ id: "s1" }));
    expect(await screen.findByText(/还没有便签/)).toBeInTheDocument();
  });
});
