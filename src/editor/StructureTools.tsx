import {
  createContext,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
  type PointerEvent,
} from "react";
import { useTranslation } from "react-i18next";
import { Play, GitFork, Plus, Move, Radius, GripVertical } from "lucide-react";
import { isFlowLine } from "@/lib/styleOptions";
import { structurePreview } from "@/lib/ipc";
import { useEditorActions } from "@/lib/editorActions";
import type { Bounds } from "@/lib/types/bindings/Bounds";
import type { Point } from "@/lib/types/bindings/Point";
import type { SceneDto } from "@/lib/types/bindings/SceneDto";
import type { StructureAction } from "@/lib/types/bindings/StructureAction";
import type { StructureInfo } from "@/lib/types/bindings/StructureInfo";
import { itemTransform } from "@/rendering/SvgScene";
import type { StructureProbe } from "@/lib/types/bindings/StructureProbe";
import type { StructurePreview } from "@/lib/types/bindings/StructurePreview";
import type { RenderItem } from "@/lib/types/bindings/RenderItem";
import { RelatedPaths } from "./SelectionFeedback";

type Follow = { ids: string[]; pathKey?: string; nonce?: number };
type State = {
  follow?: Follow;
  trace: (next?: Follow) => void;
  ghost?: StructurePreview | null;
  requested?: StructureProbe;
  preview: (action?: StructureProbe) => void;
  run: (action: StructureAction) => void;
};
const Context = createContext<State>({ trace: () => {}, preview: () => {}, run: () => {} });
export function StructureProvider({
  children,
  scene,
}: {
  children: ReactNode;
  scene?: SceneDto | null;
}) {
  const { arrange, view } = useEditorActions();
  const id = scene?.selection?.ids.join(",");
  // 预排随渲染项失效，追踪只在换页、换选区或切换播放模式时结束。
  const traceScope = useMemo(
    () => ({ id, page: scene?.page.id, animate: view.animateFlow, highlight: view.highlightFlow }),
    [id, scene?.page.id, view.animateFlow, view.highlightFlow],
  );
  const scope = useMemo(() => ({ traceScope, items: scene?.items }), [traceScope, scene?.items]);
  const requests = useRef({ epoch: 0, frame: 0 });
  const [selection, setFollow] = useState<{ scope: typeof traceScope; value: Follow }>();
  const [pending, set] = useState<{
    scope: typeof scope;
    action: StructureProbe;
    value: StructurePreview | null;
  }>();
  const follow = selection?.scope === traceScope ? selection.value : undefined;
  const ghost = pending?.scope === scope ? pending.value : undefined;
  const trace = (next?: Follow) =>
    setFollow((prev) =>
      next ? { scope: traceScope, value: { ...next, nonce: (prev?.value.nonce ?? 0) + 1 } } : undefined,
    );
  const preview = (action?: StructureProbe) => {
    const ticket = ++requests.current.epoch;
    cancelAnimationFrame(requests.current.frame);
    if (!action) {
      set(undefined);
      return;
    }
    requests.current.frame = requestAnimationFrame(() => {
      void structurePreview(action)
        .then((value) => {
          if (ticket === requests.current.epoch) set({ scope, action, value });
        })
        .catch(() => {
          if (ticket === requests.current.epoch) set({ scope, action, value: null });
        });
    });
  };
  const run = (action: StructureAction) => {
    preview();
    trace(undefined);
    arrange({ kind: "structure", action });
  };
  useEffect(() => {
    const queue = requests.current;
    return () => {
      queue.epoch++;
      cancelAnimationFrame(queue.frame);
    };
  }, []);
  return (
    <Context.Provider
      value={{
        follow,
        trace,
        ghost,
        preview,
        run,
        requested: pending?.scope === scope ? pending.action : undefined,
      }}
    >
      {children}
    </Context.Provider>
  );
}

