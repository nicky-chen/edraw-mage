import { useLayoutEffect, useMemo, useRef, useState } from "react";
import type { CanvasRequest } from "@/lib/types/bindings/CanvasRequest";
import type { PaintFrame } from "./paintFrame";
import { SvgScene } from "./SvgScene";

export type SurfaceStatus = "svg" | "gpu" | "fallback";
interface Props {
  frame: PaintFrame;
  docId?: string;
  pageId?: string;
  size: { width: number; height: number };
  origin: { x: number; y: number };
  enabled: boolean;
  interacting: boolean;
  paint: (request: CanvasRequest) => Promise<Uint8Array>;
  onStatus?: (status: SurfaceStatus) => void;
}

/** 只在当前视口的完整像素就绪后切换。编辑、指针预览和等待期间 SVG 可立即使用。 */
export function SceneSurface({
  frame,
  docId,
  pageId,
  size,
  origin,
  enabled,
  interacting,
  paint,
  onStatus,
}: Props) {
  const { visible, editing, zoom } = frame;
  const { width, height } = size;
  const { x, y } = origin;
  const dpr = window.devicePixelRatio || 1;
  const active = enabled && !interacting && !editing;
  const request = useMemo(() => {
    if (!active || !docId || !pageId || !visible.length || width <= 0 || height <= 0) return null;
    const w = Math.ceil(width * dpr);
    const h = Math.ceil(height * dpr);
    if (
      w > 4096 ||
      h > 4096 ||
      w * h > 8388608 ||
      visible.some((i) => i.kind === "image" || i.shadow || i.pattern)
    )
      return "unsupported";
    return {
      doc_id: docId,
      page_id: pageId,
      ids: visible.map((i) => i.id),
      width: w,
      height: h,
      scale: zoom * dpr,
      left: x * dpr,
      top: y * dpr,
    };
  }, [active, docId, pageId, visible, zoom, dpr, x, y, width, height]);
  const canvas = useRef<HTMLCanvasElement>(null);
  const [result, setResult] = useState<{ request: CanvasRequest; ok: boolean }>();
  const busy = useRef(false);
  const next = useRef<(() => void) | null>(null);

  useLayoutEffect(() => {
    if (!request || request === "unsupported") return;
    let current = true;
    const run = async () => {
      busy.current = true;
      try {
        const pixels = await paint(request);
        if (!current) return;
        const ctx = canvas.current?.getContext("2d");
        if (!ctx || pixels.byteLength !== request.width * request.height * 4) throw Error("RGBA");
        const data = new Uint8ClampedArray(
          pixels.buffer as ArrayBuffer,
          pixels.byteOffset,
          pixels.byteLength,
        );
        ctx.putImageData(new ImageData(data, request.width, request.height), 0, 0);
        setResult({ request, ok: true });
      } catch {
        if (current) setResult({ request, ok: false });
      } finally {
        busy.current = false;
        const queued = next.current;
        next.current = null;
        queued?.();
      }
    };
    // 连续平移 / 缩放只交付停下来的最新视口，一次最多一次读回。
    const timer = window.setTimeout(() => {
      if (busy.current) next.current = run;
      else void run();
    }, 75);
    return () => {
      current = false;
      window.clearTimeout(timer);
      next.current = null;
    };
  }, [request, paint]);

  const status: SurfaceStatus =
    request === "unsupported"
      ? "fallback"
      : result?.request === request
        ? result.ok
          ? "gpu"
          : "fallback"
        : "svg";
  useLayoutEffect(() => {
    onStatus?.(status);
  }, [status, onStatus]);
  return (
    <>
      {request && request !== "unsupported" && (
        <foreignObject
          x={-x / zoom}
          y={-y / zoom}
          width={request.width / request.scale}
          height={request.height / request.scale}
          pointerEvents="none"
          aria-hidden
          visibility={status === "gpu" ? "visible" : "hidden"}
          className={frame.dimmed ? "opacity-20" : undefined}
        >
          <canvas
            ref={canvas}
            data-native-canvas={status}
            width={request.width}
            height={request.height}
            className="block h-full w-full"
          />
        </foreignObject>
      )}
      <SvgScene frame={frame} hitOnly={status === "gpu"} />
    </>
  );
}
