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

const initial: PageFields = {
  number: null,
  align: "center",
  date: null,
  position: "top_right",
  format: 0,
};
const numberStyles = [null, "decimal", "total", "label", "tilde"] as const;
const alignments = ["left", "center", "right"] as const;
const sources = [null, "created", "current", "edited"] as const;
const positions = [
  "top_left",
  "top_center",
  "top_right",
  "bottom_left",
  "bottom_center",
  "bottom_right",
] as const;

function FieldOptions({ kind }: { kind: "number" | "date" }) {
  const { t } = useTranslation();
  const { scene, page } = useEditorActions();
  const fields = scene?.page.fields ?? initial;
  const [active, setActive] = useState<keyof PageFields | null>(null);
  const disabled = !fields[kind];
  const apply = (patch: Partial<PageFields>) =>
    page({ kind: "set_page_fields", fields: { ...fields, ...patch } });
  const label = (key: string) => t(`fields.${key}`);
  function branch<K extends keyof PageFields>(
    field: K,
    icon: IconName,
    values: readonly PageFields[K][],
    labels: readonly string[],
  ) {
    const blocked = disabled && field !== kind;
    return (
      <RibbonBranch
        label={label(field)}
        opened={active === field}
        icon={<Icon name={icon} />}
        show={() => setActive(field)}
        dismiss={() => setActive((old) => (old === field ? null : old))}
        rowClass="flex h-tool-row w-full items-center gap-1.5 rounded-sm px-3 text-left text-menu hover:bg-menu-hover focus-visible:bg-menu-hover disabled:opacity-40"
        popupClass="min-w-32 w-max px-1.5 py-2"
      >
        {values.map((value, index) => (
          <RibbonMenuRadioItem
            key={index}
            label={labels[index]}
            disabled={blocked}
            checked={!blocked && fields[field] === value}
            onPick={() => apply({ [field]: value })}
          />
        ))}
      </RibbonBranch>
    );
  }
  const formats = scene?.date_labels ?? [];
  return (
    <div className="min-w-36">
      {kind === "number" ? (
        <>
          {branch("number", "insertNumber", numberStyles, [
            label("none"),
            "1",
            "1/1",
            label("label"),
            "~1~",
          ])}
          {branch("align", "position", alignments, alignments.map(label))}
        </>
      ) : (
        <>
          {branch(
            "date",
            "insertDate",
            sources,
            sources.map((source) => label(source ?? "none")),
          )}
          {branch(
            "format",
            "symbolFont",
            formats.map((_, idx) => idx),
            formats,
          )}
          {branch("position", "position", positions, positions.map(label))}
        </>
      )}
      <RibbonMenuSeparator />
      <div onMouseEnter={(event) => hoverRow(event, event.currentTarget, () => setActive(null))}>
        <RibbonMenuIconItem
          icon="trash"
          label={label(kind === "number" ? "removeNumber" : "removeDate")}
          disabled={disabled}
          onPick={() => apply({ [kind]: null })}
        />
      </div>
    </div>
  );
}

export function PageFieldMenu({ kind }: { kind: "number" | "date" }) {
  const { t } = useTranslation();
  return (
    <RibbonMenu
      trigger={BigButtonTrigger}
      label={t(kind === "number" ? "ribbon.pageNumber" : "ribbon.date")}
      icon={kind === "number" ? "insertNumber" : "insertDate"}
    >
      <FieldOptions kind={kind} />
    </RibbonMenu>
  );
}