/** 多选浮条沿用追踪层，换选区时自动停播，不切换整页播放偏好。 */
export function useSelectionFlow(items: readonly RenderItem[]) {
  const { follow, trace } = useContext(Context);
  const { view, setView } = useEditorActions();
  const playable = items.some(isFlowLine);
  return {
    disabled: !playable,
    playing: playable && (!!follow || !!view.animateFlow),
    toggle: () => {
      if (view.animateFlow) setView({ animateFlow: false, highlightFlow: false });
      else trace(follow ? undefined : { ids: items.filter(isFlowLine).map((line) => line.id) });
    },
  };
}

export function useStructurePreview() {
  const { preview, run } = useContext(Context);
  const hint = (action?: StructureProbe) =>
    action
      ? {
          onPointerEnter: () => preview(action),
          onPointerLeave: () => preview(),
          onFocus: () => preview(action),
          onBlur: () => preview(),
          onPointerDown: () => preview(),
        }
      : {};
  return { preview, run, hint };
}

/** 小图标试换期间让出原位置，收起菜单后选区和手柄原样恢复。 */
export function SelectionDuringPreview({ children }: { children: ReactNode }) {
  const { requested, ghost } = useContext(Context);
  return requested?.kind === "timeline_icon" && ghost ? null : <>{children}</>;
}

export function TimelineEvents({count, index}: {count:number; index:number}) {
  const { t } = useTranslation();
  const { hint, run } = useStructurePreview();
  const add = { kind:"event",title:t("structure.newEvent") } as const;
  const remove = { kind:"remove_event" } as const;
  return <>
    {count<64 && <button type="button" {...hint(add)} className={button} onClick={()=>run(add)}>
      {t(index===count-1?"timeline.append":"timeline.insertAfter")}
    </button>}
    {count>2 && <button type="button" {...hint(remove)} className={button} onClick={()=>run(remove)}>
      {t("timeline.removeEvent")}
    </button>}
  </>;
}

export function TimelineDirection() {
  const { t } = useTranslation();
  const { hint, run } = useStructurePreview();
  const action = { kind: "reverse_timeline" } as const;
  return (
    <button type="button" {...hint(action)} className={button} onClick={() => run(action)}>
      {t("structure.reverse")}
    </button>
  );
}

const button =
  "flex items-center gap-1 rounded-sm px-2 py-1 hover:bg-menu-hover focus-visible:ring-1 focus-visible:ring-primary";
