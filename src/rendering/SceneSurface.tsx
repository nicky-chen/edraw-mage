import { useLayoutEffect, useMemo, useRef, useState } from "react";
import type { CanvasRequest } from "@/lib/types/bindings/CanvasRequest";
import type { SceneDto } from "@/lib/types/bindings/SceneDto";
import type { PaintFrame } from "./paintFrame";
import { SvgScene } from "./SvgScene";

export type SurfaceStatus = "svg" | "idle" | "pending" | "gpu" | "fallback";
interface Props {
  frame: PaintFrame;
  docId?: string;
  pageId?: string;
  size: { width: number; height: number };
  origin: { x: number; y: number };
  enabled: boolean;
  interacting: boolean;
  frozen?: boolean;
  gestureToken?: string;
  direct?: false | "metal" | "dcomp";
  grid?: { x: number; y: number };
  overlay?: boolean;
  selection?: SceneDto["selection"];
  marquee?: SceneDto["marquee"];
  paint: (request: CanvasRequest) => Promise<Uint8Array>;
  onStatus?: (status: SurfaceStatus, engineHit: boolean) => void;
}

/** 只在当前视口的完整像素就绪后切换。更新期间保留已呈现的同页帧。 */
export function SceneSurface({
  frame,
  docId,
  pageId,
  size,
  origin,
  enabled,
  interacting,
  frozen,
  gestureToken,
  direct: target = false,
  grid,
  overlay,
  selection,
  marquee,
  paint,
  onStatus,
}: Props) {
  const { visible, editing, zoom } = frame;
  const { width, height } = size;
  const { x, y } = origin;
  const dpr = window.devicePixelRatio || 1;
  const active = enabled;
  // 远程桌面或旧驱动可能拒绝合成交换链。当前画布只试一次，随后继续走离屏 GPU。
  const [compositionFailed, setCompositionFailed] = useState(false);
  const direct = compositionFailed ? false : target;
  const anchor = useRef<SVGGElement>(null);
  const gridX = grid?.x,
    gridY = grid?.y;
  const request = useMemo(() => {
    if (!active || !docId || !pageId || (!visible.length && !marquee) || width <= 0 || height <= 0)
      return null;
    const w = Math.ceil(width * dpr);
    const h = Math.ceil(height * dpr);
    if (w > 4096 || h > 4096 || w * h > 8388608) return "unsupported";
    return {
      doc_id: docId,
      page_id: pageId,
      ids: [],
      indexed: true,
      surface: direct
        ? { x: 0, y: 0, dpr, grid: gridX && gridY ? ([gridX, gridY] as [number, number]) : null }
        : undefined,
      editing: editing ?? undefined,
      overlay: overlay && (selection || marquee) ? dpr : undefined,
      width: w,
      height: h,
      scale: zoom * dpr,
      left: x * dpr,
      top: y * dpr,
    };
  }, [
    active,
    docId,
    pageId,
    visible,
    zoom,
    dpr,
    x,
    y,
    width,
    height,
    editing,
    direct,
    gridX,
    gridY,
    overlay,
    selection,
    marquee,
  ]);
  const canvas = useRef<HTMLCanvasElement>(null);
  const [result, setResult] = useState<{
    request: CanvasRequest;
    selection?: Props["selection"];
    ok: boolean;
    direct?: Props["direct"];
  }>();
  const busy = useRef(false);
  const next = useRef<(() => void) | null>(null);

  // 同一手势中，图元可以比 GPU 读回更新得更快。用视口和手势区分仍可展示的中间帧。
  const stream = useMemo(
    () =>
      gestureToken && active && !direct
        ? { gestureToken, docId, pageId, width, height, dpr, x, y, zoom, editing, overlay }
        : null,
    [gestureToken, active, direct, docId, pageId, width, height, dpr, x, y, zoom, editing, overlay],
  );
  const liveStream = useRef<typeof stream>(null);
  useLayoutEffect(() => {
    if (frozen || !request || request === "unsupported") {
      return;
    }
    liveStream.current = stream;
    let current = true;
    const run = async () => {
      busy.current = true;
      try {
        if (request.surface) {
          const viewport = anchor.current
            ?.closest("[data-canvas-viewport]")
            ?.getBoundingClientRect();
          if (!viewport) throw Error("viewport");
          const result = await paint({
            ...request,
            surface: {
              ...request.surface,
              x: viewport.x,
              y: viewport.y,
            },
          });
          if (result.byteLength) throw Error("surface");
          if (current) setResult({ request, ok: true, direct, selection });
          return;
        }
        const pixels = await paint(request);
        if (!current && (!stream || liveStream.current !== stream)) return;
        const ctx = canvas.current?.getContext("2d");
        if (!ctx || pixels.byteLength !== request.width * request.height * 4) throw Error("RGBA");
        const data = new Uint8ClampedArray(
          pixels.buffer as ArrayBuffer,
          pixels.byteOffset,
          pixels.byteLength,
        );
        ctx.putImageData(new ImageData(data, request.width, request.height), 0, 0);
        setResult({ request, ok: true, selection });
      } catch {
        if (current) {
          if (direct) setCompositionFailed(true);
          setResult({ request, ok: false });
        }
      } finally {
        busy.current = false;
        const queued = next.current;
        next.current = null;
        queued?.();
      }
    };
    // 同一时刻只允许一个绘制任务。
    const timer = window.setTimeout(
      () => {
        if (busy.current) next.current = run;
        else void run();
      },
      interacting || direct ? 0 : 12,
    );
    return () => {
      current = false;
      liveStream.current = null;
      window.clearTimeout(timer);
      next.current = null;
    };
  }, [request, paint, interacting, direct, stream, frozen, selection]);

  // 原件与连线沿用起手时已提交的 GPU 像素。自动平移后退回视口内的起手矢量，
  // 不能再从已移动的引擎场景请求旧位置。
  const retained = frozen && request && request !== "unsupported" && result?.ok &&
    result.request.doc_id === docId && result.request.page_id === pageId &&
    result.request.width === request.width && result.request.height === request.height &&
    result.request.left === request.left && result.request.top === request.top &&
    result.request.scale === request.scale && (result.direct ?? false) === direct &&
    (!result.request.overlay || (selection && result.selection &&
      result.selection.ids.length === selection.ids.length &&
      result.selection.ids.every((id, index) => id === selection.ids[index])));

  function currentStatus(): SurfaceStatus {
    if (!active) return "svg";
    if (request === "unsupported") return "fallback";
    if (!request) return "idle";
    if (frozen) return retained ? "gpu" : "svg";
    if (result?.request === request) return result.ok ? "gpu" : "fallback";
    // 同一页仍有可用帧时沿用它，不在连续更新时反复切换状态。
    if (result?.ok && (result.direct ?? false) === direct &&
        result.request.doc_id === docId && result.request.page_id === pageId &&
        request.width === result.request.width && request.height === result.request.height) {
      return "gpu";
    }
    return "pending";
  }
  const status = currentStatus();
  // 大图首次绘制避免先挂一整套 SVG 再卸载。驱动初始化过慢时先显示矢量内容。
  const waiting = status === "pending" && !result && visible.length > 200;
  const [slow, setSlow] = useState(false);
  useLayoutEffect(() => {
    if (!waiting) {
      setSlow(false);
      return;
    }
    const timer = window.setTimeout(() => setSlow(true), 500);
    return () => window.clearTimeout(timer);
  }, [waiting, docId, pageId]);
  const engineHit = status === "gpu" || (waiting && !slow);
  useLayoutEffect(() => {
    onStatus?.(status, engineHit);
  }, [status, engineHit, onStatus]);
  return (
    <>
      <g
        ref={anchor}
        data-present={status === "gpu" && direct ? direct : undefined}
        data-native-overlay={status === "gpu" && result?.request.overlay ? "active" : undefined}
      />
      {!direct && request && request !== "unsupported" && (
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
            data-current={!!retained || result?.request === request}
            width={request.width}
            height={request.height}
            className="block h-full w-full"
          />
        </foreignObject>
      )}
      <SvgScene frame={frame} metadataOnly={engineHit} />
    </>
  );
}
