import { useId, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { flushSync } from "react-dom";
import type { CanvasRequest } from "@/lib/types/bindings/CanvasRequest";
import type { SceneDto } from "@/lib/types/bindings/SceneDto";
import type { PaintFrame } from "./paintFrame";
import { coveredPixels, exposedStrips, fitsSurface, paddedSurface, putPixels } from "./panSurface";
import { SvgScene } from "./SvgScene";

export type SurfaceStatus = "svg" | "idle" | "pending" | "gpu" | "fallback";
interface Props {
  frame: PaintFrame;
  docId?: string;
  pageId?: string;
  size: { width: number; height: number };
  pageSize?: { width: number; height: number };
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

const pixelRatio = () => window.devicePixelRatio || 1;

// 跨显示器可能只改变像素密度，不触发画布的 ResizeObserver。
// 分辨率查询离开原倍率后必须重新绑定，否则连续切到第三档时不会再收到 change。
function watchPixelRatio(notify: () => void) {
  let ratio = pixelRatio();
  const query = () => window.matchMedia?.(`(resolution: ${ratio}dppx)`);
  let media = query();
  function update() {
    const next = pixelRatio();
    if (next === ratio) return;
    ratio = next;
    media?.removeEventListener("change", update);
    media = query();
    media?.addEventListener("change", update);
    notify();
  }
  media?.addEventListener("change", update);
  window.addEventListener("resize", update);
  return () => {
    media?.removeEventListener("change", update);
    window.removeEventListener("resize", update);
  };
}

/** 只在当前视口的完整像素就绪后切换。同视口更新期间保留已呈现帧。 */
export function SceneSurface({
  frame,
  docId,
  pageId,
  size,
  pageSize,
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
  const dpr = useSyncExternalStore(watchPixelRatio, pixelRatio);
  const active = enabled;
  // 远程桌面或旧驱动可能拒绝合成交换链。当前画布只试一次，随后继续走离屏 GPU。
  const [compositionFailed, setCompositionFailed] = useState(false);
  const direct = compositionFailed ? false : target;
  const anchor = useRef<SVGGElement>(null);
  const gridX = grid?.x,
    gridY = grid?.y;
  // 整页缓冲的坐标系跟纸走。窗口直呈仍按视口画，平移时改用纸面内的透明缓冲。
  const source = frame.source ?? visible;
  // 先取整 CSS 尺寸，防止 foreignObject 将半个 CSS 像素拉伸成一整格。
  const pageW = Math.ceil(Math.ceil((pageSize?.width ?? 0) * zoom) * dpr);
  const pageH = Math.ceil(Math.ceil((pageSize?.height ?? 0) * zoom) * dpr);
  const fullPage = fitsSurface(pageW, pageH);
  const fixed = fullPage && !direct;
  const paintItems = fullPage ? source : visible;
  const paintX = fixed ? 0 : x;
  const paintY = fixed ? 0 : y;
  const request = useMemo(() => {
    if (
      !active ||
      !docId ||
      !pageId ||
      (!paintItems.length && !marquee) ||
      width <= 0 ||
      height <= 0
    )
      return null;
    const w = fixed ? pageW : Math.ceil(width * dpr);
    const h = fixed ? pageH : Math.ceil(height * dpr);
    if (!fitsSurface(w, h)) return "unsupported";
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
      left: Math.round(paintX * dpr),
      top: Math.round(paintY * dpr),
    };
  }, [
    active,
    docId,
    pageId,
    paintItems,
    zoom,
    dpr,
    paintX,
    paintY,
    fixed,
    pageW,
    pageH,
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
  // 直呈共享一块交换链。从 A 移到 B 又回到 A 时，B 可能已覆盖 A，
  // 因此每次视口变化都创建新标识，不能只比较最终坐标。
  const drawable = !!request && request !== "unsupported";
  const viewport = useMemo(
    () => ({
      docId,
      pageId,
      x: paintX,
      y: paintY,
      width,
      height,
      pageW,
      pageH,
      zoom,
      dpr,
      direct,
      drawable,
    }),
    [docId, pageId, paintX, paintY, width, height, pageW, pageH, zoom, dpr, direct, drawable],
  );
  const canvas = useRef<HTMLCanvasElement>(null);
  const clipId = useId();
  // 不能凭页面 id 复用像素。编辑、选区变化、换页或改比例都让平移缓存失效。
  const panKey = useMemo(
    () =>
      drawable && !frozen && !gestureToken && !editing && !marquee
        ? {
            docId,
            pageId,
            source,
            zoom,
            width,
            height,
            pageW,
            pageH,
            dpr,
            selection,
            overlay,
            direct,
          }
        : null,
    [
      drawable,
      frozen,
      gestureToken,
      editing,
      marquee,
      docId,
      pageId,
      source,
      pageW,
      pageH,
      zoom,
      width,
      height,
      dpr,
      selection,
      overlay,
      direct,
    ],
  );
  const raster = useMemo(() => {
    if (!request || request === "unsupported") return null;
    if (!fullPage) return paddedSurface(request, dpr);
    return request.surface
      ? { ...request, surface: undefined, width: pageW, height: pageH, left: 0, top: 0 }
      : request;
  }, [request, dpr, fullPage, pageW, pageH]);
  const [buffer, setBuffer] = useState<{ key: object; raster: CanvasRequest }>();
  const cached = panKey && buffer?.key === panKey ? buffer.raster : null;
  const needsRefresh = !!(
    !fullPage &&
    cached &&
    raster &&
    (Math.abs(cached.left - raster.left) > (raster.width - width * dpr) / 4 ||
      Math.abs(cached.top - raster.top) > (raster.height - height * dpr) / 4)
  );
  const [result, setResult] = useState<{
    request: CanvasRequest;
    selection?: Props["selection"];
    ok: boolean;
    viewport: typeof viewport;
  }>();
  const live = useRef({ panKey, cached, needsRefresh, request, result });
  useLayoutEffect(() => {
    live.current = { panKey, cached, needsRefresh, request, result };
    return () => {
      live.current.panKey = null;
    };
  }, [panKey, cached, needsRefresh, request, result]);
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
  const previousViewport = useRef(viewport);
  const liveStream = useRef<typeof stream>(null);
  useLayoutEffect(() => {
    if (frozen || !raster || !request || request === "unsupported") {
      return;
    }
    liveStream.current = stream;
    let current = true;
    const previous = previousViewport.current;
    const moving =
      previous.x !== viewport.x || previous.y !== viewport.y || previous.zoom !== viewport.zoom;
    previousViewport.current = viewport;
    const run = async (previewOnly: boolean) => {
      busy.current = true;
      try {
        if (request.surface && !previewOnly) {
          const bounds = anchor.current?.closest("[data-canvas-viewport]")?.getBoundingClientRect();
          if (!bounds) throw Error("viewport");
          const result = await paint({
            ...request,
            surface: {
              ...request.surface,
              x: bounds.x,
              y: bounds.y,
            },
          });
          if (result.byteLength) throw Error("surface");
          if (current) setResult({ request, ok: true, viewport, selection });
          return;
        }
        const pixels = await paint(raster);
        const latest = live.current;
        const reusable = panKey && latest.panKey === panKey;
        if (!current && !reusable && (!stream || liveStream.current !== stream)) return;
        if (!current && reusable && latest.cached) {
          const view = latest.request;
          if (
            !view ||
            typeof view === "string" ||
            coveredPixels(view, raster) <= coveredPixels(view, latest.cached)
          )
            return;
        }
        // 已挂载的 canvas 立即显示新像素。同步提交对应偏移，禁止浏览器绘出新图配旧位置。
        flushSync(() => {
          putPixels(canvas.current, pixels, raster);
          setBuffer(reusable ? { key: panKey, raster } : undefined);
          if (!previewOnly) setResult({ request, ok: true, viewport, selection });
        });
      } catch {
        if (current && !previewOnly) {
          if (direct) setCompositionFailed(true);
          setResult({ request, ok: false, viewport });
        }
      } finally {
        busy.current = false;
        const queued = next.current;
        next.current = null;
        queued?.();
      }
    };
    const schedule = (delay: number, previewOnly = false) =>
      window.setTimeout(() => {
        const start = () => {
          if (current) void run(previewOnly);
        };
        if (busy.current) next.current = start;
        else start();
      }, delay);
    const { cached, needsRefresh, result } = live.current;
    let timer: number | undefined;
    let refill: number | undefined;
    if (direct && cached && panKey) {
      // 按住拖动或滚轮连续输入期间只补透明层，避免桌面网格与 WebView 反复交替。
      if (needsRefresh) refill = schedule(0, true);
      if (!interacting && result?.request !== request) timer = schedule(120);
    } else if (result?.request !== request) {
      timer = schedule(moving ? (needsRefresh ? 0 : 48) : interacting || direct ? 0 : 12);
    }
    return () => {
      current = false;
      liveStream.current = null;
      window.clearTimeout(timer);
      window.clearTimeout(refill);
      next.current = null;
    };
  }, [request, raster, panKey, paint, interacting, direct, stream, frozen, selection, viewport]);

  // 原件与连线沿用起手时已提交的 GPU 像素。自动平移后退回视口内的起手矢量，
  // 不能再从已移动的引擎场景请求旧位置。
  const sameViewport = result?.ok && result.viewport === viewport;
  const retained =
    frozen &&
    sameViewport &&
    (!result.request.overlay ||
      (selection &&
        result.selection &&
        result.selection.ids.length === selection.ids.length &&
        result.selection.ids.every((id, index) => id === selection.ids[index])));

  function currentStatus(): SurfaceStatus {
    if (!active) return "svg";
    if (request === "unsupported") return "fallback";
    if (!request) return "idle";
    if (frozen) return retained ? "gpu" : "svg";
    if (result?.viewport === viewport && result.request === request)
      return result.ok ? "gpu" : "fallback";
    // 失败后仍用 SVG 呈现，选中或移动触发的重试不应让状态栏反复跳回加载中。
    if (
      result &&
      !result.ok &&
      result.viewport.docId === docId &&
      result.viewport.pageId === pageId
    )
      return "fallback";
    if (sameViewport) return "gpu";
    return "pending";
  }
  const status = currentStatus();
  // 直呈交换链不能由 WebView 平移。静止后准备一张透明缓冲，不读回每一帧。
  const prepare = !!(direct && panKey && result?.ok && result.request === request && !interacting);
  useLayoutEffect(() => {
    if (!prepare || !raster || !panKey || (cached && !needsRefresh)) return;
    let current = true;
    const timer = window.setTimeout(async () => {
      try {
        const pixels = await paint(raster);
        if (!current) return;
        flushSync(() => {
          putPixels(canvas.current, pixels, raster);
          setBuffer({ key: panKey, raster });
        });
      } catch {
        // 可选缓冲分配失败不影响直呈。
      }
    }, 0);
    return () => {
      current = false;
      window.clearTimeout(timer);
    };
  }, [prepare, raster, panKey, paint, cached, needsRefresh]);
  const preview =
    status === "pending" && cached && request && request !== "unsupported" ? cached : null;
  // 直呈时预览只是隐藏，保留与其像素匹配的原点，下一次起拖不用跳回。
  const displayed = (direct && cached) || preview || raster;
  // 与纸面共用变换链，最终只在设备像素网格上对齐一次。
  const pixelX = displayed ? (Math.round(x * dpr) - displayed.left) / dpr - x : 0;
  const pixelY = displayed ? (Math.round(y * dpr) - displayed.top) / dpr - y : 0;
  const strips =
    !fullPage && preview && request && request !== "unsupported"
      ? exposedStrips(request, preview)
      : [];
  // 大图首次绘制避免先挂一整套 SVG 再卸载。驱动初始化过慢时先显示矢量内容。
  const waiting = status === "pending" && !result && source.length > 200;
  const wait = useMemo(() => (waiting ? { docId, pageId } : null), [waiting, docId, pageId]);
  const [expired, setExpired] = useState<typeof wait>(null);
  useLayoutEffect(() => {
    if (!wait) return;
    const timer = window.setTimeout(() => setExpired(wait), 500);
    return () => window.clearTimeout(timer);
  }, [wait]);
  const engineHit = status === "gpu" || !!preview || (!!wait && expired !== wait);
  useLayoutEffect(() => {
    onStatus?.(preview ? "gpu" : status, engineHit);
  }, [status, engineHit, onStatus, preview]);
  return (
    <>
      <g
        ref={anchor}
        data-present={status === "gpu" && direct ? direct : undefined}
        data-native-overlay={
          preview?.overlay || (status === "gpu" && result?.request.overlay) ? "active" : undefined
        }
      />
      {/* GPU 已按 zoom × DPR 绘制。抵消外层页面缩放，避免浏览器将文字再次重采样。 */}
      {displayed && (!direct || prepare || buffer || preview) && (
        <foreignObject
          transform={`scale(${1 / zoom}) translate(${pixelX} ${pixelY})`}
          x={0}
          y={0}
          width={displayed.width / dpr}
          height={displayed.height / dpr}
          pointerEvents="none"
          aria-hidden
          visibility={(status === "gpu" && !direct) || preview ? "visible" : "hidden"}
          className={frame.dimmed ? "opacity-20" : undefined}
        >
          <canvas
            ref={canvas}
            data-native-canvas={direct ? undefined : status}
            data-pan-preview={preview ? "" : undefined}
            data-current={!!retained || result?.request === request}
            width={displayed.width}
            height={displayed.height}
            className="block h-full w-full"
            style={{ imageRendering: "pixelated" }}
          />
        </foreignObject>
      )}
      {strips.length > 0 && (
        <>
          <defs>
            <clipPath id={clipId}>
              {strips.map((rect, index) => (
                <rect key={index} {...rect} />
              ))}
            </clipPath>
          </defs>
          <g pointerEvents="none" clipPath={`url(#${clipId})`} data-pan-edge="">
            <SvgScene
              frame={{
                ...frame,
                visible: visible.filter(
                  ({ paint_bounds: b }) =>
                    !b ||
                    strips.some(
                      (r) =>
                        b.min_x <= r.x + r.width &&
                        b.max_x >= r.x &&
                        b.min_y <= r.y + r.height &&
                        b.max_y >= r.y,
                    ),
                ),
              }}
              contentOnly
            />
          </g>
        </>
      )}
      <SvgScene frame={frame} metadataOnly={engineHit} />
    </>
  );
}