export function StructureTools({ item }: { item: RenderItem }) {
  const { t } = useTranslation();
  const { follow, trace, preview, run } = useContext(Context);
  const { scene } = useEditorActions();
  const ws = scene?.doc.workspace;
  const info = scene?.selection?.structure;
  const selected = follow?.pathKey ?? "";
  if (!scene || !ws || item.locked) return null;
  const { category } = ws;
  const flow = category === "flowchart";
  const role = item.diagram_part?.role;
  const org = category === "org";
  const trigger = (action: StructureAction) => (
    <button
      type="button"
      className={button}
      onPointerEnter={() => preview(action)}
      onPointerLeave={() => preview()}
      onFocus={() => preview(action)}
      onBlur={() => preview()}
      onClick={() => run(action)}
    >
      {action.kind === "fork" ? <GitFork size={14} /> : <Plus size={14} />}
      {t("structure." + action.kind)}
    </button>
  );
  const options = info?.paths ?? [];
  const audit = ws.subcategory === "audit";
  const members = scene.selection?.members;
  const play = (key: string) => {
    if (key === "") {
      trace();
      return;
    }
    if (key === "cross") {
      trace({ ids: info?.crossing ?? [], pathKey: key });
      return;
    }
    const path = options[Number(key)];
    if (path) trace({ ids: path.lines, pathKey: key });
  };
  return (
    <>
      {members?.length && (category === "architecture" || category === "network") ? (
        <span className="self-center px-2 text-muted-foreground">
          {t(item.group_id ? "structure.withMembers" : "structure.background")}
        </span>
      ) : null}
      {audit && item.kind === "shape" && (
        <span className="self-center px-2 text-muted-foreground">
          {t(
            item.shape === "document" || item.shape === "multi_document"
              ? "structure.auditDoc"
              : item.shape === "stored_data" || item.shape === "cylinder"
                ? "structure.auditStore"
                : "structure.auditReview",
          )}
        </span>
      )}
      {ws.subcategory === "data" && options.length > 0 && (
        <span className="self-center px-1 text-primary">
          {item.raw_text} · {t("structure.previous")} {options.filter((p) => p.incoming).length} /{" "}
          {t("structure.next")} {options.filter((p) => !p.incoming).length}
        </span>
      )}
      {flow &&
        item.kind === "connector" &&
        scene.selection?.bound_ends?.every(Boolean) &&
        trigger({ kind: "splice", title: t("structure.step") })}
      {flow &&
        ["decision", "bpmn_exclusive", "bpmn_parallel"].includes(item.shape ?? "") &&
        !item.protection?.connect &&
        trigger({ kind: "fork", yes: t("structure.yes"), no: t("structure.no") })}
      {org && role && ["manager", "member", "assistant"].includes(role) && (
        <span className="self-center px-2 text-primary">{t("structure." + role)}</span>
      )}
      {info?.owner && <span className="self-center px-2 text-primary">{info.owner}</span>}
      {category === "network" && !!info?.ports.length && (
        <span className="self-center px-1 text-muted-foreground">
          {t("structure.occupied", {
            n: info.ports.filter(([, used]) => used).length,
            total: info.ports.length,
          })}
        </span>
      )}
      {item.kind === "connector" && (
        <button
          type="button"
          className={button + " disabled:opacity-50 disabled:pointer-events-none"}
          disabled={!isFlowLine(item)}
          onClick={() => trace(follow ? undefined : { ids: [item.id] })}
        >
          <Play size={13} />
          {t(follow && isFlowLine(item) ? "structure.traceOff" : "structure.replay")}
        </button>
      )}
      {!!options.length && (
        <>
          <button
            type="button"
            className={button}
            onClick={() => {
              if (selected) play(selected);
              else trace({ ids: options.map((p) => p.lines[0]) });
            }}
          >
            <Play size={13} />
            {t("structure.replay")}
          </button>
          <select
            className="max-w-40 rounded-sm border bg-background px-1"
            aria-label={t("structure.paths")}
            value={selected}
            onChange={(e) => play(e.target.value)}
          >
            <option value="">{t("structure.paths")}</option>
            {!!info?.crossing.length && <option value="cross">{t("structure.cross")}</option>}
            {options.map((p, i) => (
              <option key={p.lines[0]} value={i}>
                {p.incoming ? "← " : "→ "}
                {org ? t(p.collaboration ? "structure.collab" : "structure.main") + " · " : ""}
                {p.critical != null
                  ? t(p.critical ? "structure.critical" : "structure.general") + " · "
                  : ""}
                {p.label && p.label + " · "}
                {p.name || String(i + 1)}
              </option>
            ))}
          </select>
          {follow && (
            <button type="button" className={button} onClick={() => play("")}>
              {t("structure.traceOff")}
            </button>
          )}
        </>
      )}
    </>
  );
}

