import { useCallback, useEffect, useRef, useState, type PointerEvent } from "react";
import { useTranslation } from "react-i18next";
import { pathEdit } from "@/lib/ipc";
import type { Tool } from "@/lib/editorActions";
import type { PathOp } from "@/lib/types/bindings/PathOp";
import type { PathNode } from "@/lib/types/bindings/PathNode";
import type { Point } from "@/lib/types/bindings/Point";
import type { PathPreview } from "@/lib/types/bindings/PathPreview";
import type { HandlePart } from "@/lib/types/bindings/HandlePart";
import type { RenderItem } from "@/lib/types/bindings/RenderItem";

type PathMode = "penTool" | "moveAnchor" | "addAnchor" | "deleteAnchor" | "convertAnchor";
export function isPathTool(tool: Tool): tool is PathMode {
  return ["penTool", "moveAnchor", "addAnchor", "deleteAnchor", "convertAnchor"].includes(tool);
}

type Props = {
  tool: PathMode;
  zoom: number;
  pageId: string;
  target?: RenderItem;
  toDoc: (e: { clientX: number; clientY: number }) => Point;
  onCommit: () => Promise<unknown>;
  panning: boolean;
};
type Drag =
  | { id: number; op: "pen"; node: PathNode }
  | { id: number; op: "move"; index: number; part: HandlePart; origin: Point };
const draw = (nodes: PathNode[], closed = false): PathOp => ({ kind: "draw", nodes, closed });

