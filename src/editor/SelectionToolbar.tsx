import { useContext, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  AlignStartVertical,
  ChevronDown,
  ChevronsDownUp,
  ChevronsUpDown,
  Group,
  MousePointer2,
  PencilLine,
  Pin,
  PinOff,
  Settings2,
  Sparkles,
  Ungroup,
  Waypoints,
  type LucideIcon,
} from "lucide-react";
import { AiContext } from "@/components/LocalAi";
import { ContextMenu, menuSeparator, type ContextMenuEntry } from "@/components/ui/ContextMenu";
import { Button } from "@/components/ui/button";
import { useEditorActions, strokePatch, styleChange, type ElementKind } from "@/lib/editorActions";
import { arrangeCaps, selectionCaps } from "@/lib/selectionCaps";
import type { SceneDto } from "@/lib/types/bindings/SceneDto";
import { useSelectionFlow } from "./StructureTools";

export type ToolbarPlacement = { compact: boolean; pinnedBelow?: boolean };

type ToolProps = {
  compact: boolean;
  icon: LucideIcon;
  label: string;
  disabled?: boolean;
  active?: boolean;
  run?: () => void;
  menu?: ContextMenuEntry[];
};
function Tool({ compact, icon: Icon, label, run, menu, disabled, active }: ToolProps) {
  const button = useRef<HTMLButtonElement>(null);
  const [anchor, setAnchor] = useState<{ x: number; y: number }>();
  return (
    <>
      <Button
        ref={button}
        variant="ghost"
        size={compact ? "sm" : "lg"}
        data-selection-action=""
        className="flex-col gap-0 rounded-md px-2 text-xs font-normal aria-pressed:bg-accent aria-pressed:text-primary aria-expanded:bg-accent"
        title={label}
        aria-label={label}
        aria-haspopup={menu ? "menu" : undefined}
        aria-expanded={menu ? !!anchor : undefined}
        aria-pressed={active}
        disabled={disabled}
        onClick={(e) => {
          if (!menu) return run?.();
          const r = e.currentTarget.getBoundingClientRect();
          setAnchor(anchor ? undefined : { x: r.left, y: r.bottom });
        }}
      >
        <Icon size={18} strokeWidth={1.7} aria-hidden />
        <span className="flex items-center">
          {label}
          {menu && <ChevronDown size={12} aria-hidden />}
        </span>
      </Button>
      {menu && anchor && (
        <ContextMenu
          label={label}
          items={menu}
          anchor={anchor}
          returnFocusTo={button}
          onClose={() => setAnchor(undefined)}
        />
      )}
    </>
  );
}

const alignments = [
  ["left", "alignLeft"],
  ["center", "alignCenterH"],
  ["right", "alignRight"],
  ["top", "alignTop"],
  ["middle", "alignMiddle"],
  ["bottom", "alignBottom"],
] as const;