function Frame({ box, label, active }: { box: Bounds; label?: string; active?: boolean }) {
  return (
    <g pointerEvents="none">
      <rect
        x={box.min_x}
        y={box.min_y}
        width={box.max_x - box.min_x}
        height={box.max_y - box.min_y}
        className="fill-primary stroke-primary"
        fillOpacity={active ? 0.18 : 0.06}
        strokeWidth={active ? 2 : 1.5}
        strokeDasharray={active ? undefined : "5 3"}
        vectorEffect="non-scaling-stroke"
      />
      {label && (
        <text
          x={box.min_x}
          y={box.min_y}
          dy="-0.4em"
          className="fill-primary stroke-background text-xs font-medium"
          paintOrder="stroke"
          strokeWidth={3}
        >
          {label.slice(0, 48)}
        </text>
      )}
    </g>
  );
}
export function PreviewOverlay({
  ghost,
  library = false,
}: {
  ghost: StructurePreview;
  library?: boolean;
}) {
  return (
    <>
      {ghost?.target && <Frame active={!library} box={ghost.target} label={ghost.target_name ?? undefined} />}
      {ghost && (
        <g data-canvas="operation-preview" pointerEvents="none">
          {!library && ghost.new_area && !ghost.lines.length && (
            <Frame active box={ghost.new_area} />
          )}
          {ghost.outlines?.map(([d, transform], i) => (
            <path
              key={i}
              d={d}
              transform={transform}
              className="fill-primary stroke-primary"
              fillOpacity={0.08}
              strokeWidth={1.5}
              vectorEffect="non-scaling-stroke"
            />
          ))}
          {ghost.lines.map(([line, arrow], i) => (
            <g key={i}>
              <path
                d={line}
                className="stroke-primary"
                fill="none"
                strokeDasharray="5 3"
                strokeWidth={2}
                vectorEffect="non-scaling-stroke"
              />
              {arrow && <path d={arrow} className="fill-primary stroke-primary" />}
            </g>
          ))}
        </g>
      )}
      {library
        ? ghost.boxes.map(
            ([b, title], i) =>
              title && (
                <text
                  key={i}
                  x={b.min_x}
                  y={b.min_y}
                  dx="0.5em"
                  dy="1.6em"
                  className="fill-primary stroke-background text-xs"
                  strokeWidth={3}
                  paintOrder="stroke"
                  pointerEvents="none"
                >
                  {title}
                </text>
              ),
          )
        : ghost.boxes.map(([b, title], i) => <Frame key={i} box={b} label={title} />)}
    </>
  );
}

/** 只向引擎查询当前停留的对象。移出或开始手势时忽略迟到的响应。 */
export function WorkspaceHover({
  scene,
  item,
  zoom,
  insert,
}: {
  scene: SceneDto;
  item: RenderItem;
  zoom: number;
  insert: (action: StructureAction) => void;
}) {
  const { t } = useTranslation();
  const { follow, ghost } = useContext(Context);
  const { view, nestedPick } = useEditorActions();
  const ws = scene.doc.workspace;
  const [inspection, show] = useState<StructurePreview>();
  const info = inspection?.inspection;
  const [intent, setIntent] = useState<StructureAction>();
  const [landing, setLanding] = useState<StructurePreview>();
  useEffect(() => {
    if (!intent) return;
    let active = true;
    const cancel = () => {
      setIntent(undefined);
      setLanding(undefined);
    };
    const esc = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopImmediatePropagation();
        cancel();
      }
    };
    window.addEventListener("keydown", esc, true);
    void structurePreview({ kind: "at_source", id: item.id, action: intent })
      .then((value) => {
        if (active) setLanding(value ?? undefined);
      })
      .catch(() => {});
    return () => {
      active = false;
      window.removeEventListener("keydown", esc, true);
    };
  }, [item.id, intent]);
  const enabled =
    ws &&
    (ws.category === "flowchart" ||
      item.timeline_field ||
      ws.category === "architecture" ||
      ws.category === "network");
  useEffect(() => {
    if (!enabled || !ws) return;
    let live = true;
    const timer = window.setTimeout(() => {
      void structurePreview({ kind: "inspect", id: item.id })
        .then((v) => {
          if (live) show(v ?? undefined);
        })
        .catch(() => {});
    }, 180);
    return () => {
      live = false;
      window.clearTimeout(timer);
    };
  }, [item, ws, enabled]);
  if (!info || !ws || follow || ghost || scene.selection?.ids.includes(item.id)) return null;
  const gate = ws.template === "assemble" && item.shape === "process";
  const out = info.paths.filter((p) => !p.incoming);
  const wiring = ws.category === "network" || ws.category === "architecture";
  const hot = ws.subcategory === "creative" ? info.splice : null;
  const gap = hot ?? info.chain ?? info.gap;
  const add: StructureAction = hot
    ? { kind: "splice", title: t("structure.step") }
    : info.chain
      ? { kind: "chain", title: t("structure.step") }
      : { kind: "event", title: t("structure.newEvent") };
  return (
    <g data-canvas="workspace-hover" pointerEvents="none">
      {inspection?.target && !nestedPick && (
        <Frame
          box={inspection.target}
          label={t(item.group_id ? "structure.withMembers" : "structure.background")}
        />
      )}
      {!view.animateFlow && (wiring || out.length > 0) && (
        <RelatedPaths
          scene={scene}
          zoom={zoom}
          idsOverride={(wiring ? info.paths : out).map((p) => p.lines[0])}
        />
      )}
      {ws.category === "flowchart" &&
        out.length > 1 &&
        out.map((p) => <Frame key={p.lines[0]} box={p.target} label={p.label} />)}
      {gate &&
        info.ports.slice(0, 4).map(([p], i) => (
          <g key={i} transform={`translate(${p.x} ${p.y}) scale(${1 / zoom})`}>
            <text
              textAnchor="middle"
              x={[0, 38, 0, -38][i]}
              y={[-23, 4, 31, 4][i]}
              className="fill-primary stroke-background text-xs font-medium"
              strokeWidth={3}
              paintOrder="stroke"
            >
              {t("structure." + ["control", "output", "mechanism", "input"][i])}
            </text>
          </g>
        ))}
      {landing && <PreviewOverlay ghost={landing} />}
      {gap && !item.locked && !item.protection && (
        <g
          data-element-id={item.id}
          data-insert-gap={add.kind}
          onPointerEnter={() => setIntent(add)}
          onPointerLeave={() => {
            setIntent(undefined);
            setLanding(undefined);
          }}
          onPointerMove={(e) => {
            if (!e.buttons) e.stopPropagation();
          }}
          transform={`translate(${gap.x} ${gap.y}) scale(${1 / zoom})`}
          pointerEvents="all"
          className="cursor-pointer"
          onPointerDown={(e) => {
            e.stopPropagation();
            e.preventDefault();
            if (e.button === 0) insert(add);
          }}
        >
          <title>{t("structure." + add.kind)}</title>
          <circle r={11} className="fill-background stroke-primary" strokeWidth={2} />
          <Plus className="text-primary" size={15} x={-7.5} y={-7.5} />
        </g>
      )}
    </g>
  );
}

