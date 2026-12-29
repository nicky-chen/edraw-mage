import {
  displayOptions,
  moreViewOptions,
  showBackground,
  type ViewOption,
} from "@/lib/viewOptions";
import type { TFunction } from "i18next";
import type { EditorActions } from "@/lib/editorActions";
import { canExport, PRIMARY_FORMATS, MORE_FORMATS } from "@/lib/export";
import { pasteAvailable } from "@/ribbon/clipboardTools";
import { pageFieldOptions } from "@/lib/pageFieldOptions";
import { arrangeCaps, canReorder, clipboardCaps, selectionCaps } from "@/lib/selectionCaps";
import { ZOOM_PRESETS, zoomOfPreset, zoomPresetOf } from "@/lib/zoomPresets";

export type MacCommand = {
  label: string;
  run: () => void;
  disabled?: boolean;
  checked?: boolean;
  accelerator?: string;
};
export type MacBranch = { label: string; children: (MacBranch | MacCommand | null)[] };
export type MacExtras = {
  importFile?: () => void;
  closeAll?: () => void;
  stepDocument?: (delta: -1 | 1) => void;
  save?: (as: boolean) => void;
  settings: () => void;
  table: () => void;
  help: (dialog: "keys" | "news") => void;
};

/** 系统菜单只描述编辑器已有的命令。空选和锁定规则与功能区共用。 */
export function macCommands(a: EditorActions, t: TFunction, extras: MacExtras) {
  const command = (key: string, run: () => void, enabled = true): MacCommand => ({
    label: t(key),
    run,
    disabled: !enabled,
  });
  const branch = (key: string, ...children: MacBranch["children"]): MacBranch => ({
    label: t(key),
    children,
  });
  const { scene } = a;
  const selection = selectionCaps(scene);
  const caps = arrangeCaps(selection);
  const clipboard = clipboardCaps(scene);
  const selected = selection.count > 0;
  const fields = (kind: "date" | "number") => {
    const model = pageFieldOptions(kind, scene, a.page, t);
    return branch(
      kind === "date" ? "ribbon.date" : "ribbon.pageNumber",
      ...model.branches.map((row) => ({ label: row.label, children: row.options })),
      null,
      model.remove,
    );
  };
  const reveal = (run: () => void) => () => {
    if (a.focusMode) a.setFocusMode(false);
    run();
  };
  const exportCommand = (format: (typeof PRIMARY_FORMATS | typeof MORE_FORMATS)[number]) =>
    command(
      format.label,
      reveal(() => a.openExport(format.kind)),
      canExport(format, scene),
    );
  const file = branch(
    "qat.file",
    command("qat.fileMenu.new", a.newDocument),
    command("qat.fileMenu.open", () => a.openDocument?.(), !!a.openDocument),
    command("qat.fileMenu.import", () => extras.importFile?.(), !!extras.importFile),
    { ...command("qat.fileMenu.closeDocument", a.closeDocument), accelerator: "CmdOrCtrl+W" },
    command("tabMenu.all", () => extras.closeAll?.(), !!extras.closeAll),
    null,
    command("qat.fileMenu.save", () => extras.save?.(false), !!extras.save),
    command("qat.fileMenu.saveAs", () => extras.save?.(true), !!extras.save),
    ...PRIMARY_FORMATS.map(exportCommand),
    branch("qat.fileMenu.exportMore", ...MORE_FORMATS.map(exportCommand)),
    command("qat.fileMenu.print", a.print),
    null,
    command("qat.fileMenu.options", extras.settings),
  );
  const canPaste = pasteAvailable(a);
  const edit = branch(
    "desktopMenu.edit",
    command("qat.undo", a.undo, !!scene?.doc.can_undo),
    command("qat.redo", a.redo, !!scene?.doc.can_redo),
    null,
    command("ribbon.cut", () => a.clipboard("cut"), clipboard.cut),
    command("ribbon.copy", () => a.clipboard("copy"), clipboard.copy),
    command("ribbon.paste", () => a.clipboard("paste"), canPaste),
    command("ribbon.clipboard.pasteSpecial", reveal(a.openPasteSpecial), canPaste),
    null,
    command("ribbon.selectByKind.all", a.selectAll),
    command("ribbon.selectByKind.title", reveal(a.openSelectByKind)),
    command("ribbon.find", reveal(a.openFindReplace)),
    null,
    branch(
      "ribbon.position",
      ...(["to_front", "to_back", "forward", "backward"] as const).map((order, i) =>
        command(
          "ribbon.menu." + ["toFront", "toBack", "forward", "backward"][i],
          () => a.arrange({ kind: "reorder", order }),
          caps.position && canReorder(scene, order),
        ),
      ),
    ),
    branch(
      "ribbon.group",
      command("ribbon.menu.group", () => a.arrange({ kind: "group" }), caps.group),
      command("ribbon.menu.ungroup", () => a.arrange({ kind: "ungroup" }), caps.grouped),
    ),
    command(
      caps.locked ? "ribbon.menu.unlock" : "ribbon.lock",
      () => a.arrange({ kind: caps.locked ? "unlock" : "lock" }),
      caps.lock,
    ),
  );
  const insert = branch(
    "tabs.insert",
    command("ribbon.blankPage", a.addPage),
    command(
      "ribbon.template",
      reveal(() => a.openMaterials("template")),
    ),
    command("ribbon.table", extras.table),
    command("ribbon.image", () => a.insertImage()),
    branch(
      "ribbon.chart",
      command(
        "insertMenu.chart",
        reveal(() => a.openMaterials("chart")),
      ),
      command(
        "insertMenu.echarts",
        reveal(() => a.openMaterials("echarts")),
      ),
    ),
    command("ribbon.timeline", reveal(a.openTimeline)),
    command(
      "ribbon.map",
      reveal(() => a.openMap()),
    ),
    command(
      "ribbon.formula",
      reveal(() => a.openFormula()),
    ),
    command("ribbon.vectorText", reveal(a.openVectorText)),
    null,
    command("ribbon.annotation", a.openNoteDialog, selected),
    command("ribbon.tooltip", a.openTooltipDialog, selected),
    command("ribbon.hyperlink", a.openLinkDialog, selected),
    command("ribbon.attachment", () => a.openAttachments(), selected),
    null,
    fields("number"),
    fields("date"),
  );
  const viewCheck = (option: ViewOption): MacCommand => ({
    label: t(option.labelKey),
    checked: option.checked(a),
    run: () => option.run(a),
  });
  const view = branch(
    "tabs.view",
    branch(
      "status.slideshow",
      command("ribbon.slideshowFromFirst", () => a.present("first")),
      command("ribbon.slideshowFromCurrent", () => a.present("current")),
    ),
    { ...command("status.focus", () => a.setFocusMode(!a.focusMode)), checked: a.focusMode },
    null,
    command("ribbon.fitWidth", a.fitWidth),
    command("ribbon.fitPage", a.fitPage),
    branch(
      "desktopMenu.scale",
      ...ZOOM_PRESETS.map((value) => ({
        label: value + "%",
        checked: zoomPresetOf(a.zoom) === value,
        run: () => a.setZoom(zoomOfPreset(value)),
      })),
      null,
      command("status.customZoom", a.openZoomDialog),
    ),
    null,
    command("studio.fitSelection", () => a.frameView("selection"), selected),
    command("studio.fitContent", () => a.frameView("content"), !!scene?.content_bounds),
    command("studio.previousView", () => a.frameView("previous"), a.canRestoreView),
    null,
    {
      ...command("ribbon.normalView", () => a.setView({ background: false })),
      checked: !a.view.background,
    },
    {
      ...command(
        "ribbon.backgroundView",
        reveal(() => showBackground(a)),
      ),
      checked: a.view.background,
    },
    { ...command("ribbon.pagePreview", reveal(a.togglePagePreview)), checked: a.pagePreview },
    branch(
      "ribbon.groups.display",
      ...displayOptions.map(viewCheck),
      null,
      command("ribbon.gridSettings.open", reveal(a.openGridSetup)),
      command("ribbon.layers", reveal(a.openLayers)),
    ),
    branch("ribbon.moreView", ...moreViewOptions.map(viewCheck), null,
      command("flowSettings.title", reveal(a.openFlowSettings))),
    null,
  );
  const help = branch(
    "helpMenu.title",
    command(
      "helpMenu.keys",
      reveal(() => extras.help("keys")),
    ),
    command(
      "helpMenu.news",
      reveal(() => extras.help("news")),
    ),
    command(
      "panel.guide",
      reveal(() => a.openPanel("guide")),
    ),
  );
  const window = branch(
    "desktopMenu.window",
    null,
    command("desktopMenu.previous", () => extras.stepDocument?.(-1), !!extras.stepDocument),
    command("desktopMenu.next", () => extras.stepDocument?.(1), !!extras.stepDocument),
  );
  const windowLabels = { minimize: t("app.windowMinimize"), zoom: t("status.zoom") };
  return { file, edit, insert, view, help, window, windowLabels };
}
