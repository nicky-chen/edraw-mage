import { FlowSettingsButton } from "@/ribbon/FlowSettings";
import { AlignPopup } from "@/ribbon/arrangeGroup";
import { RibbonMenu, type RibbonMenuTriggerProps } from "@/ribbon/RibbonMenu";
import { useContext, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  AlignStartVertical,
  ChevronDown,
  Group,
  Layers,
  LockOpen,
  MousePointer2,
  PencilLine,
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
import { allowsStyle, arrangeCaps, selectionCaps } from "@/lib/selectionCaps";
import type { SceneDto } from "@/lib/types/bindings/SceneDto";
import { useSelectionFlow } from "./StructureTools";
import { ToolbarFrame, type ToolbarPlacement, type ToolbarProps } from "./ToolbarFrame";

type ToolProps = {
  compact: boolean;
  icon: LucideIcon;
  label: string;
  disabled?: boolean;
  active?: boolean;
  run?: () => void;
  menu?: ContextMenuEntry[];
  expanded?: boolean;
};
function Tool({ compact, icon: Icon, label, run, menu, disabled, active, expanded }: ToolProps) {
  const hasMenu = !!menu || expanded !== undefined;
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
        aria-haspopup={hasMenu ? "menu" : undefined}
        aria-expanded={menu ? !!anchor : expanded}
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
          {hasMenu && <ChevronDown size={12} aria-hidden />}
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

function AlignTrigger({ label, iconOnly, disabled, open, toggle }: RibbonMenuTriggerProps) {
  return (
    <Tool
      compact={!!iconOnly}
      icon={AlignStartVertical}
      label={label}
      disabled={disabled}
      expanded={open}
      run={toggle}
    />
  );
}

export function LockedSelectionToolbar(props: ToolbarProps) {
  const { t } = useTranslation();
  const actions = useEditorActions();
  const unlock = arrangeCaps(selectionCaps(actions.scene)).lock;
  const label = t(unlock ? "ribbon.menu.unlock" : "layer.openPanel");
  return (
    <ToolbarFrame {...props} label={label}>
      <Tool
        compact={props.bar.compact}
        icon={unlock ? LockOpen : Layers}
        label={label}
        run={unlock ? () => actions.arrange({ kind: "unlock" }) : actions.openLayers}
      />
    </ToolbarFrame>
  );
}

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
    (item) => ["shape", "connector"].includes(item.kind) && allowsStyle(item, caps.count),
  );
  const sketch = editable.length > 0 && editable.every((item) => item.sketch);
  return (
    <ToolbarFrame bar={bar} updateBar={updateBar} dockBelow={dockBelow} label={selected}>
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
      <RibbonMenu
        trigger={AlignTrigger}
        iconOnly={bar.compact}
        label={t("ribbon.align")}
        pinTitle={t("ribbon.arrange.alignTitle")}
        popupClassName="!w-align-popup py-1 text-menu"
        disabled={!actions.align}
      >
        <AlignPopup caps={actions} floating />
      </RibbonMenu>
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
      {caps.connectorCount > 0 && <FlowSettingsButton inline />}
      <Tool
        compact={bar.compact}
        icon={PencilLine}
        label={t("interaction.sketch")}
        disabled={!editable.length}
        active={sketch}
        run={() => a.setStyle(styleChange({ stroke: strokePatch({ sketch: !sketch }) }))}
      />
    </ToolbarFrame>
  );
}
