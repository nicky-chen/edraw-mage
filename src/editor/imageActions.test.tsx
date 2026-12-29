import { act, renderHook, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const { uploadMock, isTauriMock, insertMock, pickMock, readMock, replaceMock } = vi.hoisted(() => ({
  uploadMock: vi.fn(),
  isTauriMock: vi.fn(() => false),
  insertMock: vi.fn(),
  pickMock: vi.fn(),
  readMock: vi.fn(),
  replaceMock: vi.fn(),
}));

vi.mock("@tauri-apps/api/core", () => ({ isTauri: isTauriMock }));
vi.mock("@/lib/ipc", () => ({
  assetUpload: uploadMock,
  insertImage: insertMock,
  replaceImage: replaceMock,
  imageReadFile: readMock,
  pickImageFile: pickMock,
}));

import type { Bounds } from "@/lib/types/bindings/Bounds";
import type { ImageContent } from "@/lib/imageAssets";
import { MAX_IMAGE_BYTES } from "@/lib/imageAssets";

import { useImageActions } from "./imageActions";
import type { EditorSession } from "./useEditorSession";

/** 1×1 的 PNG 的头几个字节：这里只验证读取与转交。 */
const PNG_BYTES = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);
const PNG_DATA_URL = "data:image/png;base64,iVBORw0KGgo=";
/** 页面 ∩ 可视区（A4 横向的页面里的一块）。 */
const WITHIN: Bounds = { min_x: 0, min_y: 0, max_x: 842, max_y: 595 };
const TOO_LARGE = "图片太大了：最大 20 MB";

/** 把钩子跑起来：`within` 给 null 表示画布还没量出尺寸。 */
function setup(options: { within?: Bounds | null } = {}) {
  const session = {
    page: vi.fn(),
    loadScene: vi.fn(() => Promise.resolve(null)),
  } as unknown as EditorSession;
  const spot: { within: Bounds | null; x: number; y: number } = {
    within: options.within === undefined ? WITHIN : options.within,
    x: 421,
    y: 298,
  };
  const placeAtVisibleCenter = vi.fn(() => spot);
  const onError = vi.fn();
  const view = renderHook(() =>
    useImageActions({ session, zoom: 1, placeAtVisibleCenter, onError, tooLargeMessage: TOO_LARGE }),
  );
  return { ...view.result.current, session, placeAtVisibleCenter, onError, view };
}

const picture = (name: string, type = "image/png") => new File([PNG_BYTES], name, { type });

/** 浏览器的文件选择框弹出后替用户选一个文件。 */
async function chooseInDialog(file: File) {
  const input = await waitFor(() => {
    const found = document.querySelector<HTMLInputElement>("input[type='file']");
    expect(found).not.toBeNull();
    return found as HTMLInputElement;
  });
  Object.defineProperty(input, "files", { value: [file], configurable: true });
  input.dispatchEvent(new Event("change"));
}

beforeEach(() => {
  document.body.innerHTML = "";
  isTauriMock.mockReset();
  isTauriMock.mockReturnValue(false);
  for (const mock of [uploadMock, insertMock, pickMock, readMock, replaceMock]) mock.mockReset();
  insertMock.mockResolvedValue(null);
  replaceMock.mockResolvedValue(null);
  readMock.mockResolvedValue({ name: "c.png", mime: "image/png", width: 1, height: 1, data_url: PNG_DATA_URL });
});

