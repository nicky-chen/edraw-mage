import { useLayoutEffect, useRef, type KeyboardEvent } from "react";
import {
  ChevronDown,
  ChevronRight,
  IndentDecrease,
  IndentIncrease,
  LockKeyhole,
  Pencil,
  Plus,
} from "lucide-react";
import { useTranslation } from "react-i18next";

import { cn } from "@/lib/utils";
import type { SceneDto } from "@/lib/types/bindings/SceneDto";
import type { OutlineRow } from "@/lib/types/bindings/OutlineRow";
import type { EditorSession } from "./useEditorSession";

/** 行顺序、层级、折叠与合法上级均由当前页提供。编辑仍走画布的命令与文字编辑器。 */
export function OutlinePane({
  scene,
  session,
  zoom,
  reveal,
  edit,
  add,
}: {
  scene: SceneDto;
  session: EditorSession;
  zoom: number;
  reveal: (id: string, next: SceneDto) => void;
  edit: (id: string) => void;
  add: (id: string) => void;
}) {
  const { t } = useTranslation();
  const rows = scene.outline ?? [];
  const items = new Map(scene.items.map((item) => [item.id, item]));
  const selected = scene.selection?.ids ?? [];
  const byId = (id: string) => rows.find((r) => r.id === id);
  const current = selected.length === 1 ? byId(selected[0]) : undefined;
  const item = current && items.get(current.id);
  const canEdit = item && !item.locked && !item.protection?.text;
  const list = useRef<HTMLDivElement>(null);
  const focused = useRef(new Map<string, HTMLDivElement>());
  const busy = useRef(false);
  const topic = scene.doc.workspace?.category === "mindmap";
  const addTitle = t(topic ? "diagram.mindmap.child" : "diagram.org.child");
  const label = (row: OutlineRow) => {
    const node = items.get(row.id);
    return (
      node?.raw_text?.trim() ||
      (node?.shape ? t("shape." + node.shape) : t("diagram.marks.untitled"))
    );
  };
  useLayoutEffect(() => {
    if (current && !scene.gesture_token)
      focused.current.get(current.id)?.scrollIntoView({ block: "nearest" });
  }, [current, scene.gesture_token]);

  const pick = async (row: OutlineRow) => {
    const target = items.get(row.id);
    if (session.inGesture() || !target || target.locked || target.protection?.select) return;
    const next = await session.select([row.id], zoom);
    if (!next?.selection?.ids.includes(row.id)) return;
    reveal(row.id, next);
    return next;
  };
  const focus = (row?: OutlineRow) => {
    if (!row) return;
    focused.current.get(row.id)?.focus({ preventScroll: true });
    void pick(row);
  };
  const fold = async (row: OutlineRow) => {
    if (row.folded == null || busy.current) return;
    busy.current = true;
    try {
      const next = await pick(row);
      if (next?.selection?.ids.length === 1)
        await session.arrange(
          { kind: "set_branch_fold", source: row.id, upstream: false, folded: !row.folded },
          zoom,
        );
    } finally {
      busy.current = false;
    }
  };
  const level = async (row: OutlineRow, promote: boolean) => {
    const parent = promote ? row.outdent : row.indent;
    if (!parent || busy.current || session.inGesture()) return;
    busy.current = true;
    try {
      const next = await session.arrange(
        { kind: "outline_level", id: row.id, parent, promote },
        zoom,
      );
      if (next?.selection?.ids.includes(row.id)) {
        reveal(row.id, next);
        focused.current.get(row.id)?.focus({ preventScroll: true });
      }
    } finally {
      busy.current = false;
    }
  };
  const keyboard = (e: KeyboardEvent, row: OutlineRow, index: number) => {
    if (e.metaKey || e.ctrlKey) return;
    const key = e.key;
    if (
      ![
        "ArrowUp",
        "ArrowDown",
        "Home",
        "End",
        "ArrowLeft",
        "ArrowRight",
        "Enter",
        "F2",
        " ",
        "Escape",
      ].includes(key)
    )
      return;
    e.preventDefault();
    e.stopPropagation();
    if (key === "Escape") {
      list.current
        ?.closest("[data-view=editor]")
        ?.querySelector<HTMLElement>("[data-canvas-viewport]")
        ?.focus();
    } else if (key === "ArrowUp") focus(rows[index - 1]);
    else if (key === "ArrowDown") focus(rows[index + 1]);
    else if (key === "Home") focus(rows[0]);
    else if (key === "End") focus(rows.at(-1));
    else if (key === "ArrowLeft" || key === "ArrowRight") {
      const left = key === "ArrowLeft";
      if (e.altKey) {
        if (!e.repeat && current === row) void level(row, left);
      } else if (row.folded === !left) void fold(row);
      else if (left && row.parent) focus(byId(row.parent));
      else if (!left && rows[index + 1]?.parent === row.id) focus(rows[index + 1]);
    } else if (key === " " || current !== row) focus(row);
    else if (canEdit) edit(row.id);
  };
  const controls = [
    {
      label: addTitle,
      Icon: Plus,
      enabled:
        item &&
        !item.locked &&
        !item.group_id &&
        !current?.folded &&
        scene.doc.workspace?.template !== "org_dept" &&
        scene.doc.workspace?.template !== "org_matrix" &&
        scene.doc.workspace?.template !== "org_project",
      action: "add",
    },
    {
      label: t("diagram.edit"),
      Icon: Pencil,
      enabled: canEdit,
      action: "edit",
    },
    {
      label: t("outline.promote"),
      Icon: IndentDecrease,
      enabled: current?.outdent,
      action: "promote",
    },
    {
      label: t("outline.demote"),
      Icon: IndentIncrease,
      enabled: current?.indent,
      action: "demote",
    },
  ];
  return (
    <aside
      className="flex w-library shrink-0 flex-col bg-background text-xs"
      aria-label={t("rail.outline")}
    >
      <div className="flex h-11 shrink-0 items-center gap-1 border-b border-border px-2">
        <span className="mr-auto truncate pl-1 font-medium">{t("rail.outline")}</span>
        {controls.map(({ label, Icon, enabled, action }) => (
          <button
            key={label}
            type="button"
            aria-label={label}
            title={label}
            disabled={!enabled}
            onClick={() => {
              if (!current) return;
              if (action === "add") add(current.id);
              else if (action === "edit") edit(current.id);
              else void level(current, action === "promote");
            }}
            className="grid size-7 shrink-0 place-items-center rounded-sm enabled:hover:bg-menu-hover disabled:text-muted-foreground disabled:opacity-40"
          >
            <Icon size={16} />
          </button>
        ))}
      </div>
      <div
        className="min-h-0 flex-1 overflow-auto p-1"
        ref={list}
        role="tree"
        aria-label={t("rail.outline")}
        aria-multiselectable
      >
        {rows.map((row, index) => {
          const node = items.get(row.id);
          const locked = node?.locked || node?.protection?.select;
          const active = selected.includes(row.id);
          return (
            <div
              key={row.id}
              ref={(el) => {
                if (el) focused.current.set(row.id, el);
                else focused.current.delete(row.id);
              }}
              role="treeitem"
              aria-label={label(row)}
              aria-level={row.depth + 1}
              aria-selected={active}
              aria-expanded={row.folded == null ? undefined : !row.folded}
              aria-disabled={!!locked}
              tabIndex={row === (current ?? rows[0]) ? 0 : -1}
              className={cn(
                "flex h-8 items-center rounded-sm pr-1 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-primary",
                active ? "bg-accent text-primary" : "hover:bg-menu-hover",
                locked ? "text-muted-foreground" : "cursor-pointer",
              )}
              style={{ paddingLeft: Math.min(row.depth, 8) * 12 }}
              title={label(row)}
              onClick={() => focus(row)}
              onDoubleClick={() => {
                if (current === row && canEdit) edit(row.id);
              }}
              onKeyDown={(e) => keyboard(e, row, index)}
            >
              {row.folded == null ? (
                <span className="w-6 shrink-0" />
              ) : (
                <button
                  type="button"
                  tabIndex={-1}
                  aria-label={t(row.folded ? "outline.expand" : "outline.collapse", {
                    name: label(row),
                  })}
                  className="grid size-6 shrink-0 place-items-center rounded-sm hover:bg-background"
                  onDoubleClick={(e) => e.stopPropagation()}
                  onClick={(e) => {
                    e.stopPropagation();
                    focused.current.get(row.id)?.focus({ preventScroll: true });
                    void fold(row);
                  }}
                >
                  {row.folded ? <ChevronRight size={14} /> : <ChevronDown size={14} />}
                </button>
              )}
              <span className={cn("truncate", row.depth === 0 && "font-medium")}>{label(row)}</span>
              {locked && <LockKeyhole size={12} className="ml-auto shrink-0" />}
            </div>
          );
        })}
        {!rows.length && <p className="p-3 text-muted-foreground">{t("diagram.marks.empty")}</p>}
      </div>
      <div className="border-t border-border p-3 leading-5 text-muted-foreground">
        {t("outline.help")}
      </div>
    </aside>
  );
}
