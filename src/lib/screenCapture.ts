import { preferences } from "@/preferences";
import { isTauri } from "@tauri-apps/api/core";
import { captureScreen } from "./ipc";
import { chooseImage, readImagePick } from "./imageAssets";
import { isMacPlatform } from "./shortcuts";

export const nativeCapture = () => isTauri() && isMacPlatform();
export const hideCaptureKey = "editor.hideWhileCapturing";

// 屏幕只取一帧，无论播放、解码或绘制是否成功都立即关闭共享。
async function displayFrame(): Promise<HTMLCanvasElement | null> {
  let stream: MediaStream;
  try {
    stream = await navigator.mediaDevices.getDisplayMedia({ video: true, audio: false });
  } catch (error) {
    if (error instanceof DOMException && ["NotAllowedError", "AbortError"].includes(error.name))
      return null;
    throw error;
  }
  const video = document.createElement("video");
  let timeout: number | undefined;
  try {
    video.muted = true;
    video.playsInline = true;
    video.srcObject = stream;
    await Promise.race([
      video.play(),
      new Promise<never>((_, reject) => {
        timeout = window.setTimeout(() => reject(Error("frame")), 8000);
      }),
    ]);
    const frame = document.createElement("canvas");
    frame.width = video.videoWidth;
    frame.height = video.videoHeight;
    const ctx = frame.getContext("2d");
    if (!ctx || !frame.width || !frame.height) throw Error("frame");
    ctx.drawImage(video, 0, 0);
    return frame;
  } finally {
    window.clearTimeout(timeout);
    for (const track of stream.getTracks()) track.stop();
    video.srcObject = null;
  }
}

export async function pickFrame(fromFile: boolean) {
  if (!fromFile && !nativeCapture()) return displayFrame();
  const pick = fromFile ? await chooseImage() : null;
  const source = fromFile
    ? pick && (await readImagePick(pick))
    : await captureScreen(preferences.getItem(hideCaptureKey) === "true");
  if (!source) return null;
  return imageFrame(source.data_url);
}

export async function imageFrame(dataUrl: string) {
  const img = new Image();
  img.src = dataUrl;
  await img.decode();
  const frame = document.createElement("canvas");
  frame.width = img.naturalWidth;
  frame.height = img.naturalHeight;
  const ctx = frame.getContext("2d");
  if (!ctx || !frame.width || !frame.height) throw Error("frame");
  ctx.drawImage(img, 0, 0);
  return frame;
}

// 仅在临时位图的原始像素空间上画标记，不产生文档图元。
interface Pixel {
  x: number;
  y: number;
}
export interface Mark {
  kind: "crop" | "rect" | "ellipse" | "arrow" | "line" | "text";
  start: Pixel;
  end: Pixel;
  color: string;
  width: number;
  text?: string;
}

export function pixelAt(canvas: HTMLCanvasElement, clientX: number, clientY: number): Pixel {
  const bounds = canvas.getBoundingClientRect();
  const scale = (value: number, size: number, length: number) =>
    Math.max(0, Math.min(length, Math.round((value * length) / size)));
  return {
    x: scale(clientX - bounds.left, bounds.width, canvas.width),
    y: scale(clientY - bounds.top, bounds.height, canvas.height),
  };
}
export function region({ start, end }: Mark) {
  return {
    x: Math.min(start.x, end.x),
    y: Math.min(start.y, end.y),
    w: Math.abs(start.x - end.x),
    h: Math.abs(start.y - end.y),
  };
}
export function lastCrop(marks: Mark[]) {
  for (let i = marks.length - 1; i >= 0; i--) if (marks[i].kind === "crop") return marks[i];
}
export function renderFrame(
  target: HTMLCanvasElement,
  source: HTMLCanvasElement,
  marks: Mark[],
  preview?: Mark,
) {
  const crop = lastCrop(marks);
  const area = crop ? region(crop) : { x: 0, y: 0, w: source.width, h: source.height };
  if (target.width !== area.w) target.width = area.w;
  if (target.height !== area.h) target.height = area.h;
  const ctx = target.getContext("2d");
  if (!ctx) throw Error("canvas");
  ctx.clearRect(0, 0, target.width, target.height);
  ctx.save();
  ctx.translate(-area.x, -area.y);
  ctx.drawImage(source, 0, 0);
  for (const mark of preview ? [...marks, preview] : marks) {
    const { kind, start, end, width, color } = mark;
    const { x, y, w, h } = region(mark);
    ctx.strokeStyle = ctx.fillStyle = color;
    ctx.lineWidth = width;
    ctx.lineCap = ctx.lineJoin = "round";
    ctx.beginPath();
    switch (kind) {
      case "crop":
        if (mark === preview) {
          ctx.save();
          ctx.globalAlpha = 0.45;
          ctx.fillStyle = "black";
          ctx.rect(area.x, area.y, area.w, area.h);
          ctx.rect(x, y, w, h);
          ctx.fill("evenodd");
          ctx.restore();
          ctx.strokeRect(x, y, w, h);
        }
        break;
      case "rect":
        ctx.strokeRect(x, y, w, h);
        break;
      case "ellipse":
        ctx.ellipse(x + w / 2, y + h / 2, w / 2, h / 2, 0, 0, 2 * Math.PI);
        ctx.stroke();
        break;
      case "text":
        ctx.font = 14 + width * 3 + "px sans-serif";
        ctx.textBaseline = "top";
        ctx.fillText(mark.text ?? "", start.x, start.y);
        break;
      case "arrow":
      case "line": {
        ctx.moveTo(start.x, start.y);
        ctx.lineTo(end.x, end.y);
        if (kind === "arrow") {
          const angle = Math.atan2(end.y - start.y, end.x - start.x);
          const len = Math.min(8 + width * 3, Math.hypot(end.x - start.x, end.y - start.y) * 0.6);
          for (const a of [angle - 0.5, angle + 0.5]) {
            ctx.moveTo(end.x, end.y);
            ctx.lineTo(end.x - len * Math.cos(a), end.y - len * Math.sin(a));
          }
        }
        ctx.stroke();
      }
    }
  }
  ctx.restore();
}
export function framePng(canvas: HTMLCanvasElement) {
  return new Promise<Blob>((resolve, reject) =>
    canvas.toBlob((blob) => (blob ? resolve(blob) : reject(Error("png"))), "image/png"),
  );
}

export const originalTone = { light: 100, contrast: 100, transparency: 0 };
export type ImageTone = typeof originalTone;

// 与预览的 CSS brightness → contrast → opacity 顺序一致，兼容没有 Canvas filter 的 WebView。
export function adjustPixels(pixels: Uint8ClampedArray, tone: ImageTone) {
  const gain = tone.light / 100;
  const slope = tone.contrast / 100;
  const alpha = 1 - tone.transparency / 100;
  for (let i = 0; i < pixels.length; i += 4) {
    for (let c = i; c < i + 3; c++)
      pixels[c] = (Math.min(255, pixels[c] * gain) - 127.5) * slope + 127.5;
    pixels[i + 3] *= alpha;
  }
}

export function adjustedFrame(frame: HTMLCanvasElement, tone: ImageTone) {
  if (tone.light === 100 && tone.contrast === 100 && tone.transparency === 0) return frame;
  const result = document.createElement("canvas");
  result.width = frame.width;
  result.height = frame.height;
  const ctx = result.getContext("2d");
  const data = frame.getContext("2d")?.getImageData(0, 0, frame.width, frame.height);
  if (!ctx || !data) throw Error("canvas");
  adjustPixels(data.data, tone);
  ctx.putImageData(data, 0, 0);
  return result;
}
