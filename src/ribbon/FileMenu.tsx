import {ProjectContext} from "@/components/Projects";
import { useContext,useState } from "react";
import { useTranslation } from "react-i18next";

import { Icon } from "@/components/icons/Icon";
import { useEditorActions } from "@/lib/editorActions";

import { PdfIcon, PrintIcon } from "./fileMenuIcons";
import { RibbonMenuRow, RibbonMenuSeparator } from "./RibbonMenu";

/** 文件弹层里一行的图标尺寸。 */
const ROW_ICON = 16;

/**
 * 「文件」弹层的内容（浮层本身是功能区的下拉菜单）：
 * 新建（展开出「空白绘图 / 从模板…」）· 打开 · 导入｜保存 · 另存为 · 导出为图片 · 导出为PDF ·
 * 导出为更多格式（展开出「SVG」）· 打印｜分享 · 发布｜关闭文档 · 选项。
 * 接得通的：新建、打开、导出与打印、关闭文档、选项；其余是路线图功能，一律禁用并带统一提示。
 */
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
  const files=useContext(ProjectContext);
  const { newDocument, closeDocument, openDocument, openExport, print } = useEditorActions();
  /** 「新建」的子菜单是否展开。 */
  const [newOpen, setNewOpen] = useState(false);
  /** 「导出为更多格式」的子菜单是否展开（现阶段只有 SVG 一种）。 */
  const [moreOpen, setMoreOpen] = useState(false);
  const m = (id: string) => t(`qat.fileMenu.${id}`);
  const rowIcon = (name: Parameters<typeof Icon>[0]["name"]) => (
    <Icon name={name} size={ROW_ICON} />
  );

  return (
    <div className="min-w-48 py-0.5">
      <button
        type="button"
        role="menuitem"
        aria-haspopup="menu"
        aria-expanded={newOpen}
        // 悬停或点一下都展开子菜单；这一行只管展开，不收起整个弹层
        onClick={() => setNewOpen((open) => !open)}
        onMouseEnter={() => setNewOpen(true)}
        className="flex w-full items-center gap-2 rounded-sm px-2 py-1 text-left text-foreground hover:bg-accent hover:text-primary"
      >
        {rowIcon("pageAdd")}
        <span className="flex-1 whitespace-nowrap">{m("new")}</span>
        <Icon name="chevronRight" size={14} className="text-tertiary" />
      </button>
      {newOpen && (
        <div role="group" aria-label={m("new")} className="ml-3 border-l border-border pl-1">
          <RibbonMenuRow icon={rowIcon("page")} label={m("blankDrawing")} onPick={newDocument} />
          <RibbonMenuRow icon={rowIcon("template")} label={m("fromTemplate")} onPick={onBack} />
        </div>
      )}
      <RibbonMenuRow
        icon={rowIcon("open")}
        label={m("open")}
        disabled={!openDocument}
        onPick={openDocument ?? undefined}
      />
      <RibbonMenuRow icon={rowIcon("import")} label={m("import")} disabled={!files} onPick={()=>files?.pick(true)} />
      <RibbonMenuSeparator />
      <RibbonMenuRow icon={rowIcon("save")} label={m("save")} disabled={!files} onPick={()=>files?.save()} />
      <RibbonMenuRow icon={rowIcon("save")} label={m("saveAs")} disabled={!files} onPick={()=>files?.save(true)} />
      {files&&<>
      <RibbonMenuRow icon={rowIcon("template")} label={t("project.template")} onPick={()=>files.manage(true)} />
      <RibbonMenuRow icon={rowIcon("save")} label={t("project.versions")} onPick={()=>files.manage(false)} />
      </>}
      <RibbonMenuRow
        icon={rowIcon("image")}
        label={m("exportImage")}
        onPick={() => openExport("image")}
      />
      <RibbonMenuRow icon={<PdfIcon />} label={m("exportPdf")} onPick={() => openExport("pdf")} />
      <button
        type="button"
        role="menuitem"
        aria-haspopup="menu"
        aria-expanded={moreOpen}
        onClick={() => setMoreOpen((open) => !open)}
        onMouseEnter={() => setMoreOpen(true)}
        className="flex w-full items-center gap-2 rounded-sm px-2 py-1 text-left text-foreground hover:bg-accent hover:text-primary"
      >
        {rowIcon("export")}
        <span className="flex-1 whitespace-nowrap">{m("exportMore")}</span>
        <Icon name="chevronRight" size={14} className="text-tertiary" />
      </button>
      {moreOpen && (
        <div role="group" aria-label={m("exportMore")} className="ml-3 border-l border-border pl-1">
          <RibbonMenuRow
            icon={rowIcon("export")}
            label={t("export.svg")}
            onPick={() => openExport("svg")}
          />
        </div>
      )}
      <RibbonMenuRow icon={<PrintIcon />} label={m("print")} onPick={print} />
      <RibbonMenuSeparator />
      <RibbonMenuRow icon={rowIcon("share")} label={m("share")} disabled />
      <RibbonMenuRow icon={rowIcon("send")} label={m("publish")} disabled />
      <RibbonMenuSeparator />
      <RibbonMenuRow
        icon={rowIcon("close")}
        label={m("closeDocument")}
        disabled={!closeDocument}
        onPick={closeDocument}
      />
      <RibbonMenuRow
        icon={rowIcon("options")}
        label={m("options")}
        disabled={!onOpenSettings}
        onPick={onOpenSettings}
      />
    </div>
  );
}
