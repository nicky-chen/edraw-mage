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
import { structurePreview } from "@/lib/ipc";
import { useEditorActions } from "@/lib/editorActions";
import type { Bounds } from "@/lib/types/bindings/Bounds";
import type { Point } from "@/lib/types/bindings/Point";
import type { SceneDto } from "@/lib/types/bindings/SceneDto";
import type { StructureAction } from "@/lib/types/bindings/StructureAction";
import type { StructurePreview } from "@/lib/types/bindings/StructurePreview";
import type { RenderItem } from "@/lib/types/bindings/RenderItem";
import { RelatedPaths } from "./SelectionFeedback";

type Follow = { ids: string[]; pathKey?: string; box?: Bounds; nonce?: number };
type State = {
  follow?: Follow;
  trace: (next?: Follow) => void;
  ghost?: StructurePreview | null;
  preview: (action?: StructureAction) => void;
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
  const scope = useMemo(
    () => ({
      id,
      page: scene?.page.id,
      items: scene?.items,
      animate: view.animateFlow,
      highlight: view.highlightFlow,
    }),
    [id, scene?.page.id, scene?.items, view.animateFlow, view.highlightFlow],
  );
  const requests = useRef({ epoch: 0, frame: 0 });
  const [selection, setFollow] = useState<{ scope: typeof scope; value: Follow }>();
  const [pending, set] = useState<{ scope: typeof scope; value: StructurePreview | null }>();
  const follow = selection?.scope === scope ? selection.value : undefined;
  const ghost = pending?.scope === scope ? pending.value : undefined;
  const trace = (next?: Follow) =>
    setFollow((prev) =>
      next ? { scope, value: { ...next, nonce: (prev?.value.nonce ?? 0) + 1 } } : undefined,
    );
  const preview = (action?: StructureAction) => {
    const ticket = ++requests.current.epoch;
    cancelAnimationFrame(requests.current.frame);
    if (!action) {
      set(undefined);
      return;
    }
    requests.current.frame = requestAnimationFrame(() => {
      void structurePreview(action)
        .then((value) => {
          if (ticket === requests.current.epoch) set({ scope, value });
        })
        .catch(() => {
          if (ticket === requests.current.epoch) set({ scope, value: null });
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
    <Context.Provider value={{ follow, trace, ghost, preview, run }}>{children}</Context.Provider>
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
    if (path) trace({ ids: path.lines, box: path.target, pathKey: key });
  };
  return (
    <>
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
          className={button}
          onClick={() => trace(follow ? undefined : { ids: [item.id] })}
        >
          <Play size={13} />
          {t(follow ? "structure.traceOff" : "structure.replay")}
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
type HandleKind = "place" | "parent" | "radius" | "callout" | "start" | "end" | "event" | "chain";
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
  const { trace, follow, ghost, preview, run } = useContext(Context);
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
      if (e.key !== "Escape" || (!drag.current && !cursor && !follow && ghost === undefined))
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
  }, [cursor, follow, ghost, preview, trace]);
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
        onBlur={() => {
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
            ["start", "end", "radius"].includes(kind) &&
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
          {movable ? " · " + t("structure.moveKeys") : ""}
        </title>
        <circle className="fill-primary stroke-background" strokeWidth={2} r={11} />
        <Icon className="text-primary-foreground" size={14} x={-7} y={-7} pointerEvents="none" />
      </g>
    );
  };
  const handle = sel.geometry.corners[1];
  const item = scene.items.find((i) => i.id === sel.ids[0]);
  const show = !scene.gesture_token && !sel.all_locked && !item?.protection;
  return (
    <>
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
      {follow?.box && <Frame active box={follow.box} />}
      {info?.landing && <Frame active box={info.landing} />}
      {info?.slot && <Frame box={info.slot} />}
      {ghost?.target && <Frame active box={ghost.target} />}
      {ghost?.boxes.map(([b, title], i) => (
        <Frame key={i} box={b} label={title} />
      ))}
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
          {t("structure.refused")}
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

export function DefaultFlow(props: {
  scene: SceneDto;
  all?: boolean;
  play?: boolean;
  zoom?: number;
}) {
  const { follow } = useContext(Context);
  return follow ? null : <RelatedPaths {...props} />;
}