export function RelationLabels({ scene, edit }: { scene: SceneDto; edit: (id: string) => void }) {
  return (
    <g data-canvas="relation-words">
      {scene.items
        .filter(
          (e) =>
            e.kind === "connector" &&
            e.raw_text &&
            !e.locked &&
            !e.protection?.text &&
            !e.protection?.select,
        )
        .map((e) => (
          <g key={e.id} transform={itemTransform(e, true)}>
            {e.text.map((line, i) => (
              <rect
                key={i}
                role="button"
                tabIndex={0}
                aria-label={e.raw_text ?? undefined}
                data-element-id={e.id}
                x={line.x}
                y={line.y}
                width={line.width}
                height={line.style.font_size}
                transform={`translate(0 ${-line.style.font_size / 2})`}
                className="cursor-text fill-transparent hover:fill-primary/10 focus:stroke-primary"
                onPointerDown={(ev) => {
                  if (ev.button === 0 && !ev.shiftKey && !ev.ctrlKey && !ev.metaKey) {
                    ev.stopPropagation();
                    ev.preventDefault();
                    edit(e.id);
                  }
                }}
                onKeyDown={(ev) => {
                  if (ev.key === "Enter") {
                    ev.stopPropagation();
                    ev.preventDefault();
                    edit(e.id);
                  }
                }}
              />
            ))}
          </g>
        ))}
    </g>
  );
}

type HandleKind =
  "range" | "place" | "parent" | "radius" | "callout" | "start" | "end" | "event" | "chain";
