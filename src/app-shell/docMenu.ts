import type { TFunction } from "i18next";
import { menuSeparator, type ContextMenuEntry } from "@/components/ui/ContextMenu";

type TabDoc = { id: string; title: string };
type TabAction = "rename" | "tags" | "saveAs" | "duplicate" | "name" | "path" | "folder";
export interface TabCommands {
  close: (ids: string[]) => void;
  run: (action: TabAction, doc: TabDoc, path?: string) => void;
}

export function buildDocMenu(
  t: TFunction,
  docs: TabDoc[],
  target: string,
  commands: TabCommands,
  path?: string,
): ContextMenuEntry[] {
  const at = docs.findIndex((d) => d.id === target);
  if (at === -1) return [];
  const doc = docs[at];
  const action = (id: TabAction, label: string, disabled = false): ContextMenuEntry => ({
    kind: "item",
    id,
    label,
    disabled,
    onPick: () => commands.run(id, doc, path),
  });
  const close = (id: string, label: string, rows: TabDoc[]): ContextMenuEntry => ({
    kind: "item",
    id,
    label,
    disabled: !rows.length,
    onPick: () => commands.close(rows.map((d) => d.id)),
  });
  return [
    action("rename", t("project.rename")),
    action("tags", t("tabMenu.tags")),
    action("saveAs", t("qat.fileMenu.saveAs")),
    action("duplicate", t("tabMenu.duplicate")),
    menuSeparator,
    action("name", t("tabMenu.name")),
    action("path", t("tabMenu.path"), !path),
    action("folder", t("tabMenu.folder"), !path),
    menuSeparator,
    close("close", t("common.close"), [doc]),
    close(
      "others",
      t("tabMenu.others"),
      docs.filter((d) => d.id !== target),
    ),
    close("left", t("tabMenu.left"), docs.slice(0, at)),
    close("right", t("tabMenu.right"), docs.slice(at + 1)),
    close("all", t("tabMenu.all"), docs),
  ];
}
