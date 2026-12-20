import { useState } from "react";
import { createPortal } from "react-dom";
import { useTranslation } from "react-i18next";
import { Icon } from "@/components/icons/Icon";
import { Modal } from "@/components/ui/Modal";
import { NumberField } from "@/components/ui/NumberField";
import { Button } from "@/components/ui/button";
import { useEditorActions, type ViewSettings } from "@/lib/editorActions";
import { gridLimits, type GridField } from "@/lib/gridSettings";
import { cn } from "@/lib/utils";
import { RibbonMenu, type RibbonMenuTriggerProps } from "./RibbonMenu";

type Values = Pick<ViewSettings, "grid" | "margins" | "gridAuto" | "gridNumbers">;

function GridFields({
  value,
  update,
}: {
  value: Values;
  update: (patch: Partial<Values>) => void;
}) {
  const { t, i18n } = useTranslation();
  const name = (key: string) => t(`ribbon.gridSettings.${key}`);
  function check(key: "grid" | "margins" | "gridAuto", label: string, disabled = false) {
    return (
      <label className={cn("flex h-9 items-center gap-2 pl-px", disabled && "text-disabled")}>
        <input
          type="checkbox"
          disabled={disabled}
          checked={value[key]}
          className="h-3.5 w-3.5 accent-primary"
          onChange={(event) => update({ [key]: event.target.checked })}
        />
        {label}
      </label>
    );
  }
  function field(key: GridField) {
    const { min, max, digits } = gridLimits(key);
    const margin = digits === 2;
    const disabled = margin ? !value.margins : !value.grid || value.gridAuto;
    return (
      <div
        key={key}
        className={cn(
          "flex h-10 items-center justify-between",
          disabled && "text-muted-foreground",
        )}
      >
        <span>
          {name(key)}
          {i18n.language.startsWith("zh") ? "：" : ""}
        </span>
        <NumberField
          label={name(key)}
          min={min}
          max={max}
          hideLabel
          inlineUnit
          fixed
          precision={digits}
          suffix={margin ? "mm" : undefined}
          disabled={disabled}
          value={margin && disabled ? 0 : value.gridNumbers[key]}
          className={cn(
            "w-grid-number",
            disabled && "rounded-md bg-secondary text-muted-foreground",
          )}
          onCommit={(n) => update({ gridNumbers: { ...value.gridNumbers, [key]: n } })}
        />
      </div>
    );
  }
  return (
    <div className="px-6 text-xs">
      <h3 className="flex h-7 items-center font-semibold">{name("grid")}</h3>
      {check("grid", name("show"))}
      {check("gridAuto", name("auto"), !value.grid)}
      <div className="mt-0.5">
        {field("horizontal")}
        {field("columns")}
        {field("vertical")}
        {field("rows")}
      </div>
      <h3 className="mt-3 flex h-7 items-center font-semibold">{name("margins")}</h3>
      {check("margins", name("visible"))}
      <div className="mt-0.5">
        {field("left")}
        {field("right")}
        {field("top")}
        {field("bottom")}
      </div>
    </div>
  );
}

function GridTrigger({ label, open, toggle }: RibbonMenuTriggerProps) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      aria-haspopup="menu"
      aria-expanded={open}
      className={cn(
        "mr-2 flex h-design-action flex-col items-center justify-between whitespace-nowrap rounded-sm px-2 text-xs hover:bg-menu-hover",
        open && "bg-menu-hover",
      )}
      onClick={toggle}
    >
      <Icon name="gridAndMargin" size={30} />
      {label}
    </button>
  );
}

export function GridMenu() {
  const { t } = useTranslation();
  const { view, setView } = useEditorActions();
  return (
    <RibbonMenu
      label={t("ribbon.view.gridAndMargins")}
      trigger={GridTrigger}
      popupClassName="h-grid-popup !w-selection-dialog !px-0 !py-5"
    >
      <GridFields value={view} update={setView} />
    </RibbonMenu>
  );
}

/** 角标打开的版本单独持有草稿，取消时不改任何视图偏好。 */
export function GridSetupDialog({ onClose }: { onClose: () => void }) {
  const { t } = useTranslation();
  const {
    view: { grid, gridAuto, gridNumbers, margins },
    setView,
  } = useEditorActions();
  const [draft, setDraft] = useState({ grid, gridAuto, gridNumbers, margins });
  return createPortal(
    <Modal
      title={t("ribbon.view.gridAndMargins")}
      onClose={onClose}
      centeredTitle
      className="h-grid-dialog w-selection-dialog max-h-full max-w-full rounded-lg"
    >
      <div className="min-h-0 flex-1 overflow-y-auto pt-0.5">
        <GridFields value={draft} update={(patch) => setDraft((old) => ({ ...old, ...patch }))} />
      </div>
      <div className="flex shrink-0 justify-end gap-4 px-6 pb-6 pt-4">
        <Button
          className="w-selection-action text-foreground"
          size="sm"
          variant="secondary"
          onClick={onClose}
        >
          {t("common.cancel")}
        </Button>
        <Button
          className="w-selection-action"
          size="sm"
          onClick={() => {
            setView(draft);
            onClose();
          }}
        >
          {t("common.confirm")}
        </Button>
      </div>
    </Modal>,
    document.body,
  );
}
