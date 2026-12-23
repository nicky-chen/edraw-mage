import { hoverRow } from "./branchHover";
import { MORE_FORMATS } from "@/lib/export";
import { FormatIcon } from "./ExportMenu";
import {
  FolderOpen,
  SquarePlus,
  Save,
  SaveAll,
  FileImage,
  Import,
  FileOutput,
  Settings,
  Send,
  Share2,
  X,
} from "lucide-react";
import { RibbonBranch } from "./RibbonBranch";
import { ProjectContext } from "@/components/Projects";
import { useContext, useState } from "react";
import { useTranslation } from "react-i18next";

import { Icon } from "@/components/icons/Icon";
import { useEditorActions } from "@/lib/editorActions";

import { PdfIcon, PrintIcon } from "./fileMenuIcons";
import { RibbonMenuRow, RibbonMenuSeparator } from "./RibbonMenu";

/** 文件侧向分支不改变主菜单的行位置。 */
export function FileMenu({
  onOpenSettings,
  onBack,
}: {
  /** 打开「选项」设置对话框。 */
  onOpenSettings?: () => void;
  /** 回首页：模板在首页。 */
  onBack: () => void;
}) {
  const { t } = useTranslation();
  const files = useContext(ProjectContext);
  const { newDocument, closeDocument, openDocument, openExport, print, openMermaid } =
    useEditorActions();
  const [current, setCurrent] = useState<"new" | "exportMore" | null>(null);
  const m = (id: string) => t(`qat.fileMenu.${id}`);
  const branch = (id: "new" | "exportMore") => ({
    label: m(id),
    opened: current === id,
    show: () => setCurrent(id),
    dismiss: () => setCurrent((open) => (open === id ? null : open)),
    rowClass:
      "flex w-full h-8 items-center gap-1.5 rounded-sm px-2 text-left hover:bg-menu-hover focus-visible:bg-menu-hover",
    popupClass: "min-w-file-popup w-max px-2 py-1.5",
  });
  return (
    <div
      className="min-w-file-popup px-2 py-1.5"
      onMouseMove={(event) => {
        if (!current || event.buttons) return;
        const target = event.target as HTMLElement;
        const row = target.closest("button");
        if (!row || target.closest("[data-branch]")) return;
        const group = event.currentTarget;
        hoverRow(event, row, () => {
          const focused = document.activeElement;
          if (focused?.closest("[data-cascade]") && group.contains(focused)) {
            const next = row.disabled
              ? focused.closest("[data-branch]")?.querySelector("button")
              : row;
            next?.focus({ preventScroll: true });
          }
          setCurrent(null);
        });
      }}
    >
      <RibbonBranch {...branch("new")} icon={<SquarePlus size={16} />}>
        <RibbonMenuRow
          icon={<Icon name="page" size={16} />}
          label={m("blankDrawing")}
          onPick={newDocument}
        />
        <RibbonMenuRow
          icon={<Icon name="template" size={16} />}
          label={m("fromTemplate")}
          onPick={onBack}
        />
      </RibbonBranch>
      <RibbonMenuRow
        icon={<FolderOpen size={16} />}
        label={m("open")}
        disabled={!openDocument}
        onPick={openDocument ?? undefined}
      />
      <RibbonMenuRow
        icon={<Import size={16} />}
        label={m("import")}
        disabled={!files}
        onPick={() => files?.pick(true)}
      />
      <RibbonMenuRow
        icon={<Icon name="mermaid" size={16} />}
        label={t("ribbon.codeDiagram")}
        onPick={openMermaid}
      />
      <RibbonMenuSeparator />
      <RibbonMenuRow
        icon={<Save size={16} />}
        label={m("save")}
        disabled={!files}
        onPick={() => files?.save()}
      />
      <RibbonMenuRow
        icon={<SaveAll size={16} />}
        label={m("saveAs")}
        disabled={!files}
        onPick={() => files?.save(true)}
      />
      <RibbonMenuRow
        icon={<FileImage size={16} />}
        label={m("exportImage")}
        onPick={() => openExport("image")}
      />
      <RibbonMenuRow icon={<PdfIcon />} label={m("exportPdf")} onPick={() => openExport("pdf")} />
      <RibbonBranch {...branch("exportMore")} icon={<FileOutput size={16} />}>
        {MORE_FORMATS.map((format) => (
          <RibbonMenuRow
            key={format}
            icon={<FormatIcon format={format} />}
            label={t(`export.${format}`)}
            onPick={() => openExport(format)}
          />
        ))}
      </RibbonBranch>
      <RibbonMenuRow icon={<PrintIcon />} label={m("print")} onPick={print} />
      <RibbonMenuSeparator />
      <RibbonMenuRow icon={<Share2 size={16} />} label={m("share")} disabled />
      <RibbonMenuRow icon={<Send size={16} />} label={m("publish")} disabled />
      <RibbonMenuSeparator />
      <RibbonMenuRow
        icon={<X size={16} />}
        label={m("closeDocument")}
        disabled={!closeDocument}
        onPick={closeDocument}
      />
      <RibbonMenuRow
        icon={<Settings size={16} />}
        label={m("options")}
        disabled={!onOpenSettings}
        onPick={onOpenSettings}
      />
    </div>
  );
}
