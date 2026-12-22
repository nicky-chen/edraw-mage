import { renderHook, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const { assetGetMock } = vi.hoisted(() => ({ assetGetMock: vi.fn() }));

vi.mock("@/lib/ipc", () => ({ assetGet: assetGetMock }));

import { loadImageAsset, useImageAsset } from "@/lib/imageSources";

/** 缓存是页面级的（跨用例留着）：每条用例用自己的资源 id。 */
const asset = (id: string) => ({ id, mime: "image/png", width: 4, height: 3, data_url: `data:${id}` });

beforeEach(() => {
  assetGetMock.mockReset();
});

describe("图片资源缓存", () => {
  it("第一次见到一个引用时取一次：两个订阅者共用同一个请求，取回前为 null、取回后自动重画", async () => {
    let resolve!: (value: ReturnType<typeof asset>) => void;
    assetGetMock.mockReturnValue(new Promise((done) => (resolve = done)));
    const first = renderHook(() => useImageAsset("asset:shared-1"));
    const second = renderHook(() => useImageAsset("asset:shared-1"));
    expect(first.result.current).toBeNull();
    expect(second.result.current).toBeNull();
    expect(assetGetMock).toHaveBeenCalledTimes(1);
    expect(assetGetMock).toHaveBeenCalledWith({ id: "shared-1" });

    resolve(asset("shared-1"));
    await waitFor(() => expect(first.result.current).toEqual(asset("shared-1")));
    expect(second.result.current).toEqual(asset("shared-1"));
    expect(assetGetMock).toHaveBeenCalledTimes(1);
  });

  it("取过之后，新来的订阅者直接命中缓存", async () => {
    assetGetMock.mockResolvedValue(asset("cached-1"));
    await waitFor(() =>
      expect(renderHook(() => useImageAsset("asset:cached-1")).result.current).toBeNull(),
    );
    const late = renderHook(() => useImageAsset("asset:cached-1"));
    await waitFor(() => expect(late.result.current).toEqual(asset("cached-1")));
    const again = renderHook(() => useImageAsset("asset:cached-1"));
    expect(again.result.current).toEqual(asset("cached-1"));
    expect(assetGetMock).toHaveBeenCalledTimes(1);
  });

  it("取不到的资源（库里没有、后端报错）一直是 null，不再反复取", async () => {
    assetGetMock.mockRejectedValue(new Error("not found"));
    const view = renderHook(({ id }: { id: string }) => useImageAsset(id), {
      initialProps: { id: "asset:missing-1" },
    });
    await waitFor(() => expect(assetGetMock).toHaveBeenCalledTimes(1));
    expect(view.result.current).toBeNull();
    view.rerender({ id: "asset:missing-1" });
    view.unmount();
    const later = renderHook(() => useImageAsset("asset:missing-1"));
    expect(later.result.current).toBeNull();
    expect(assetGetMock).toHaveBeenCalledTimes(1);
  });

  it("编辑器等待在途的原图，原生画布没有订阅者也能载入", async () => {
    const image = asset("edit-1");
    assetGetMock.mockResolvedValue(image);
    const first = loadImageAsset("asset:edit-1");
    const second = loadImageAsset("asset:edit-1");
    expect(await first).toEqual(image);
    expect(await second).toEqual(image);
    expect(await loadImageAsset("asset:edit-1")).toEqual(image);
    expect(assetGetMock).toHaveBeenCalledTimes(1);
  });

  it("不是图片引用就不取", () => {
    assetGetMock.mockResolvedValue(asset("never"));
    expect(renderHook(() => useImageAsset(null)).result.current).toBeNull();
    expect(renderHook(() => useImageAsset(undefined)).result.current).toBeNull();
    expect(
      renderHook(() => useImageAsset("data:image/png;base64,AAAA")).result.current,
    ).toBeNull();
    expect(assetGetMock).not.toHaveBeenCalled();
  });
});