export function SelectionToolbar({
  scene,
  subtract,
  bar,
  updateBar,
  dockBelow,
}: {
  scene: SceneDto;
  subtract: (kind: ElementKind) => void;
  bar: ToolbarPlacement;
  updateBar: (value: ToolbarPlacement) => void;
  dockBelow: boolean;
}) {
  const { t } = useTranslation();
  const a = useEditorActions();
  const ai = useContext(AiContext);
  const flow = useSelectionFlow();
  const caps = selectionCaps(scene);
  const actions = arrangeCaps(caps);
  const selected = t("interaction.selected", { selected: caps.count, total: scene.items.length });
  const kinds = (["connector", "shape", "text", "image"] as const).filter(
    (k) => caps[`${k}Count`] > 0,
  );
  const select: ContextMenuEntry[] = [
    { kind: "item", id: "count", label: selected, disabled: true, onPick: () => {} },
    { kind: "item", id: "all", label: t("ribbon.selectByKind.all"), onPick: a.selectAll },
    { kind: "item", id: "kind", label: t("ribbon.selectByKind.title"), onPick: a.openSelectByKind },
    { kind: "item", id: "none", label: t("interaction.deselect"), onPick: a.selectNone },
    kinds.length > 1 && menuSeparator,
    kinds.length > 1 && {
      kind: "submenu",
      id: "remove",
      label: t("interaction.remove"),
      items: kinds.map((kind) => ({
        kind: "item",
        id: kind,
        label: t(`interaction.${kind}`) + " · " + caps[`${kind}Count`],
        onPick: () => subtract(kind),
      })),
    },
    kinds.length > 1 &&
      caps.hasGroup &&
      !a.nestedPick && {
        kind: "item",
        id: "notice",
        label: t("interaction.group"),
        disabled: true,
        onPick: () => {},
      },
  ];
  const spatial =
    ["network", "architecture"].includes(scene.doc.workspace?.category ?? "") &&
    !caps.connectorCount &&
    caps.movableCount === caps.count;
  const group =
    spatial && !caps.hasGroup && caps.shapeCount
      ? t(
          caps.shapeCount === 1 && caps.textCount === 1
            ? "interaction.attach"
            : "interaction.combine",
        )
      : t("ribbon.menu.group");
  const ungroup =
    spatial && caps.unitCount === 1 ? t("interaction.detach") : t("ribbon.menu.ungroup");
  const join = () => a.arrange({ kind: "group" });
  const split = () => a.arrange({ kind: "ungroup" });
  const splitOnly = actions.grouped && !actions.group;
  const protectedGroup = !caps.groupActions && caps.items.some((item) => item.protection?.ungroup);
  const editable = caps.items.filter(
    (item) =>
      ["shape", "connector"].includes(item.kind) &&
      !item.locked &&
      !item.protection?.style &&
      !item.protection?.group_style,
  );
  const sketch = editable.length > 0 && editable.every((item) => item.sketch);
  const pinned = bar.pinnedBelow !== undefined;
  const pinLabel = t(pinned ? "interaction.unpinTools" : "interaction.pinTools");
  const sizeLabel = t(bar.compact ? "interaction.expandTools" : "interaction.minimizeTools");
  const PinIcon = pinned ? PinOff : Pin;
  const SizeIcon = bar.compact ? ChevronsUpDown : ChevronsDownUp;
  return (
    <div
      role="toolbar"
      data-selection-tools=""
      data-compact={bar.compact}
      data-pinned={pinned}
      aria-label={selected}
      className={
        "absolute inset-x-1 z-10 mx-auto flex w-fit flex-wrap justify-center rounded-lg border bg-background p-1 text-xs " +
        ((bar.pinnedBelow ?? dockBelow) ? "bottom-10" : "top-6")
      }
    >
      <Tool
        compact={bar.compact}
        icon={Sparkles}
        label={t("tabs.ai")}
        run={() => ai.open("agent")}
      />
      <span aria-hidden className="h-6 border-l" />
      <Tool compact={bar.compact} icon={MousePointer2} label={t("ribbon.select")} menu={select} />
      <Tool
        compact={bar.compact}
        icon={splitOnly ? Ungroup : Group}
        label={splitOnly ? ungroup : group}
        disabled={caps.allLocked || (splitOnly ? protectedGroup : !actions.group)}
        run={splitOnly ? split : join}
        menu={
          actions.group && actions.grouped
            ? [
                { kind: "item", id: "group", label: group, onPick: join },
                {
                  kind: "item",
                  id: "ungroup",
                  label: ungroup,
                  onPick: split,
                  disabled: protectedGroup,
                },
              ]
            : undefined
        }
      />
      <Tool
        compact={bar.compact}
        icon={AlignStartVertical}
        label={t("ribbon.align")}
        disabled={!actions.alignToSelection}
        menu={alignments.map(([alignment, key]) => ({
          kind: "item",
          id: alignment,
          label: t(`ribbon.menu.${key}`),
          onPick: () => a.arrange({ kind: "align", alignment, target: "selection" }),
        }))}
      />
      <Tool
        compact={bar.compact}
        icon={Settings2}
        label={t("qat.settings")}
        run={() => a.openPanel("style")}
      />
      <Tool
        compact={bar.compact}
        icon={Waypoints}
        label={t("interaction.play")}
        disabled={!caps.connectorCount}
        active={flow.playing}
        run={() =>
          flow.toggle(caps.items.filter((item) => item.kind === "connector").map((item) => item.id))
        }
      />
      <Tool
        compact={bar.compact}
        icon={PencilLine}
        label={t("interaction.sketch")}
        disabled={!editable.length}
        active={sketch}
        run={() => a.setStyle(styleChange({ stroke: strokePatch({ sketch: !sketch }) }))}
      />
      <div data-selection-controls="" className="flex flex-col border-l">
        <Button
          title={pinLabel}
          aria-label={pinLabel}
          aria-pressed={pinned}
          variant="ghost"
          size="sm"
          className="px-2 aria-pressed:text-primary"
          onClick={() => updateBar({ ...bar, pinnedBelow: pinned ? undefined : dockBelow })}
        >
          <PinIcon size={14} />
        </Button>
        <Button
          title={sizeLabel}
          aria-label={sizeLabel}
          aria-expanded={!bar.compact}
          variant="ghost"
          size="sm"
          className="px-2"
          onClick={() => updateBar({ ...bar, compact: !bar.compact })}
        >
          <SizeIcon size={14} />
        </Button>
      </div>
    </div>
  );
}
