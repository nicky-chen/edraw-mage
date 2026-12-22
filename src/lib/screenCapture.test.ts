import { afterEach, describe, expect, it, vi } from "vitest";
import {
  adjustPixels,
  originalTone,
  pickFrame,
  pixelAt,
  region,
  lastCrop,
  type Mark,
} from "./screenCapture";
import colors from "./documentColors.json";

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});
describe("屏幕取帧与临时选区", () => {
  it("取消选择不创建图像", async () => {
    const getDisplayMedia = vi
      .fn()
      .mockRejectedValue(new DOMException("cancel", "NotAllowedError"));
    vi.stubGlobal("navigator", { mediaDevices: { getDisplayMedia } });
    expect(await pickFrame(false)).toBeNull();
    expect(getDisplayMedia).toHaveBeenCalledWith({ video: true, audio: false });
  });
  it("播放失败也立即关闭所有轨道", async () => {
    const stop = vi.fn();
    const getDisplayMedia = async () => ({ getTracks: () => [{ stop }, { stop }] });
    vi.stubGlobal("navigator", { mediaDevices: { getDisplayMedia } });
    vi.spyOn(HTMLMediaElement.prototype, "play").mockRejectedValue(Error("playback"));
    await expect(pickFrame(false)).rejects.toThrow("playback");
    expect(stop).toHaveBeenCalledTimes(2);
  });
  it("预览缩放后按原始像素取点，越界拖动被裁去", () => {
    const canvas = document.createElement("canvas");
    canvas.width = 1200;
    canvas.height = 800;
    vi.spyOn(canvas, "getBoundingClientRect").mockReturnValue(new DOMRect(10, 10, 300, 200));
    expect(pixelAt(canvas, 110, 60)).toEqual({ x: 400, y: 200 });
    expect(pixelAt(canvas, -1, 220)).toEqual({ x: 0, y: 800 });
  });
  it("重复裁剪按最后一次取区，撤销退回上一层", () => {
    const mark: Mark = {
      kind: "crop",
      start: { x: 80, y: 60 },
      end: { x: 5, y: 50 },
      color: colors.palette[1],
      width: 1,
    };
    expect(region(mark)).toEqual({ x: 5, y: 50, w: 75, h: 10 });
    const marks: Mark[] = [mark, { ...mark, kind: "line" }, { ...mark, start: { x: 20, y: 54 } }];
    expect(lastCrop(marks)).toBe(marks[2]);
    expect(lastCrop(marks.slice(0, 2))).toBe(mark);
  });
});

it("图片调整保留透明像素并按预览顺序叠加，默认值不改变原图", () => {
  const values = [0, 100, 200, 140, 255, 255, 255, 0];
  const pixels = new Uint8ClampedArray(values);
  adjustPixels(pixels, originalTone);
  expect(Array.from(pixels)).toEqual(values);
  adjustPixels(pixels, { light: 150, contrast: 50, transparency: 25 });
  expect(Array.from(pixels)).toEqual([64, 139, 191, 105, 191, 191, 191, 0]);
});
