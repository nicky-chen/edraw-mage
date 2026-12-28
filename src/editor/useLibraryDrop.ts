import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  type RefObject,
  useState,
} from "react";
import { structurePreview } from "@/lib/ipc";
import { useEditorActions } from "@/lib/editorActions";
import { splitSymbolId } from "@/lib/symbolNames";
import type { Point } from "@/lib/types/bindings/Point";
import type { StructurePreview } from "@/lib/types/bindings/StructurePreview";
import type { StructureProbe } from "@/lib/types/bindings/StructureProbe";
import { readSymbolDrop, readStructureDrop, type LibraryStructure } from "@/library/symbolDrag";
import { listenLibraryPointer, type LibraryItem } from "@/library/libraryPointer";
import { symbolAtPointer } from "./layout";

type Source = { role: LibraryStructure } | { symbol: string };

/** 落线插入：松开处压在连接线上时把图形接进线里。按住 Alt 或 Shift 松开不接（照常插入）。 */
const splices = (mods: { altKey: boolean; shiftKey: boolean }) => !mods.altKey && !mods.shiftKey;

/** 浏览器只在 dragstart 和 drop 开放拖动内容，途经画布时使用本窗口记录的来源。
 * 预览最多一条请求在途，只跟进最新指针位置。实际放下一律重新读取载荷。
 * `drop` 的第三个参数：这次松开要不要接进压着的连接线。 */
export function useLibraryDrop(
  zoom: number,
  page: string | undefined,
  viewport: RefObject<HTMLElement>,
  point: (x: number, y: number) => Point,
  drop: (item: LibraryItem, at: Point, onto: boolean) => void,
) {
  const { symbols } = useEditorActions();
  const sizes = useMemo(
    () => new Map(symbols.flatMap((g) => g.symbols.map((s) => [s.id, s] as const))),
    [symbols],
  );
  const source = useRef<Source>();
  const sequence = useRef(0);
  /** 上一回预览过的位置与「接不接进线里」：都没变就不再发预览请求。 */
  const last = useRef<Point & { onto?: boolean }>();
  const queued = useRef<StructureProbe>();
  const busy = useRef(false);
  const [ghost, show] = useState<StructurePreview>();
  const clear = useCallback(() => {
    sequence.current++;
    queued.current = undefined;
    last.current = undefined;
    show(undefined);
  }, []);
  useEffect(() => {
    // 只在页面与缩放有效时接收拖动，切页或改变比例时取消旧坐标下的预览。
    if (!page || zoom <= 0) return;
    const end = () => {
      source.current = undefined;
      clear();
    };
    const begin = (e: DragEvent) => {
      end();
      const dataTransfer = e.dataTransfer;
      if (!dataTransfer) return;
      const role = readStructureDrop(dataTransfer);
      const shape = readSymbolDrop({ dataTransfer });
      if (role) source.current = { role };
      else if (shape) source.current = { symbol: shape.symbol };
    };
    document.addEventListener("dragstart", begin);
    window.addEventListener("dragend", end, true);
    window.addEventListener("drop", end, true);
    window.addEventListener("blur", end);
    return () => {
      document.removeEventListener("dragstart", begin);
      window.removeEventListener("dragend", end, true);
      window.removeEventListener("drop", end, true);
      window.removeEventListener("blur", end);
      end();
    };
  }, [clear, page, zoom]);
  const flush = async () => {
    if (busy.current) return;
    busy.current = true;
    try {
      while (queued.current) {
        const token = sequence.current;
        const req = queued.current;
        queued.current = undefined;
        const result = await structurePreview(req).catch(() => null);
        if (token === sequence.current) show(result ?? undefined);
      }
    } finally {
      busy.current = false;
    }
  };
  const over = (at: Point, src = source.current, onto = true) => {
    if (!src || (last.current?.x === at.x && last.current.y === at.y && last.current.onto === onto))
      return;
    last.current = { ...at, onto };
    if ("role" in src) queued.current = { kind: "symbol", role: src.role, at };
    else {
      const size = sizes.get(src.symbol);
      if (!size) return;
      queued.current = {
        kind: "library",
        request: {
          ...splitSymbolId(src.symbol),
          ...symbolAtPointer(at.x, at.y, size),
          zoom,
          within: null,
          ...(onto ? { onto: true } : {}),
        },
      };
    }
    void flush();
  };
  const latest = useRef({ over, drop });
  useLayoutEffect(() => {
    latest.current = { over, drop };
  });
  useLayoutEffect(() => {
    if (!page || zoom <= 0 || !viewport.current) return;
    return listenLibraryPointer({
      hit: (el) => (viewport.current?.contains(el) ? el : null),
      over(item, e) {
        if ("role" in item || "symbol" in item)
          latest.current.over(point(e.clientX, e.clientY), item, splices(e));
      },
      clear,
      drop(item, e) {
        if (!("slot" in item)) latest.current.drop(item, point(e.clientX, e.clientY), splices(e));
      },
    });
  }, [clear, page, point, viewport, zoom]);
  return { ghost, over, clear };
}