export function StructureLayer({
  scene,
  zoom,
  toDoc,
}: {
  scene: SceneDto;
  zoom: number;
  toDoc: (p: { clientX: number; clientY: number }) => Point;
}) {
  const { t } = useTranslation();
  const { view } = useEditorActions();
  const { trace, follow, ghost, preview, run, requested } = useContext(Context);
  const sel = scene.selection;
  const info = sel?.structure;
  const ws = scene.doc.workspace;
  const [cursor, moveCursor] = useState<{ kind: HandleKind; at: Point }>();
  const drag = useRef<{ pointer: number; kind: HandleKind } | null>(null);
  useEffect(() => {
    const cancel = () => {
      drag.current = null;
      moveCursor(undefined);
      preview();
    };
    const escape = (e: KeyboardEvent) => {
      if (
        e.key !== "Escape" || scene.gesture_token ||
        (e.target instanceof Element && e.target.closest('[role="menu"]')) ||
        (!drag.current && !cursor && !follow && ghost === undefined)
      )
        return;
      e.preventDefault();
      e.stopImmediatePropagation();
      cancel();
      trace();
    };
    window.addEventListener("keydown", escape, true);
    window.addEventListener("blur", cancel);
    return () => {
      window.removeEventListener("keydown", escape, true);
      window.removeEventListener("blur", cancel);
    };
  }, [cursor, follow, ghost, preview, trace, scene.gesture_token]);
  if (!sel) return null;
  const action = (kind: HandleKind, at: Point): StructureAction => {
    switch (kind) {
      case "parent":
        return { kind, at, down: ws?.category === "org" || ws?.subcategory === "tree" };
      case "start":
      case "end":
        return { kind: "date", end: kind === "end", at };
      case "chain":
        return { kind, title: t("structure.step") };
      case "event":
        return { kind, title: t("structure.newEvent") };
      default:
        return { kind, at };
    }
  };
  const point = (e: PointerEvent<SVGGElement>, commit: boolean) => {
    e.stopPropagation();
    const d = drag.current;
    if (!d || d.pointer !== e.pointerId) return;
    const next = action(d.kind, toDoc(e));
    if (commit) {
      drag.current = null;
      run(next);
    } else preview(next);
  };
  const grip = (kind: HandleKind, p: Point) => {
    const movable = kind === "parent" || kind === "place" || kind === "callout";
    const current = cursor?.kind === kind ? cursor.at : p;
    const Icon =
      kind === "radius"
        ? Radius
        : kind === "event" || kind === "chain"
          ? Plus
          : kind === "parent" || kind === "place"
            ? Move
            : GripVertical;
    return (
      <g
        key={kind}
        transform={`translate(${current.x} ${current.y}) scale(${1 / zoom})`}
        aria-description={movable ? t("structure.moveKeys") : undefined}
        aria-label={t(`structure.${kind}`)}
        data-structure={kind}
        role="button"
        tabIndex={0}
        className={
          kind === "event" || kind === "chain"
            ? "cursor-pointer"
            : "cursor-grab active:cursor-grabbing"
        }
        onPointerDown={(e) => {
          e.stopPropagation();
          e.preventDefault();
          if (e.button !== 0) return;
          moveCursor(undefined);
          drag.current = { kind, pointer: e.pointerId };
          e.currentTarget.setPointerCapture(e.pointerId);
        }}
        onPointerMove={(e) => point(e, false)}
        onPointerUp={(e) => point(e, true)}
        onPointerCancel={(e) => {
          e.stopPropagation();
          drag.current = null;
          preview();
        }}
        onLostPointerCapture={() => {
          drag.current = null;
          preview();
        }}
        onPointerEnter={() => {
          if (kind === "event" || kind === "chain") preview(action(kind, p));
        }}
        onPointerLeave={() => {
          if (!drag.current) preview();
        }}
        onFocus={() => {
          if (kind === "event" || kind === "chain") preview(action(kind, p));
        }}
        onBlur={() => {
          if (kind === "event" || kind === "chain") preview();
          if (cursor?.kind === kind) {
            moveCursor(undefined);
            preview();
          }
        }}
        onKeyDown={(e) => {
          if (
            movable &&
            ["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown", "Enter", " "].includes(e.key)
          ) {
            e.stopPropagation();
            e.preventDefault();
            if (e.key === "Enter" || e.key === " ") {
              if (cursor?.kind === kind) {
                moveCursor(undefined);
                run(action(kind, current));
              } else moveCursor({ kind, at: p });
              return;
            }
            const step = (e.shiftKey ? 32 : 4) / zoom;
            const at = {
              x: current.x + (e.key === "ArrowLeft" ? -step : e.key === "ArrowRight" ? step : 0),
              y: current.y + (e.key === "ArrowUp" ? -step : e.key === "ArrowDown" ? step : 0),
            };
            moveCursor({ kind, at });
            preview(action(kind, at));
            return;
          }
          if ((kind === "event" || kind === "chain") && ["Enter", " "].includes(e.key)) {
            e.stopPropagation();
            e.preventDefault();
            run(action(kind, p));
          }
          if (
            ["start", "end", "radius", "range"].includes(kind) &&
            ["ArrowLeft", "ArrowRight"].includes(e.key)
          ) {
            e.stopPropagation();
            e.preventDefault();
            run(action(kind, { x: p.x + (e.key === "ArrowLeft" ? -8 : 8), y: p.y }));
          }
        }}
      >
        <title>
          {t("structure." + kind)}
          {(kind === "start" || kind === "end") &&
            " · " +
              (sel.timeline?.rows[(sel.timeline.focus_row ?? 0) + (kind === "end" ? 1 : 0)]?.date ??
                "")}
          {movable ? " · " + t("structure.moveKeys") : ""}
        </title>
        <circle className="fill-primary stroke-background" strokeWidth={2} r={11} />
        <Icon className="text-primary-foreground" size={14} x={-7} y={-7} pointerEvents="none" />
      </g>
    );
  };
  const target = follow?.pathKey && !scene.gesture_token
    ? info?.paths.find(path => path.lines[0] === follow.ids[0])?.target
    : undefined;
  const handle = sel.geometry.corners[1];
  const item = scene.items.find((i) => i.id === sel.ids[0]);
  const show = !scene.gesture_token && !sel.all_locked && !item?.protection;
  return (
    <>
      {!view.highlightFlow && !follow && !ghost && !scene.gesture_token && item && info && (
        <SelectionCues scene={scene} info={info} item={item} zoom={zoom} />
      )}
      {show && info?.table_origin && item?.group_id && (
        <g
          data-table-move={item.group_id}
          className="cursor-move"
          transform={`translate(${info.table_origin.x} ${info.table_origin.y}) scale(${1 / zoom}) translate(-15 -15)`}
        >
          <title>{t("structure.rowMove")}</title>
          <circle r={11} className="fill-background stroke-primary" />
          <Move size={14} x={-7} y={-7} className="text-primary" pointerEvents="none" />
        </g>
      )}
      {ws?.subcategory === "concept" &&
        info?.endpoints.map((b, i) => <Frame key={i} box={b} active />)}
      {!follow &&
        ws?.category === "flowchart" &&
        info?.paths
          .filter((p) => !p.incoming && p.label)
          .map((path) => <Frame key={path.lines[0]} box={path.target} label={path.label} />)}
      {follow && (
        <RelatedPaths key={follow.nonce} scene={scene} zoom={zoom} idsOverride={follow.ids} play />
      )}
      {!follow &&
        item?.diagram_part?.role === "matrix_member" &&
        info?.paths.map((path) => (
          <Frame
            key={path.lines[0]}
            box={path.target}
            label={t(path.collaboration ? "structure.collab" : "structure.main")}
            active={!path.collaboration}
          />
        ))}
      {target && <Frame active box={target} />}
      {info?.landing && <Frame active box={info.landing} label={info.landing_name ?? undefined} />}
      {info?.slot && <Frame box={info.slot} />}
      {ghost && requested?.kind === "timeline_icon" && item ? (
        <g data-canvas="icon-preview" pointerEvents="none">
          <rect
            width={item.width}
            height={item.height}
            transform={itemTransform(item, true)}
            className="fill-canvas-paper"
          />
          {ghost.outlines.map(([d, transform], i) => (
            <path key={i} d={d} transform={transform} fill={item.fill ?? "none"}
              stroke={item.stroke} strokeWidth={item.stroke_width}
              fillOpacity={item.fill_opacity} strokeOpacity={item.stroke_opacity} />
          ))}
        </g>
      ) : ghost && <PreviewOverlay ghost={ghost} />}
      {ghost === null && (
        <text
          pointerEvents="none"
          className="fill-destructive stroke-background text-xs"
          paintOrder="stroke"
          strokeWidth={3}
          x={handle.x}
          y={handle.y}
          dy="-2em"
          textAnchor="middle"
        >
          {t(
            requested?.kind === "range" || requested?.kind === "date"
              ? "structure.dateOrder"
              : requested?.kind === "timeline_icon" ? "timeline.selectionChanged" : "structure.refused",
          )}
        </text>
      )}
      {!!info?.cascade.length && (
        <g aria-label={t("structure.cascade")} data-canvas="cascade">
          {info.cascade.map(([b, label], i) => (
            <Frame key={i} box={b} label={label} />
          ))}
        </g>
      )}
      {info?.slots.map(([b, used], i) => (
        <Frame
          box={b}
          key={i}
          label={String(i + 1) + " · " + t(used ? "structure.used" : "structure.free")}
          active={used}
        />
      ))}
      {(ws?.category === "network" || ws?.template === "assemble") &&
        info?.ports.map(([p, used], i) => (
          <g key={i} pointerEvents="none" transform={`translate(${p.x} ${p.y}) scale(${1 / zoom})`}>
            {used ? (
              <rect width={7} height={7} x={-3.5} y={-3.5} className="fill-primary" />
            ) : (
              <circle r={3.5} className="fill-background stroke-primary" />
            )}
            {ws.template === "assemble" && item?.shape === "process" && i < 4 && (
              <text
                textAnchor="middle"
                x={[0, 38, 0, -38][i]}
                y={[-23, 4, 31, 4][i]}
                className="fill-primary stroke-background text-xs"
                paintOrder="stroke"
                strokeWidth={3}
              >
                {t("structure." + ["control", "output", "mechanism", "input"][i])}
              </text>
            )}
          </g>
        ))}
      {show && info?.chain && grip("chain", info.chain)}
      {show && info?.gap && grip("event", info.gap)}
      {show && info?.range && grip("range", { x: info.range.x, y: info.range.y + 26 / zoom })}
      {show &&
        info?.dates &&
        info.dates.map((p, i) => grip(i ? "end" : "start", { x: p.x, y: p.y + 19 / zoom }))}
      {show && info?.pin && grip("callout", info.pin)}
      {show && info?.radius && grip("radius", info.radius)}
      {show &&
        (info?.place || (info?.parent && (ws?.category === "org" || ws?.category === "mindmap"))) &&
        grip(info.place ? "place" : "parent", { x: handle.x + 16 / zoom, y: handle.y - 16 / zoom })}
    </>
  );
}

