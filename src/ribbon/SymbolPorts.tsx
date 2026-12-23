import { usePortDefinition } from "./PortDefinition";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { CirclePlus, Trash2 } from "lucide-react";
import { useEditorActions } from "@/lib/editorActions";
import { selectionCaps, symbolEditCaps } from "@/lib/selectionCaps";
import { hoverRow } from "./branchHover";
import { BigSplitTrigger } from "./designGroup";
import { RibbonBranch } from "./RibbonBranch";
import { RibbonMenu, RibbonMenuIconItem, RibbonMenuRow } from "./RibbonMenu";

function PortChoices({
  definition,
}: {
  definition: ReturnType<typeof usePortDefinition>["menuItem"];
}) {
  const { t } = useTranslation();
  const { scene, editPorts, setTool } = useEditorActions();
  const caps = selectionCaps(scene);
  const target =
    caps.count === 1 && caps.shapeCount === 1 && caps.movableCount === 1
      ? caps.focus?.id
      : undefined;
  const editable = !!target && !!scene?.custom_ports?.some((dot) => dot.element === target);
  const [expanded, expand] = useState(false);
  return (
    <div className="min-w-44">
      <div onMouseEnter={(event) => hoverRow(event, event.currentTarget, () => expand(false))}>
        <RibbonMenuIconItem
          icon="portTool"
          label={t("ribbon.portTool")}
          onPick={() => setTool("ports")}
        />
      </div>
      {definition}
      <RibbonBranch
        icon={<CirclePlus size={16} />}
        label={t("symbolPorts.auto")}
        opened={expanded}
        show={() => expand(true)}
        dismiss={() => expand(false)}
        disabled={!target}
        rowClass="flex h-tool-row w-full items-center gap-1.5 rounded-sm px-3 text-left text-menu hover:bg-menu-hover focus-visible:bg-menu-hover disabled:text-disabled"
        popupClass="min-w-36 w-max px-1.5 py-2"
      >
        {[4, 6, 8, 12, 16, 24, 32].map((count) => (
          <RibbonMenuRow
            key={count}
            label={t("symbolPorts.divide", { count })}
            disabled={!target}
            hint={t("symbolPorts.single")}
            onPick={() => {
              if (!target) return;
              setTool("ports");
              editPorts({ kind: "distribute", id: target, count });
            }}
          />
        ))}
      </RibbonBranch>
      <div
        onMouseEnter={(event) => hoverRow(event, event.currentTarget, () => expand(false))}
        title={t("symbolPorts.fixed")}
      >
        <RibbonMenuRow
          icon={<Trash2 size={16} />}
          label={t("symbolPorts.remove")}
          disabled={!editable}
          hint={t(target ? "symbolPorts.fixed" : "symbolPorts.single")}
          onPick={() => {
            if (target) editPorts({ kind: "reset", id: target });
          }}
        />
      </div>
    </div>
  );
}

export function SymbolPorts() {
  const ports = usePortDefinition();
  const { t } = useTranslation();
  const { tool, setTool, scene } = useEditorActions();
  const label = t("ribbon.portTool");
  return (
    <>
      {ports.dialog}
      <RibbonMenu
        icon="portTool"
        label={label}
        disabled={!symbolEditCaps(scene).ports}
        description={t("symbolPorts.single")}
        trigger={BigSplitTrigger}
        triggerProps={{
          arrowLabel: t("ribbon.moreOptionsNamed", { name: label }),
          active: tool === "ports",
          onMain: () => setTool(tool === "ports" ? "select" : "ports"),
        }}
      >
        <PortChoices definition={ports.menuItem} />
      </RibbonMenu>
    </>
  );
}
