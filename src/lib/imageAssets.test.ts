import { beforeEach, describe, expect, it, vi } from "vitest";

const { isTauriMock, readMock, pickMock } = vi.hoisted(() => ({
  isTauriMock: vi.fn(() => false),
  readMock: vi.fn(),
  pickMock: vi.fn(),
}));

vi.mock("@tauri-apps/api/core", () => ({ isTauri: isTauriMock }));
vi.mock("@/lib/ipc", () => ({ imageReadFile: readMock, pickImageFile: pickMock }));

import {
  ASSET_HREF_PREFIX,
  assetIdOfHref,
  chooseImage,
  fileToDataUrl,
  imageBatchFits,
  imageFilesOf,
  IMAGE_ACCEPT,
  ImageTooLargeError,
  isFileDrag,
  isImageFile,
  MAX_IMAGE_BYTES,
  readImagePick,
} from "@/lib/imageAssets";

/** 1×1 的 PNG 的头几个字节（这里只验证读取与转交，不解码）。 */
const PNG_BYTES = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);
const PNG_BASE64 = "iVBORw0KGgo=";

/** 桌面端系统对话框选完时引擎给回的那一份。 */
const PICKED = {
  name: "dot.png",
  mime: "image/png",
  width: 1,
  height: 1,
  data_url: "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAAB",
};

function picture(name: string, type: string, bytes = PNG_BYTES): File {
  return new File([bytes], name, { type });
}

beforeEach(() => {
  document.body.innerHTML = "";
  isTauriMock.mockReset();
  isTauriMock.mockReturnValue(false);
  readMock.mockReset();
  pickMock.mockReset();
});

describe("图片引用", () => {
  it("从渲染项的 href 里取出资源 id；不是图片引用、或 id 是空的都算没有", () => {
    expect(ASSET_HREF_PREFIX).toBe("asset:");
    expect(assetIdOfHref("asset:7f3a")).toBe("7f3a");
    expect(assetIdOfHref("data:image/png;base64,AAAA")).toBeNull();
    expect(assetIdOfHref("asset:")).toBeNull();
    expect(assetIdOfHref("")).toBeNull();
    expect(assetIdOfHref(null)).toBeNull();
    expect(assetIdOfHref(undefined)).toBeNull();
  });
});

describe("认图片文件", () => {
  it("类型标了是这几种图片就算，扩展名对得上也算（拖进来的文件不一定带类型）", () => {
    expect(isImageFile({ name: "a.PNG", type: "image/png" })).toBe(true);
    expect(isImageFile({ name: "photo.JPG", type: "" })).toBe(true);
    expect(isImageFile({ name: "logo.svg", type: "" })).toBe(true);
    expect(isImageFile({ name: "anim.webp", type: "" })).toBe(true);
    expect(isImageFile({ name: "notes.txt", type: "" })).toBe(false);
    expect(isImageFile({ name: "clip.bmp", type: "image/bmp" })).toBe(false);
    expect(isImageFile({ name: "photo.jpeg.exe", type: "" })).toBe(false);
  });

  it("一批文件里只挑图片，保持原顺序；拖动的类型里有「Files」才是文件拖动", () => {
    const files = [
      picture("b.png", "image/png"),
      picture("readme.md", "text/markdown"),
      picture("a.jpg", ""),
    ];
    expect(imageFilesOf(files).map((file) => file.name)).toEqual(["b.png", "a.jpg"]);
    expect(imageFilesOf(undefined)).toEqual([]);
    expect(imageFilesOf(null)).toEqual([]);
    expect(isFileDrag(["Files"])).toBe(true);
    expect(isFileDrag(["application/x-edraw-symbol"])).toBe(false);
    expect(isFileDrag(undefined)).toBe(false);
  });

  it("文件选择框只列这几种图片", () => {
    expect(IMAGE_ACCEPT).toBe("image/png,image/jpeg,image/gif,image/webp,image/svg+xml");
  });
});

