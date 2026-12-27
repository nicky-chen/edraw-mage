import { describe, expect, it, vi } from "vitest";

const ipc = vi.hoisted(() => ({
  layerAdd: vi.fn(() => Promise.resolve({ from: "layer_add" })),
  layerRemove: vi.fn(() => Promise.resolve({})),
  layerRename: vi.fn(() => Promise.resolve({})),
  layerReorder: vi.fn(() => Promise.resolve({})),
  layerSet: vi.fn(() => Promise.resolve({})),
  layerMoveElements: vi.fn(() => Promise.resolve({})),
}));

vi.mock("@/lib/ipc", () => ipc);

import { runLayerAction } from "@/lib/layers";

describe("图层操作的转发", () => {
  it("每种操作发对应的命令，请求带上缩放；默认层（null）不带图层标识，没给的项不带字段", async () => {
    const next = await runLayerAction({ kind: "add" }, 1.5);
    expect(next).toEqual({ from: "layer_add" });
    expect(ipc.layerAdd).toHaveBeenLastCalledWith({ zoom: 1.5 });
    await runLayerAction({ kind: "add", name: "注释" }, 1);
    expect(ipc.layerAdd).toHaveBeenLastCalledWith({ name: "注释", zoom: 1 });

    await runLayerAction({ kind: "remove", id: "a" }, 2);
    expect(ipc.layerRemove).toHaveBeenLastCalledWith({ id: "a", zoom: 2 });
    await runLayerAction({ kind: "remove", id: null }, 2);
    expect(ipc.layerRemove).toHaveBeenLastCalledWith({ zoom: 2 });

    await runLayerAction({ kind: "remove", id: "a", destination: "b" }, 1);
    expect(ipc.layerRemove).toHaveBeenLastCalledWith({ id: "a", destination: "b", zoom: 1 });
    await runLayerAction({ kind: "remove", id: "a", delete_count: 3 }, 1);
    expect(ipc.layerRemove).toHaveBeenLastCalledWith({ id: "a", delete_count: 3, zoom: 1 });

    await runLayerAction({ kind: "rename", id: "a", name: "底稿" }, 1);
    expect(ipc.layerRename).toHaveBeenLastCalledWith({ id: "a", name: "底稿", zoom: 1 });

    await runLayerAction({ kind: "reorder", id: "a", order: "up" }, 1);
    expect(ipc.layerReorder).toHaveBeenLastCalledWith({ id: "a", order: "up", zoom: 1 });
    await runLayerAction({ kind: "reorder", id: "a", order: { to: { index: 2 } } }, 1);
    expect(ipc.layerReorder).toHaveBeenLastCalledWith({
      id: "a",
      order: { to: { index: 2 } },
      zoom: 1,
    });

    // layer_set 的三个开关是必带的可空字段：没给的项是 null（不改）
    await runLayerAction({ kind: "set", id: "a", visible: false }, 1);
    expect(ipc.layerSet).toHaveBeenLastCalledWith({
      id: "a",
      visible: false,
      locked: null,
      active: null,
      zoom: 1,
    });
    await runLayerAction({ kind: "set", id: null, locked: true, active: true }, 1);
    expect(ipc.layerSet).toHaveBeenLastCalledWith({
      visible: null,
      locked: true,
      active: true,
      zoom: 1,
    });

    // 把选中的元素移到某一层：不给 ids 就是当前选择集
    await runLayerAction({ kind: "move_elements", layer: "a" }, 1);
    expect(ipc.layerMoveElements).toHaveBeenLastCalledWith({
      require_visible: true,
      layer: "a",
      zoom: 1,
    });
    await runLayerAction({ kind: "move_elements", layer: null, ids: ["e1", "e2"] }, 1);
    expect(ipc.layerMoveElements).toHaveBeenLastCalledWith({
      require_visible: true,
      ids: ["e1", "e2"],
      zoom: 1,
    });
  });

  it("引擎拒收时原样抛出（消息可以直接展示）", async () => {
    ipc.layerRemove.mockRejectedValueOnce(new Error("默认图层不能删除"));
    await expect(runLayerAction({ kind: "remove", id: null }, 1)).rejects.toThrow(
      "默认图层不能删除",
    );
  });
});