describe("插入图片", () => {
  it("「图片」按钮（没给现成的图片）：浏览器里弹文件选择框，选完读成 data URL 插到可视区正中，带上可视区", async () => {
    const flow = setup();
    act(() => { flow.insertImage(); });
    await chooseInDialog(picture("dot.png"));
    await waitFor(() => expect(flow.session.loadScene).toHaveBeenCalledTimes(1));
    expect(insertMock).toHaveBeenCalledTimes(1);
    expect(insertMock).toHaveBeenCalledWith({
      data_url: PNG_DATA_URL,
      x: 421,
      y: 298,
      zoom: 1,
      name: "dot.png",
      within: WITHIN,
    });
    expect(flow.session.loadScene).toHaveBeenCalledWith(1);
    expect(flow.onError).not.toHaveBeenCalled();
  });

  it("拖进画布的文件：中心落在松开处，不弹文件选择框", async () => {
    const flow = setup();
    const file = picture("dropped.jpg", "image/jpeg");
    act(() => { flow.insertImage({ kind: "file", file }, { x: 100.5, y: 200 }); });
    await waitFor(() => expect(insertMock).toHaveBeenCalledTimes(1));
    expect(insertMock).toHaveBeenCalledWith({
      data_url: "data:image/jpeg;base64,iVBORw0KGgo=",
      x: 100.5,
      y: 200,
      zoom: 1,
      name: "dropped.jpg",
      within: WITHIN,
    });
    expect(document.querySelector("input[type='file']")).toBeNull();
  });

  it("一次拖进好几张：按顺序一张插完再插下一张（引擎找空位才错得开），最后只重取一次场景", async () => {
    const flow = setup();
    // 第二张晚一点才插进去：第一张必须已经在它前面
    insertMock.mockImplementationOnce(() => new Promise((done) => setTimeout(done, 20)));
    // `insertImage` 现在返回 Promise：不把它交给 `act`（同步 act 收到 thenable 会变成没 await 的异步 act）
    act(() => {
      flow.insertImage(
        [
          { kind: "file", file: picture("a.png") },
          { kind: "file", file: picture("b.png") },
          { kind: "path", path: "/tmp/c.png" },
        ],
        { x: 50, y: 60 },
      );
    });
    await waitFor(() => expect(flow.session.loadScene).toHaveBeenCalledTimes(1));
    expect(insertMock.mock.calls.map(([request]) => request.name)).toEqual(["a.png", "b.png", "c.png"]);
    // 本地路径由引擎按路径读
    expect(readMock).toHaveBeenCalledWith({ path: "/tmp/c.png" });
  });

  it("中途有一张失败：报出原因，前面已经插进去的也要显示出来", async () => {
    const flow = setup();
    insertMock
      .mockResolvedValueOnce(null)
      .mockRejectedValueOnce(new Error("认不出这个图片：请选择 PNG、JPG、GIF、WebP 或 SVG"));
    act(() => {
      flow.insertImage(
        [{ kind: "file", file: picture("a.png") }, { kind: "file", file: picture("b.png") }],
        { x: 50, y: 60 },
      );
    });
    await waitFor(() => expect(flow.onError).toHaveBeenCalledTimes(1));
    expect(flow.onError).toHaveBeenCalledWith("认不出这个图片：请选择 PNG、JPG、GIF、WebP 或 SVG");
    expect(insertMock).toHaveBeenCalledTimes(2);
    expect(flow.session.loadScene).toHaveBeenCalledTimes(1);
  });

  it("用户取消选文件：什么都不发，也不重取场景", async () => {
    const flow = setup();
    act(() => { flow.insertImage(); });
    const input = await waitFor(() => {
      const found = document.querySelector<HTMLInputElement>("input[type='file']");
      expect(found).not.toBeNull();
      return found as HTMLInputElement;
    });
    input.dispatchEvent(new Event("cancel"));
    await act(async () => undefined);
    expect(insertMock).not.toHaveBeenCalled();
    expect(flow.session.loadScene).not.toHaveBeenCalled();
    // 这次流程已经结束：再点一次照常弹
    act(() => { flow.insertImage(); });
    await waitFor(() => expect(document.querySelector("input[type='file']")).not.toBeNull());
  });

  it("文件对话框开着的时候再点「图片」：不重复弹", async () => {
    isTauriMock.mockReturnValue(true);
    pickMock.mockReturnValue(new Promise(() => undefined));
    const flow = setup();
    act(() => { flow.insertImage(); });
    act(() => { flow.insertImage(); });
    act(() => flow.replaceImage("img1"));
    expect(pickMock).toHaveBeenCalledTimes(1);
  });

  it("超过大小上限的文件：不读就提示，请求不发", async () => {
    const huge = { name: "huge.png", size: MAX_IMAGE_BYTES + 1, type: "image/png" } as File;
    const flow = setup();
    act(() => { flow.insertImage({ kind: "file", file: huge }, { x: 50, y: 60 }); });
    await waitFor(() => expect(flow.onError).toHaveBeenCalledWith(TOO_LARGE));
    expect(insertMock).not.toHaveBeenCalled();
  });

  it("画布还没量出尺寸：请求里不带可视区（引擎只按上限缩，页面按需长大），落点是页面中心", async () => {
    const flow = setup({ within: null });
    act(() => { flow.insertImage({ kind: "file", file: picture("dot.png") }); });
    await waitFor(() => expect(insertMock).toHaveBeenCalledTimes(1));
    expect(insertMock).toHaveBeenCalledWith({
      data_url: PNG_DATA_URL,
      x: 421,
      y: 298,
      zoom: 1,
      name: "dot.png",
    });
  });

  it("桌面端：走系统的文件对话框（引擎已经读好），页面里不弹文件选择框", async () => {
    isTauriMock.mockReturnValue(true);
    const picked: ImageContent = { name: "dot.png", data_url: "data:image/png;base64,AAAA" };
    pickMock.mockResolvedValue({ ...picked, mime: "image/png", width: 1, height: 1 });
    const flow = setup();
    act(() => { flow.insertImage(); });
    await waitFor(() => expect(insertMock).toHaveBeenCalledTimes(1));
    expect(pickMock).toHaveBeenCalledTimes(1);
    expect(insertMock).toHaveBeenCalledWith({
      data_url: picked.data_url,
      x: 421,
      y: 298,
      zoom: 1,
      name: "dot.png",
      within: WITHIN,
    });
    expect(document.querySelector("input[type='file']")).toBeNull();
  });

  it("返回的 Promise 在场景重取完才落定（混合拖放靠它把图片排在工程文件前面）；出错与被忽略时也落定", async () => {
    const flow = setup();
    // 场景重取一直挂着，直到用例自己放它回来
    let finishLoad!: () => void;
    vi.mocked(flow.session.loadScene).mockImplementationOnce(
      () => new Promise<null>((resolve) => (finishLoad = () => resolve(null))),
    );
    let settled = false;
    let pending!: Promise<void>;
    act(() => {
      pending = flow.insertImage({ kind: "file", file: picture("a.png") }, { x: 50, y: 60 });
    });
    pending.then(() => {
      settled = true;
    });
    await waitFor(() => expect(flow.session.loadScene).toHaveBeenCalledTimes(1));
    expect(insertMock).toHaveBeenCalledTimes(1);
    // 图片已经插进去、场景还没重取回来：Promise 还没落定（这时去开工程文件就会把落点弄过期）
    await act(async () => undefined);
    expect(settled).toBe(false);
    await act(async () => {
      finishLoad();
    });
    await pending;
    expect(settled).toBe(true);

    // 出错：报出原因后照样落定，不挂死
    insertMock.mockRejectedValueOnce(new Error("认不出这个图片"));
    await act(async () => {
      await flow.insertImage({ kind: "file", file: picture("bad.png") }, { x: 50, y: 60 });
    });
    expect(flow.onError).toHaveBeenCalledWith("认不出这个图片");
    const calls = insertMock.mock.calls.length;
    expect(calls).toBe(2);

    // 另一个流程正跑着（文件对话框开着、永远不返回）：第二次调用被忽略，Promise 立即落定、不再弹
    isTauriMock.mockReturnValue(true);
    pickMock.mockReturnValue(new Promise(() => undefined));
    act(() => { flow.insertImage(); });
    let ignored: Promise<void> | null = null;
    act(() => {
      ignored = flow.insertImage();
    });
    await act(async () => {
      await ignored;
    });
    expect(pickMock).toHaveBeenCalledTimes(1);
    expect(insertMock).toHaveBeenCalledTimes(calls);
  });
});