describe("读文件", () => {
  it("读成 data URL：浏览器按文件的类型标前缀", async () => {
    await expect(fileToDataUrl(picture("dot.png", "image/png"))).resolves.toBe(
      `data:image/png;base64,${PNG_BASE64}`,
    );
  });

  it("超过大小上限的文件不读就拒收（按专门的错误类型，界面好换文案）", async () => {
    const huge = { name: "huge.png", size: MAX_IMAGE_BYTES + 1, type: "image/png" } as File;
    await expect(fileToDataUrl(huge)).rejects.toBeInstanceOf(ImageTooLargeError);
  });
});

describe("一张待插入的图片", () => {
  it("桌面端选完的那一份原样转交；拖进窗口的路径由引擎按路径读", async () => {
    readMock.mockResolvedValue(PICKED);
    await expect(readImagePick({ kind: "picked", picked: PICKED })).resolves.toEqual({
      name: "dot.png",
      data_url: PICKED.data_url,
    });
    await expect(readImagePick({ kind: "path", path: "/tmp/dot.png" })).resolves.toEqual({
      name: "dot.png",
      data_url: PICKED.data_url,
    });
    expect(readMock).toHaveBeenCalledWith({ path: "/tmp/dot.png" });
  });

  it("页面里拿到的文件在这里读；引擎按路径读不了时原样抛出", async () => {
    readMock.mockRejectedValue(new Error("读取图片 dot.png 失败"));
    await expect(readImagePick({ kind: "path", path: "/nope.png" })).rejects.toThrow("读取图片");
    await expect(readImagePick({ kind: "file", file: picture("dot.png", "image/png") })).resolves.toEqual({
      name: "dot.png",
      data_url: `data:image/png;base64,${PNG_BASE64}`,
    });
  });
});

describe("选文件", () => {
  it("桌面端：走系统的文件对话框（引擎读好交回）；取消返回 null", async () => {
    isTauriMock.mockReturnValue(true);
    pickMock.mockResolvedValue(PICKED);
    await expect(chooseImage()).resolves.toEqual({ kind: "picked", picked: PICKED });
    pickMock.mockResolvedValue(null);
    await expect(chooseImage()).resolves.toBeNull();
    // 页面里不弹自己的文件选择框
    expect(document.querySelector("input[type='file']")).toBeNull();
  });

  it("浏览器：弹一个只列图片的文件选择框，选完给出文件并把它收掉", async () => {
    const choosing = chooseImage();
    const input = document.querySelector<HTMLInputElement>("input[type='file']");
    expect(input).not.toBeNull();
    expect(input?.accept).toBe(IMAGE_ACCEPT);
    const file = picture("dot.png", "image/png");
    Object.defineProperty(input, "files", { value: [file], configurable: true });
    input?.dispatchEvent(new Event("change"));
    await expect(choosing).resolves.toEqual({ kind: "file", file });
    // 选完（或取消）都不把节点留在页面里
    expect(document.querySelector("input[type='file']")).toBeNull();
  });

  it("浏览器：取消返回 null", async () => {
    const choosing = chooseImage();
    const input = document.querySelector<HTMLInputElement>("input[type='file']");
    input?.dispatchEvent(new Event("cancel"));
    await expect(choosing).resolves.toBeNull();
    expect(document.querySelector("input[type='file']")).toBeNull();
  });
});

it("批量上限按解码后的字节累加，恰好 48 MiB 可提交，多一个字节也拒绝", () => {
  const file = { name: "a", data_url: "data:image/png;base64," + "A".repeat(4 * 1024 * 1024) };
  const limit = Array.from({ length: 16 }, () => ({ ...file }));
  expect(imageBatchFits(limit)).toBe(true);
  expect(imageBatchFits([...limit, { name: "b", data_url: "data:image/png;base64,AA==" }])).toBe(false);
});