/** 草稿只保存手势采样，线段、曲柄和轮廓均来自引擎。按工具、页面、编辑目标重挂。 */
export function PathTool({ tool, zoom, pageId, target, toDoc, onCommit, panning }: Props) {
  const { t } = useTranslation();
  const pen = tool === "penTool";
  const id = pen ? null : (target?.id ?? null);
  const [view, setView] = useState<PathPreview | null>(null);
  const [failed, setFailed] = useState(false);
  const draft = useRef<PathNode[]>([]);
  const drag = useRef<Drag | null>(null);
  const generation = useRef({ ticket: 0 });
  const saving = useRef(false);
  const pending = useRef<PathOp | null>(null);
  const frame = useRef(0);
  const discardFrame = useCallback(() => {
    cancelAnimationFrame(frame.current);
    frame.current = 0;
    pending.current = null;
  }, []);
  async function send(op: PathOp, commit = false) {
    if (saving.current) return;
    discardFrame();
    const ticket = ++generation.current.ticket;
    saving.current = commit;
    try {
      const next = await pathEdit({ page_id: pageId, id, op, commit });
      if (ticket !== generation.current.ticket) return;
      setFailed(false);
      if (commit && pen) {
        draft.current = [];
        setView(null);
      } else {
        // 悬停点只延长预览线，不显示为已落下的锚点。
        if (pen && !drag.current && next.nodes.length > draft.current.length) next.nodes.pop();
        setView(next);
      }
      if (commit) await onCommit();
    } catch {
      if (ticket === generation.current.ticket) setFailed(true);
    } finally {
      if (commit) saving.current = false;
    }
  }
  function schedule(op: PathOp) {
    pending.current = op;
    if (!frame.current)
      frame.current = requestAnimationFrame(() => {
        if (pending.current) void send(pending.current);
      });
  }
  useEffect(() => {
    const counter = generation.current;
    const ticket = ++counter.ticket;
    if (target && id) {
      void pathEdit({ page_id: pageId, id, op: { kind: "inspect" }, commit: false }).then(
        next => {
          if (ticket !== counter.ticket) return;
          setView(next);
          setFailed(false);
        },
        () => {
          if (ticket !== counter.ticket) return;
          setView(null);
          setFailed(true);
        },
      );
    }
    return () => {
      counter.ticket++;
      discardFrame();
    };
  }, [target, id, pageId, discardFrame]);
  function finish(closed = false) {
    if (draft.current.length >= (closed ? 3 : 2)) void send(draw(draft.current, closed), true);
  }
  useEffect(() => {
    function key(e: KeyboardEvent) {
      if (
        e.defaultPrevented ||
        e.isComposing ||
        (e.target instanceof Element &&
          e.target.closest(
            "input,textarea,select,[contenteditable=true],[role=dialog],[role=menu]",
          ))
      )
        return;
      if (e.key === "Escape") return;
      if (!pen || !draft.current.length || saving.current) return;
      if (e.key === "Enter") finish();
      else if (
        e.key === "Backspace" ||
        e.key === "Delete" ||
        ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "z")
      ) {
        drag.current = null;
        draft.current.pop();
        void send(draw(draft.current));
      } else return;
      e.preventDefault();
      e.stopImmediatePropagation();
    }
    window.addEventListener("keydown", key, true);
    return () => window.removeEventListener("keydown", key, true);
  });
  type Mouse = PointerEvent<SVGGElement>;
  function press(e: Mouse) {
    if (e.button !== 0 || panning) return;
    e.stopPropagation();
    e.preventDefault();
    if (saving.current || drag.current) return;
    // 阻止默认按下也会阻止焦点离开功能区，导致首次 Esc 被工具按钮截走。
    e.currentTarget.closest<HTMLElement>("[data-canvas-viewport]")?.focus({ preventScroll: true });
    const el = e.target as Element;
    const point = toDoc(e);
    const index = Number(el.getAttribute("data-index") ?? -1);
    const part = (el.getAttribute("data-part") ?? "anchor") as HandlePart;
    if (pen) {
      if (index === 0 && draft.current.length >= 3) {
        finish(true);
        return;
      }
      drag.current = { id: e.pointerId, op: "pen", node: { point } };
      void send(draw([...draft.current, { point }]));
    } else if (tool === "addAnchor") {
      if (index < 0) void send({ kind: "add", point }, true);
      return;
    } else if (index < 0) return;
    else if (tool === "moveAnchor")
      drag.current = { id: e.pointerId, op: "move", index, part, origin: point };
    else {
      void send({ kind: tool === "deleteAnchor" ? "remove" : "convert", index }, true);
      return;
    }
    e.currentTarget.setPointerCapture(e.pointerId);
  }
  function motion(e: Mouse, up = false) {
    const d = drag.current;
    if (!d && pen && !up && !panning && draft.current.length && !saving.current) {
      const closing =
        (e.target as Element).getAttribute("data-index") === "0" && draft.current.length >= 3;
      schedule(closing ? draw(draft.current, true) : draw([...draft.current, { point: toDoc(e) }]));
      return;
    }
    if (!d || d.id !== e.pointerId) return;
    e.stopPropagation();
    const point = toDoc(e);
    if (up) drag.current = null;
    if (d.op === "pen") {
      if (!up) d.node.outgoing = point;
      if (up) {
        if (d.node.outgoing) d.node.outgoing = point;
        draft.current.push(d.node);
        void send(draw(draft.current));
      } else schedule(draw([...draft.current, d.node]));
    } else {
      const op: PathOp = { kind: "move", index: d.index, part: d.part, point, origin: d.origin };
      if (up) void send(op, true);
      else schedule(op);
    }
  }
  function cancel() {
    if (!drag.current) return;
    drag.current = null;
    void send(pen ? draw(draft.current) : { kind: "inspect" });
  }
  const r = 4 / zoom;
  const hint = failed
    ? t(id ? "pathTool.unsupported" : "pathTool.failed")
    : pen
      ? t("pathTool.pen")
      : !id
        ? t("pathTool.select")
        : "";
  return (
    <g
      data-path-tool={tool}
      className="stroke-primary"
      strokeWidth={1.25 / zoom}
      onPointerDown={press}
      onPointerMove={(e) => motion(e)}
      onPointerUp={(e) => motion(e, true)}
      onPointerLeave={() => {
        if (pen && !drag.current && draft.current.length) void send(draw(draft.current));
      }}
      onPointerCancel={cancel}
      onLostPointerCapture={cancel}
      onDoubleClick={(e) => {
        e.stopPropagation();
        if (pen && !saving.current && draft.current.length >= 3) {
          draft.current.pop();
          finish();
        }
      }}
    >
      {pen && <rect width="100%" height="100%" fill="transparent" stroke="none" />}
      {view?.path && <path d={view.path} data-path-preview="" fill="none" pointerEvents="none" />}
      {tool === "addAnchor" && view?.path && (
        <path
          d={view.path}
          fill="none"
          stroke="transparent"
          strokeWidth={12 / zoom}
          pointerEvents="stroke"
          data-add-point=""
        />
      )}
      {view?.nodes.map((node, index) => (
        <g key={index}>
          {(pen || tool === "moveAnchor") &&
            (["incoming", "outgoing"] as const).map((part) => {
              const p = node[part];
              if (!p) return null;
              return (
                <g key={part}>
                  <line
                    x1={node.point.x}
                    y1={node.point.y}
                    x2={p.x}
                    y2={p.y}
                    pointerEvents="none"
                  />
                  <circle
                    data-index={index}
                    data-part={part}
                    cx={p.x}
                    cy={p.y}
                    r={r}
                    className="fill-primary cursor-move"
                    pointerEvents={pen ? "none" : "all"}
                  />
                </g>
              );
            })}
          <rect
            data-index={index}
            data-part="anchor"
            x={node.point.x - r}
            y={node.point.y - r}
            width={2 * r}
            height={2 * r}
            pointerEvents={pen && index !== 0 ? "none" : "all"}
            className={
              tool === "moveAnchor"
                ? "fill-background cursor-move"
                : "fill-background cursor-crosshair"
            }
          />
        </g>
      ))}
      {hint && (
        <foreignObject x="0" y="88%" width="100%" height="12%" pointerEvents="none" stroke="none">
          <div className="flex justify-center">
            <span className="rounded-md bg-background px-3 py-1 text-xs text-muted-foreground shadow">
              {hint}
            </span>
          </div>
        </foreignObject>
      )}
    </g>
  );
}