describe("替换图片", () => {
  it("选完文件走 image_replace：只换内容，请求里只有 id、内容、缩放与文件名", async () => {
    const flow = setup();
    act(() => flow.replaceImage("img1"));
    await chooseInDialog(picture("new.png"));
    await waitFor(() => expect(flow.session.loadScene).toHaveBeenCalledTimes(1));
    expect(replaceMock).toHaveBeenCalledWith({
      id: "img1",
      data_url: PNG_DATA_URL,
      zoom: 1,
      name: "new.png",
    });
    expect(insertMock).not.toHaveBeenCalled();
  });

  it("取消就不换；引擎拒收时报出原因", async () => {
    const flow = setup();
    act(() => flow.replaceImage("img1"));
    const input = await waitFor(() => {
      const found = document.querySelector<HTMLInputElement>("input[type='file']");
      expect(found).not.toBeNull();
      return found as HTMLInputElement;
    });
    input.dispatchEvent(new Event("cancel"));
    await act(async () => undefined);
    expect(replaceMock).not.toHaveBeenCalled();

    replaceMock.mockRejectedValue(new Error("读取图片 new.png 失败"));
    act(() => flow.replaceImage("img1"));
    await chooseInDialog(picture("new.png"));
    await waitFor(() => expect(flow.onError).toHaveBeenCalledWith("读取图片 new.png 失败"));
    expect(flow.session.loadScene).not.toHaveBeenCalled();
  });

  it("桌面端：系统对话框里取消就不换", async () => {
    isTauriMock.mockReturnValue(true);
    pickMock.mockResolvedValue(null);
    const flow = setup();
    act(() => flow.replaceImage("img1"));
    await act(async () => undefined);
    expect(replaceMock).not.toHaveBeenCalled();
    expect(flow.onError).not.toHaveBeenCalled();
  });
});

describe("背景图片", () => {
  it("上传完成时页面已关闭，不把图片写到新页面", async () => {
    let finish!: (value: { id: string }) => void;
    uploadMock.mockReturnValue(new Promise((resolve) => { finish = resolve; }));
    const { chooseBackgroundImage, session, view } = setup();
    chooseBackgroundImage();
    await chooseInDialog(picture("background.png"));
    await waitFor(() => expect(uploadMock).toHaveBeenCalledTimes(1));
    view.unmount();
    await act(async () => finish({ id: "old" }));
    expect(session.page).not.toHaveBeenCalled();
  });

  it("上传失败给出提示，能重新选择并应用", async () => {
    uploadMock.mockRejectedValueOnce(new Error("读取失败"))
      .mockResolvedValueOnce({ id: "new", width_pt: 30, height_pt: 40 });
    const { chooseBackgroundImage, session, onError } = setup();
    chooseBackgroundImage();
    await chooseInDialog(picture("bad.png"));
    await waitFor(() => expect(onError).toHaveBeenCalledWith("读取失败"));
    expect(session.page).not.toHaveBeenCalled();
    chooseBackgroundImage();
    await chooseInDialog(picture("good.png"));
    await waitFor(() => expect(session.page).toHaveBeenCalledWith({
      kind: "set_background_image",
      image: { asset_id: "new", fit: "stretch", width: 30, height: 40 },
    }, 1));
  });
});