function SelectionCues({
  scene,
  info,
  item,
  zoom,
}: {
  scene: SceneDto;
  info: StructureInfo;
  item: RenderItem;
  zoom: number;
}) {
  const [expired, expire] = useState(false);
  const summary = item.diagram_part?.role === "report_summary";
  const template = scene.doc.workspace?.template;
  useEffect(() => {
    if (!summary) return;
    const timer = window.setTimeout(() => expire(true), 2200);
    return () => window.clearTimeout(timer);
  }, [summary]);
  let ids = info.retry_lines ?? [];
  if (summary && !expired) ids = info.paths.filter((p) => p.incoming).flatMap((p) => p.lines);
  else if (template === "arch_microservice" || item.diagram_part?.role === "matrix_member")
    ids = info.paths.map((p) => p.lines[0]);
  else if (template === "net_security" && (item.shape === "shield" || item.shape === "firewall"))
    ids = info.crossing;
  if (!ids.length) return null;
  return (
    <g data-canvas="selection-cues">
      <RelatedPaths scene={scene} idsOverride={ids} zoom={zoom} play={summary} />
    </g>
  );
}

export function DefaultFlow(props: {
  scene: SceneDto;
  all?: boolean;
  play?: boolean;
  zoom?: number;
}) {
  const { follow } = useContext(Context);
  return follow ? null : <RelatedPaths {...props} />;
}
