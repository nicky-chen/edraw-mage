import { render, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const { assetGetMock } = vi.hoisted(() => ({ assetGetMock: vi.fn() }));

vi.mock("@/lib/ipc", () => ({ assetGet: assetGetMock }));

import { PageBackground } from "./PageBackground";

/** 一个带页面大小的 svg 容器：背景图画在里面（与画布 / 放映里的结构一致）。 */
function renderBackground(
  image: { href: string; fit: "stretch" | "tile" | "center"; width: number; height: number } | null,
) {
  return render(
    <svg viewBox="0 0 400 300">
      <PageBackground image={image} width={400} height={300} />
    </svg>,
  );
}

beforeEach(() => {
  assetGetMock.mockReset();
  assetGetMock.mockResolvedValue({
    id: "bg-1",
    mime: "image/png",
    width: 100,
    height: 80,
    data_url: "data:image/png;base64,AAAA",
  });
});

describe("页面背景图", () => {
  it("铺满：一张 image 铺到整页", async () => {
    const { container } = renderBackground({
      href: "asset:bg-1",
      fit: "stretch",
      width: 100,
      height: 80,
    });
    await waitFor(() => expect(container.querySelector("image")).not.toBeNull());
    const image = container.querySelector("image") as SVGImageElement;
    expect(image.getAttribute("href")).toBe("data:image/png;base64,AAAA");
    expect(image.getAttribute("width")).toBe("400");
    expect(image.getAttribute("height")).toBe("300");
    expect(assetGetMock).toHaveBeenCalledWith({ id: "bg-1" });
  });

  it("平铺：用 pattern 按原始尺寸重复", async () => {
    const { container } = renderBackground({
      href: "asset:bg-1",
      fit: "tile",
      width: 100,
      height: 80,
    });
    await waitFor(() => expect(container.querySelector("pattern")).not.toBeNull());
    const pattern = container.querySelector("pattern") as SVGPatternElement;
    expect(pattern.getAttribute("width")).toBe("100");
    expect(pattern.getAttribute("height")).toBe("80");
    expect(container.querySelector("rect")?.getAttribute("fill")).toBe(
      `url(#${pattern.id})`,
    );
  });

  it("居中：按原始尺寸放在页面正中", async () => {
    const { container } = renderBackground({
      href: "asset:bg-1",
      fit: "center",
      width: 100,
      height: 80,
    });
    await waitFor(() => expect(container.querySelector("image")).not.toBeNull());
    const image = container.querySelector("image") as SVGImageElement;
    expect(image.getAttribute("x")).toBe("150");
    expect(image.getAttribute("y")).toBe("110");
    expect(image.getAttribute("width")).toBe("100");
  });

  it("没有背景图或资源取不到时什么都不画", async () => {
    const none = renderBackground(null);
    expect(none.container.querySelector("image")).toBeNull();
    none.unmount();

    assetGetMock.mockRejectedValue(new Error("gone"));
    const missing = renderBackground({
      href: "asset:nope",
      fit: "stretch",
      width: 100,
      height: 80,
    });
    await waitFor(() => expect(assetGetMock).toHaveBeenCalled());
    expect(missing.container.querySelector("image")).toBeNull();
  });
});
