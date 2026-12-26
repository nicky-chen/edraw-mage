import { hoverRow } from "./branchHover";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Icon, type IconName } from "@/components/icons/Icon";
import { useEditorActions } from "@/lib/editorActions";
import type { PageFields } from "@/lib/types/bindings/PageFields";
import { RibbonBranch } from "./RibbonBranch";
import {
  BigButtonTrigger,
  RibbonMenu,
  RibbonMenuIconItem,
  RibbonMenuRadioItem,
  RibbonMenuSeparator,
} from "./RibbonMenu";

import { pageFieldOptions } from "@/lib/pageFieldOptions";

function FieldOptions({ kind }: { kind: "number" | "date" }) {
  const { t } = useTranslation();
  const { scene, page } = useEditorActions();
  const { branches, remove } = pageFieldOptions(kind, scene, page, t);
  const [active, setActive] = useState<keyof PageFields | null>(null);
  const icons: Record<keyof PageFields, IconName> = {
    number: "insertNumber",
    align: "position",
    date: "insertDate",
    format: "symbolFont",
    position: "position",
  };
  return (
    <div className="min-w-36">
      {branches.map(({ field, label, options }) => (
        <RibbonBranch
          key={field}
          label={label}
          opened={active === field}
          icon={<Icon name={icons[field]} />}
          show={() => setActive(field)}
          dismiss={() => setActive((old) => (old === field ? null : old))}
          rowClass="flex h-tool-row w-full items-center gap-1.5 rounded-sm px-3 text-left text-menu hover:bg-menu-hover focus-visible:bg-menu-hover disabled:opacity-40"
          popupClass="min-w-32 w-max px-1.5 py-2"
        >
          {options.map(({ label, disabled, checked, run }, index) => (
            <RibbonMenuRadioItem
              key={index}
              label={label}
              disabled={disabled}
              checked={checked}
              onPick={run}
            />
          ))}
        </RibbonBranch>
      ))}
      <RibbonMenuSeparator />
      <div onMouseMove={(event) => hoverRow(event, event.currentTarget, () => setActive(null))}>
        <RibbonMenuIconItem
          icon="trash"
          label={remove.label}
          disabled={remove.disabled}
          onPick={remove.run}
        />
      </div>
    </div>
  );
}

export function PageFieldMenu({ kind, compact = false }: { kind: "number" | "date"; compact?: boolean }) {
  const { t } = useTranslation();
  return (
    <RibbonMenu
      searchCommand={compact ? undefined : kind === "number" ? "insert.pageNumber" : "insert.date"}
      trigger={compact ? undefined : BigButtonTrigger}
      label={t(kind === "number" ? "ribbon.pageNumber" : "ribbon.date")}
      icon={kind === "number" ? "insertNumber" : "insertDate"}
    >
      <FieldOptions kind={kind} />
    </RibbonMenu>
  );
}
