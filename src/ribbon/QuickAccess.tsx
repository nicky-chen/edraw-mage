import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";

import { Icon } from "@/components/icons/Icon";
import { preferences } from "@/preferences";
import { cn } from "@/lib/utils";
import {
  RibbonMenu,
  RibbonMenuCheckItem,
  RibbonMenuIconItem,
  RibbonMenuSeparator,
  type RibbonMenuTriggerProps,
} from "./RibbonMenu";

const key = "editor.quickAccess";
const labels = {
  undo: "qat.undo",
  redo: "qat.redo",
  save: "qat.save",
  open: "qat.fileMenu.open",
  versions: "ribbon.historyVersions",
  find: "ribbon.find",
  present: "ribbon.slideshowFromCurrent",
  create: "qat.fileMenu.new",
  saveAs: "qat.fileMenu.saveAs",
  print: "qat.fileMenu.print",
  import: "qat.fileMenu.import",
  export: "qat.export",
  bold: "ribbon.bold",
} as const;
type Command = keyof typeof labels;
const commands = Object.keys(labels) as Command[];
const defaults = {
  undo: true,
  redo: true,
  save: true,
  open: false,
  versions: false,
  find: false,
  present: false,
  create: false,
  saveAs: false,
  print: false,
  import: false,
  export: false,
  bold: false,
  below: false,
};

const fields = Object.keys(defaults) as (keyof typeof defaults)[];

export function readQuickAccess(raw: string | null) {
  const value = { ...defaults };
  if (!raw) return value;
  try {
    const stored = JSON.parse(raw);
    for (const name of fields) {
      if (typeof stored?.[name] === "boolean") value[name] = stored[name];
    }
  } catch {
    // 无效偏好不影响进入编辑器。
  }
  return value;
}

function Customize({ label, open, toggle }: RibbonMenuTriggerProps) {
  return (
    <button
      data-quick-customize
      type="button"
      aria-label={label}
      title={label}
      aria-haspopup="menu"
      aria-expanded={open}
      onClick={toggle}
      className={cn(
        "flex h-6 w-6 items-center justify-center rounded-sm text-muted-foreground hover:bg-background",
        open && "bg-background",
      )}
    >
      <Icon name="customizeQuick" size={14} />
    </button>
  );
}

export function useQuickAccess() {
  const { t } = useTranslation();
  const [visible, setVisible] = useState(() => readQuickAccess(preferences.getItem(key)));
  const bar = useRef<HTMLDivElement>(null);
  const restore = useRef<typeof defaults>();
  useLayoutEffect(() => {
    if (restore.current !== visible) return;
    restore.current = undefined;
    bar.current
      ?.querySelector<HTMLElement>("[data-quick-customize]")
      ?.focus({ preventScroll: true });
  }, [visible]);
  const update = (next: typeof defaults) => {
    restore.current = next;
    setVisible(next);
    if (fields.every((k) => next[k] === defaults[k])) preferences.removeItem(key);
    else preferences.setItem(key, JSON.stringify(next));
  };
  const toggle = (name: keyof typeof defaults) => update({ ...visible, [name]: !visible[name] });
  const openCustomize = () => {
    const trigger = bar.current?.querySelector<HTMLButtonElement>("[data-quick-customize]");
    if (trigger && trigger.getAttribute("aria-expanded") !== "true") trigger.click();
  };
  const render = (buttons: Record<Command, ReactNode>) => (
    <div
      ref={bar}
      role="group"
      aria-label={t("qat.quick")}
      data-quick-access={visible.below ? "below" : "top"}
      data-extended={visible.create || visible.saveAs || visible.print || visible.import || visible.export || visible.bold || undefined}
      onContextMenu={(event) => {
        if ((event.target as Element).closest('[role="menu"]')) return;
        event.preventDefault();
        openCustomize();
      }}
      onKeyDown={(event) => {
        if (event.key !== "ContextMenu" && !(event.shiftKey && event.key === "F10")) return;
        if ((event.target as Element).closest('[role="menu"]')) return;
        event.preventDefault();
        event.stopPropagation();
        openCustomize();
      }}
      className={cn(
        "flex shrink-0 items-center",
        visible.below && "h-8 border-b border-border bg-secondary px-2",
      )}
    >
      {(visible.undo || visible.redo) && (
        <>
          {!visible.below && <span className="mx-1 h-4 w-px bg-border" />}
          {visible.undo && buttons.undo}
          {visible.redo && buttons.redo}
        </>
      )}
      {visible.save && (
        <>
          {(visible.undo || visible.redo) && <span className="mx-1 h-4 w-px bg-border" />}
          {buttons.save}
        </>
      )}
      {visible.open && buttons.open}
      {visible.versions && buttons.versions}
      {visible.find && buttons.find}
      {visible.present && buttons.present}
      {visible.create && buttons.create}
      {visible.saveAs && buttons.saveAs}
      {visible.print && buttons.print}
      {visible.import && buttons.import}
      {visible.export && buttons.export}
      {visible.bold && buttons.bold}
      <RibbonMenu label={t("qat.customizeQuick")} trigger={Customize}>
        {commands.map((name) => (
          <RibbonMenuCheckItem
            key={name}
            label={t(labels[name])}
            checked={visible[name]}
            onPick={() => toggle(name)}
          />
        ))}
        <RibbonMenuSeparator />
        <RibbonMenuCheckItem
          label={t("qat.belowRibbon")}
          checked={visible.below}
          onPick={() => toggle("below")}
        />
        <RibbonMenuIconItem
          icon="undo"
          label={t("qat.resetQuick")}
          onPick={() => update({ ...defaults })}
        />
      </RibbonMenu>
      {!visible.below && <span className="mx-1 h-4 w-px bg-border" />}
    </div>
  );
  return { below: visible.below, exportPinned: visible.export, render };
}
