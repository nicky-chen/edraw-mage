import { fontAction, fontActions, textFormatFor } from "./fontGroup";
import { fontCaps, styleCaps, protectionSections, protectionTargets, protectionCheck, canProtect, someProtection, type CheckState } from "@/lib/selectionCaps";
import { autoExpand, displayOptions, moreViewOptions, showBackground, type ViewOption } from "@/lib/viewOptions";
import type { ContextType } from "react";
import type { ProjectContext } from "@/components/Projects";
import { booleanActions } from "./booleanActions";
import { textToolOptions, obstacleOption, chooseConnector, connectorTools, drawingTools, selectionKinds } from "./drawingTools";
import { brushState, pasteAvailable, toggleBrush } from "./clipboardTools";
import { arrangeCaps, clipboardCaps, selectionCaps, canBoolean, canSmartShape, canSaveSymbol, hasSelectableKind, symbolEditCaps } from "@/lib/selectionCaps";
import { ARRANGE_COMMANDS, canArrange, resolveArrangeCommand } from "@/lib/arrangeCommands";
import { shortcutLabel } from "@/lib/styleOptions";
import { EXPORT_FORMATS, PROJECT_FORMATS, canExport } from "@/lib/export";
import { useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import { recommendedLayout } from "@/lib/recommendedLayout";
import { splitByAvailability } from "@/lib/commandAvailability";
import { createRecentList } from "@/lib/recentList";
import { searchSymbols } from "@/lib/symbolDiscovery";
import { commandKeys, formatKeys, isMacPlatform } from "@/lib/shortcuts";
import { Icon } from "@/components/icons/Icon";
import type { EditorActions, RibbonTabId } from "@/lib/editorActions";
import type { ThemeSummary } from "@/lib/types/bindings/ThemeSummary";
import { cn } from "@/lib/utils";
import { LANGUAGES } from "@/i18n";

import { RibbonMenu, useCloseRibbonMenu, type RibbonMenuTriggerProps } from "./RibbonMenu";

/** 执行一条命令时能拿到的东西：编辑器动作，加上功能区自己的两个入口（设置、回首页）。 */
export interface CommandContext {
  actions: EditorActions;
  /** 打开「选项」设置对话框。 */
  openSettings: () => void;
  /** 回到首页（模板在首页）。 */
  goHome: () => void;
  files?: ContextType<typeof ProjectContext>;
}

/** 顶部搜索框里的一条命令：标识、所在选项卡、分组、文案键、关键词与执行函数。 */
export interface CommandEntry {
  id: string;
  tab: RibbonTabId;
  /** 分组的文案键：结果显示成「设计 · 背景」。 */
  groupKey: string;
  /** 入口自己的文案键。 */
  labelKey: string;
  /** 语言包里没有的额外说法。 */
  keywords?: string[];
  label?: string;
  available?: (actions: EditorActions, files?: CommandContext["files"]) => boolean;
  /** 现在为什么不可用（文案键）：只在 `available` 为假时问；没写的按通用说法。 */
  reason?: (actions: EditorActions, files?: CommandContext["files"]) => string;
  checked?: (actions: EditorActions) => CheckState;
  shortcut?: string;
  showShortcut?: (actions: EditorActions) => boolean;
  openControl?: boolean;
  /** 需要二次选择时由功能区打开原控件，其他命令直接执行。 */
  run?: (ctx: CommandContext) => void;
}

/**
 * 「一键美化」的确定性版本：套用排在当前主题后面的下一套内置主题（到头就回到第一套）；
 * 没套过主题（或当前主题不在目录里）时从第一套开始。
 */
export function nextThemeId(themes: ThemeSummary[], current: string | null): string | undefined {
  const index = themes.findIndex((item) => item.id === current);
  return themes[(index + 1) % themes.length]?.id;
}

/** 背景模式只决定是否显示网格，保留纸张颜色与图片。 */
export function setGridBackground(actions: EditorActions, grid: boolean) {
  if (actions.scene && actions.view.grid !== grid) actions.setView({ grid });
}

function viewSwitch(option: ViewOption, groupKey: string): CommandEntry {
  return {
    id: "view." + option.id, tab: "view", groupKey,
    labelKey: option.labelKey, checked: option.checked, keywords: option.keywords,
    run: ({ actions }) => option.run(actions),
  };
}

/** 命令表：功能区上每一个入口。关键词是三种界面语言里的叫法；要用户再选一步的入口是导航型。 */
const recentCommands = createRecentList("editor.recentCommands", 4);
const homeTool = { tab: "home", groupKey: "ribbon.groups.tools" } as const;
const COMMANDS: CommandEntry[] = [
  { id: "view.fitContent", tab: "view", groupKey: "ribbon.groups.zoom", labelKey: "studio.fitContent",
    available: a => !!a.scene?.content_bounds, reason: () => "qat.reasons.needPageItems", shortcut:"Shift+1", keywords:["全图","全部图形","zoom all"],
    run: ({actions})=>actions.frameView("content") },
  { id: "view.fitSelection", tab: "view", groupKey: "ribbon.groups.zoom", labelKey: "studio.fitSelection",
    available: a => !!a.scene?.selection, reason: () => "qat.reasons.needSelection", shortcut:"Shift+2", keywords:["聚焦","选中","zoom selection"],
    run: ({actions})=>actions.frameView("selection") },
  { id: "view.previous", tab: "view", groupKey: "ribbon.groups.zoom", labelKey: "studio.previousView",
    available: a => a.canRestoreView, reason: () => "qat.reasons.noPreviousView", run: ({actions})=>actions.frameView("previous") },
  { id:"view.focus",tab:"view",groupKey:"ribbon.groups.view",labelKey:"status.focus",
    keywords:["沉浸","专注绘图","zen mode"],run:({actions})=>actions.setFocusMode(true) },
  { id:"view.outline",tab:"view",groupKey:"ribbon.groups.view",labelKey:"studio.openOutline",
    available:a=>!!a.scene?.outline, reason: () => "qat.reasons.needPageItems",run:({actions})=>actions.openOutline() },
  { id:"view.style",tab:"home",groupKey:"ribbon.groups.arrange",labelKey:"studio.statusStyle",
    run:({actions})=>actions.openPanel("style") },
  { id:"home.editTimeline",tab:"home",groupKey:"ribbon.groups.arrange",labelKey:"timeline.edit",
    available:a=>!!a.scene?.selection?.timeline, reason: () => "qat.reasons.needSelection",run:({actions})=>actions.editTimeline() },
  // 开始
  {
    ...homeTool,
    id: "home.lasso",
    labelKey: "ribbon.tools.lasso",
    run: ({ actions }) => actions.setTool("lasso"),
  },
  {
    ...homeTool,
    id: "home.selectAll",
    shortcut: commandKeys("selectAll"),
    available: ({ scene }) => hasSelectableKind(scene), reason: () => "qat.reasons.needPageItems",
    labelKey: "ribbon.tools.selectAll",
    keywords: ["全选", "全選"],
    run: ({ actions }) => actions.selectAll(),
  },
  ...selectionKinds.map<CommandEntry>(([kind, labelKey]) => ({
    ...homeTool,
    id: "home.select." + kind,
    labelKey,
    available: ({ scene }) => hasSelectableKind(scene, kind), reason: () => "qat.reasons.needPageItems",
    run: ({ actions }) => actions.selectByKind([kind]),
  })),
  {
    ...homeTool,
    id: "home.byKind",
    labelKey: "ribbon.tools.byKind",
    keywords: ["按类型选择", "按類型選擇", "select by type"],
    run: ({ actions }) => actions.openSelectByKind(),
  },
  ...drawingTools.map<CommandEntry>((name) => ({
    ...homeTool,
    id: "home.draw." + name,
    labelKey: "ribbon.tools." + name,
    run: ({ actions }) => actions.setDrawTool(name),
  })),
  ...([...connectorTools, "freehand"] as const).map<CommandEntry>((kind) => ({
    ...homeTool,
    id: "home.connector." + kind,
    labelKey: kind === "orthogonal" ? "ribbon.lineTypes.orthogonal" : "ribbon.tools." + kind,
    run: ({ actions }) => chooseConnector(actions, kind),
  })),
  {
    ...homeTool,
    id: "home.ports",
    labelKey: "ribbon.portTool",
    run: ({ actions }) => actions.setTool("ports"),
  },
  {
    ...homeTool,
    id: "home.avoid",
    labelKey: "ribbon.tools.avoid",
    available: a => !obstacleOption(a).disabled,
    checked: a => obstacleOption(a).checked,
    run: ({ actions }) => obstacleOption(actions).toggle(),
  },
  ...(["noResize", "fitText", "shrinkText", "wrap"] as const).map<CommandEntry>(name => ({
    ...homeTool,
    id: "home.text." + name,
    labelKey: "ribbon.tools." + name,
    available: a => textToolOptions(a).hasText, reason: () => "qat.reasons.needText",
    checked: a => {
      const { wrap, autoFit } = textToolOptions(a);
      if (name === "wrap") return wrap;
      return autoFit === (name === "fitText" ? "resize_shape" : name === "shrinkText" ? "shrink_text" : "none");
    },
    run: ({ actions }) => {
      const { wrap, applyText } = textToolOptions(actions);
      applyText(name === "wrap" ? { wrap: wrap !== true } :
        { auto_fit: name === "fitText" ? "resize_shape" : name === "shrinkText" ? "shrink_text" : "none" });
    },
  })),
  {
    ...homeTool,
    id: "home.repeat",
    labelKey: "ribbon.tools.repeat",
    checked: (actions) => actions.repeatTool,
    run: ({ actions }) => actions.setRepeatTool(!actions.repeatTool),
  },
  {
    id: "home.select",
    tab: "home",
    groupKey: "ribbon.groups.tools",
    labelKey: "ribbon.select",
    run: ({ actions }) => actions.setTool("select"),
  },
  {
    id: "home.text",
    tab: "home",
    groupKey: "ribbon.groups.tools",
    labelKey: "ribbon.text",
    run: ({ actions }) => actions.setTool("text"),
  },
  {
    id: "home.connector",
    tab: "home",
    groupKey: "ribbon.groups.tools",
    labelKey: "ribbon.connector",
    run: ({ actions }) => actions.setTool("connector"),
  },
  ...(["cut", "copy", "paste"] as const).map<CommandEntry>((action) => ({
    id: "home." + action,
    tab: "home",
    groupKey: "ribbon.groups.clipboard",
    labelKey: `ribbon.${action}`,
    shortcut: commandKeys(action),
    available: (a) => action === "paste" ? pasteAvailable(a) : clipboardCaps(a.scene)[action],
    reason: () => action === "paste" ? "qat.reasons.clipboardEmpty" : "qat.reasons.needSelection",
    run: ({ actions }) => actions.clipboard(action),
  })),
  {
    id: "home.pasteSpecial",
    tab: "home",
    groupKey: "ribbon.groups.clipboard",
    labelKey: "ribbon.clipboard.pasteSpecial",
    shortcut: commandKeys("pasteSpecial"),
    available: pasteAvailable, reason: () => "qat.reasons.clipboardEmpty",
    run: ({ actions }) => actions.openPasteSpecial(),
  },
  {
    id: "home.formatPainter",
    tab: "home",
    groupKey: "ribbon.groups.clipboard",
    labelKey: "ribbon.formatPainter",
    available: (a) => brushState(a).available, reason: () => "qat.reasons.needSelection",
    checked: (a) => brushState(a).active,
    run: ({ actions }) => toggleBrush(actions),
  },
  ...fontActions.map<CommandEntry>(key => ({
    shortcut: formatKeys(key)?.label,
    id: "home." + key, tab: "home", groupKey: "ribbon.groups.font", labelKey: "ribbon." + key,
    available: a => {
      const { hasSelection, canFormat } = fontCaps(a.scene);
      if (key === "superscript" || key === "subscript") return hasSelection;
      if (key === "fontIncrease" || key === "fontDecrease")
        return canFormat && !fontAction(textFormatFor(a), key).atLimit;
      return canFormat;
    },
    checked: key === "fontIncrease" || key === "fontDecrease" ? undefined :
      a => !!fontAction(textFormatFor(a), key).active,
    run: ({ actions }) => fontAction(textFormatFor(actions), key).onClick(),
  })),
  ...["fontName", "fontSize", "textAlign", "lineSpacing", "textOnPath", "listStyle", "highlight", "fontColor"]
    .map<CommandEntry>(key => ({
      id: "home." + key, tab: "home", groupKey: "ribbon.groups.font", labelKey: "ribbon." + key,
      openControl: true,
      available: ({ scene }) => {
        const caps = fontCaps(scene);
        if (key === "textOnPath") return caps.pathLabel;
        return key === "listStyle" ? caps.hasSelection : caps.canFormat;
      },
    })),
  ...(["quickStyle", "fill", "line", "shadow"] as const).map<CommandEntry>(key => ({
    id: "home." + key, tab: "home", groupKey: "ribbon.groups.styles", labelKey: "ribbon." + key,
    openControl: true,
    available: ({ scene }) => key === "quickStyle" || styleCaps(selectionCaps(scene))[key], reason: () => "qat.reasons.needSelection",
  })),
  ...(["position", "flip", "rotate", "align", "size"] as const).map<CommandEntry>(key => ({
    id: "home." + key, tab: "home", groupKey: "ribbon.groups.arrange", labelKey: "ribbon." + key,
    openControl: true, available: ({ scene }) => arrangeCaps(selectionCaps(scene))[key], reason: () => "qat.reasons.needSelection",
  })),
  ...protectionSections.flatMap(([, aspects]) => aspects.map<CommandEntry>(aspect => ({
    id: "home.protect." + aspect,
    tab: "home",
    groupKey: "ribbon.protection.title",
    labelKey: "ribbon.protection." + aspect,
    available: a => canProtect(protectionTargets(a.scene), aspect), reason: () => "qat.reasons.needSelection",
    checked: a => protectionCheck(protectionTargets(a.scene), aspect),
    run: ({ actions }) => actions.arrange({
      kind: "set_protection", aspect, on: protectionCheck(protectionTargets(actions.scene), aspect) !== true,
    }),
  }))),
  {
    id: "home.clearProtection",
    tab: "home",
    groupKey: "ribbon.protection.title",
    labelKey: "ribbon.protection.clearAll",
    available: a => someProtection(protectionTargets(a.scene)), reason: () => "qat.reasons.needSelection",
    run: ({ actions }) => actions.arrange({ kind: "clear_protection" }),
  },
  ...ARRANGE_COMMANDS.map(({ label, shortcut, action }): CommandEntry => ({
    id: "home." + label,
    tab: "home",
    groupKey: "ribbon.groups.arrange",
    labelKey: "ribbon.menu." + label,
    shortcut: shortcut && shortcutLabel(shortcut, isMacPlatform()),
    showShortcut: shortcut === "toggleLock"
      ? ({ scene }) => selectionCaps(scene).allLocked === (action.kind === "unlock")
      : undefined,
    available: ({ scene }) => canArrange(scene, resolveArrangeCommand(scene, action)), reason: () => "qat.reasons.needSelection",
    run: ({ actions }) => actions.arrange(resolveArrangeCommand(actions.scene, action)),
  })),
  {
    id: "home.group",
    shortcut: commandKeys("group"),
    available: ({ scene }) => arrangeCaps(selectionCaps(scene)).group, reason: () => "qat.reasons.needSelection",
    tab: "home",
    groupKey: "ribbon.groups.arrange",
    labelKey: "ribbon.group",
    run: ({ actions }) => actions.arrange({ kind: "group" }),
  },
  {
    id: "home.ungroup",
    shortcut: commandKeys("ungroup"),
    available: ({ scene }) => arrangeCaps(selectionCaps(scene)).grouped, reason: () => "qat.reasons.needSelection",
    tab: "home",
    groupKey: "ribbon.groups.arrange",
    labelKey: "ribbon.menu.ungroup",
    run: ({ actions }) => actions.arrange({ kind: "ungroup" }),
  },
  {
    id: "home.replaceShape",
    openControl: true,
    available: ({ scene }) => arrangeCaps(selectionCaps(scene)).replaceShape, reason: () => "qat.reasons.needSelection",
    tab: "home",
    groupKey: "ribbon.groups.replace",
    labelKey: "ribbon.replaceShape",
  },
  {
    id: "home.layout",
    available: ({ scene }) => !!scene?.items.length, reason: () => "qat.reasons.needPageItems",
    tab: "home",
    groupKey: "ribbon.groups.arrange",
    labelKey: "autoLayout.title",
    run: ({ actions }) => actions.openLayout(),
  },
  {
    id: "home.spread",
    available: ({ scene }) => !!scene?.items.length, reason: () => "qat.reasons.needPageItems",
    tab: "home",
    groupKey: "ribbon.groups.arrange",
    labelKey: "autoLayout.spread",
    run: ({ actions }) => actions.arrange({ kind: "spread" }),
  },
  // 插入
  {
    id: "insert.formula",
    tab: "insert",
    groupKey: "ribbon.groups.text",
    labelKey: "ribbon.formula",
    keywords: ["LaTeX", "MathML"],
    run: ({ actions }) => actions.openFormula(),
  },
  {
    id: "insert.floor",
    tab: "insert",
    groupKey: "ribbon.groups.illustration",
    labelKey: "floorPlan.insert",
    keywords: ["墙体","門窗","门窗","面积","room","wall"],
    run: ({ actions }) => actions.openFloor(),
  },
  {
    id: "insert.map",
    tab: "insert",
    groupKey: "ribbon.groups.illustration",
    labelKey: "ribbon.map",
    run: ({ actions }) => actions.openMap(),
  },
  {
    id: "insert.timeline",
    tab: "insert",
    groupKey: "ribbon.groups.illustration",
    labelKey: "ribbon.timeline",
    run: ({ actions }) => actions.openTimeline(),
  },
  {
    id: "insert.icon",
    tab: "insert",
    groupKey: "ribbon.groups.illustration",
    labelKey: "rail.icon",
    run: ({ actions }) => actions.openMaterials("icon"),
  },
  {
    id: "insert.clipArt",
    tab: "insert",
    groupKey: "ribbon.groups.illustration",
    labelKey: "insertMenu.clipArt",
    keywords: ["贴纸", "貼紙", "stickers", "clipart"],
    run: ({ actions }) => actions.openMaterials("sticker"),
  },
  {
    id: "insert.chart",
    tab: "insert",
    groupKey: "ribbon.groups.illustration",
    labelKey: "ribbon.chart",
    run: ({ actions }) => actions.openMaterials("chart"),
  },
  {
    id: "insert.echarts",
    tab: "insert",
    groupKey: "ribbon.groups.illustration",
    labelKey: "insertMenu.echarts",
    run: ({ actions }) => actions.openMaterials("echarts"),
  },
  {
    id: "insert.mermaid",
    tab: "insert",
    groupKey: "ribbon.groups.illustration",
    labelKey: "ribbon.codeDiagram",
    run: ({ actions }) => actions.openMermaid(),
  },
  {
    id: "insert.qr",
    tab: "insert",
    groupKey: "ribbon.groups.other",
    labelKey: "ribbon.qr",
    run: ({ actions }) => actions.openQrCode(),
  },
  {
    id: "insert.picture",
    tab: "insert",
    groupKey: "ribbon.groups.illustration",
    labelKey: "ribbon.image",
    run: ({ actions }) => actions.insertImage(),
  },
  {
    id: "view.layers",
    tab: "view",
    groupKey: "ribbon.groups.display",
    labelKey: "ribbon.layers",
    run: ({ actions }) => actions.openLayers(),
  },
  {
    id: "insert.blankPage",
    tab: "insert",
    groupKey: "ribbon.groups.page",
    labelKey: "ribbon.blankPage",
    run: ({ actions }) => actions.addPage(),
  },
  {
    id: "insert.table", tab: "insert", groupKey: "ribbon.groups.table",
    labelKey: "ribbon.table", openControl: true,
  },
  {
    id: "insert.template", tab: "insert", groupKey: "ribbon.groups.illustration",
    labelKey: "ribbon.template", run: ({ actions }) => actions.openMaterials("template"),
  },
  ...["pageNumber", "date"].map<CommandEntry>(key => ({
    id: "insert." + key, tab: "insert", groupKey: "ribbon.groups.text",
    labelKey: "ribbon." + key, openControl: true,
  })),
  ...(["hyperlink", "attachment", "annotation", "tooltip"] as const).map<CommandEntry>(key => ({
    id: "insert." + key, tab: "insert", groupKey: "ribbon.groups.other",
    labelKey: "ribbon." + key,
    available: a => !!a.scene?.selection?.ids.length,
    reason: () => "qat.reasons.needSelection",
    run: ({ actions }) => {
      if (key === "hyperlink") actions.openLinkDialog();
      else if (key === "attachment") actions.openAttachments();
      else if (key === "tooltip") actions.openTooltipDialog();
      else actions.openNoteDialog();
    },
  })),
  {
    id: "insert.csvDiagram",
    tab: "insert",
    groupKey: "ribbon.groups.illustration",
    labelKey: "ribbon.csvDiagram",
    keywords: ["csv 转图", "csv to diagram", "表格轉圖"],
    run: ({ actions }) => actions.openCsvDiagram(),
  },
  {
    id: "insert.shape",
    openControl: true,
    tab: "insert",
    groupKey: "ribbon.groups.parts",
    labelKey: "ribbon.shapePart",
  },
  {
    id: "insert.container",
    openControl: true,
    tab: "insert",
    groupKey: "ribbon.groups.parts",
    labelKey: "ribbon.container",
  },
  {
    id: "insert.comments",
    tab: "insert",
    groupKey: "ribbon.groups.other",
    labelKey: "ribbon.comment",
    run: ({ actions }) => actions.toggleComments(),
  },
  {
    id: "insert.vertical",
    tab: "insert",
    groupKey: "ribbon.groups.text",
    labelKey: "ribbon.verticalText",
    run: ({ actions }) => actions.openVertical(),
  },
  {
    id: "insert.text",
    tab: "insert",
    groupKey: "ribbon.groups.text",
    labelKey: "ribbon.vectorText",
    run: ({ actions }) => actions.openVectorText(),
  },
  {
    id: "insert.symbolFont",
    openControl: true,
    tab: "insert",
    groupKey: "ribbon.groups.text",
    labelKey: "ribbon.symbolFont",
  },
  // 设计
  ...([
    ["beautify", ["color", "connectorStyle", "textStyle"]],
    ["background", ["bgImage", "borderTitle", "watermark"]],
    ["pageSetup", ["jumper", "unit"]],
  ] as const).flatMap(([group, keys]) => keys.map<CommandEntry>(key => ({
    id: "design." + key, tab: "design", groupKey: "ribbon.groups." + group,
    labelKey: "ribbon." + key, openControl: true,
    available: a => key === "color"
      ? !!a.themes.find(item => item.id === (a.theme ?? "default"))?.schemes.length
      : !!a.scene,
  }))),
  {
    id: "design.colors", tab: "design", groupKey: "ribbon.groups.beautify",
    labelKey: "replaceColors.title", available: a => !!a.scene?.items.length, reason: () => "qat.reasons.needPageItems",
    run: ({actions}) => actions.openColorReplacement(),
  },
  {
    id: "design.tidy", tab: "design", groupKey: "ribbon.groups.beautify",
    labelKey: "autoLayout.tidy", available: a => !!a.scene?.items.length, reason: () => "qat.reasons.needPageItems",
    run: ({actions}) => actions.arrange({kind:"auto_layout",plan:recommendedLayout(actions.scene?.doc.workspace)}),
  },
  {
    id: "design.beautify",
    tab: "design",
    groupKey: "ribbon.groups.beautify",
    labelKey: "ribbon.oneClickBeautify",
    // 一键美化换的是主题配色：搜「主题」也该找到它
    keywords: ["主题", "配色"],
    run: ({ actions }) => {
      const next = nextThemeId(actions.themes, actions.theme);
      if (next) actions.applyTheme(next);
    },
  },
  {
    id: "design.theme",
    openControl: true,
    available: a => !!a.themes.length,
    tab: "design",
    groupKey: "ribbon.groups.beautify",
    labelKey: "ribbon.theme",
  },
  {
    id: "design.tryTheme",
    tab: "design",
    groupKey: "ribbon.groups.beautify",
    labelKey: "studio.tryTheme",
    available: ({scene, themes}) => !!scene && themes.length > 0,
    keywords: ["试色", "試色", "配色预览", "配色預覽", "theme preview", "compare colors"],
    run: ({actions}) => actions.openThemeStudio(),
  },
  {
    id: "design.gridBackground",
    tab: "design",
    groupKey: "ribbon.groups.background",
    labelKey: "ribbon.bgGrid",
    run: ({ actions }) => setGridBackground(actions, true),
  },
  {
    id: "design.solidBackground",
    tab: "design",
    groupKey: "ribbon.groups.background",
    labelKey: "ribbon.bgSolid",
    run: ({ actions }) => setGridBackground(actions, false),
  },
  {
    id: "design.bgColor",
    openControl: true,
    tab: "design",
    groupKey: "ribbon.groups.background",
    labelKey: "ribbon.bgColor",
  },
  {
    id: "design.fitToDrawing",
    tab: "design",
    groupKey: "ribbon.groups.pageSetup",
    labelKey: "ribbon.fitToDrawing",
    run: ({ actions }) => actions.page({ kind: "fit_to_drawing" }),
  },
  {
    id: "design.autoExpand",
    tab: "design",
    groupKey: "ribbon.groups.pageSetup",
    labelKey: "ribbon.autoExpand",
    checked: autoExpand.checked,
    run: ({ actions }) => autoExpand.run(actions),
  },
  {
    id: "design.orientation",
    openControl: true,
    tab: "design",
    groupKey: "ribbon.groups.pageSetup",
    labelKey: "ribbon.orientation",
  },
  {
    id: "design.pageSize",
    openControl: true,
    tab: "design",
    groupKey: "ribbon.groups.pageSetup",
    labelKey: "ribbon.pageSize",
  },
  // 视图
  {
    id: "view.slideshowFirst",
    tab: "view",
    groupKey: "ribbon.groups.slideshow",
    labelKey: "ribbon.slideshowFromFirst",
    run: ({ actions }) => actions.present("first"),
  },
  {
    id: "view.slideshowCurrent",
    tab: "view",
    groupKey: "ribbon.groups.slideshow",
    labelKey: "ribbon.slideshowFromCurrent",
    run: ({ actions }) => actions.present("current"),
  },
  {
    id: "view.slideshowCustom",
    tab: "view",
    groupKey: "ribbon.groups.slideshow",
    labelKey: "ribbon.slideshowCustom",
    run: ({ actions }) => actions.openCustomSlideshow(),
  },
  {
    id: "view.normalView",
    tab: "view",
    groupKey: "ribbon.groups.view",
    labelKey: "ribbon.normalView",
    checked: a => !a.view.background,
    run: ({ actions }) => actions.setView({ background: false }),
  },
  {
    id: "view.backgroundView",
    tab: "view",
    groupKey: "ribbon.groups.view",
    labelKey: "ribbon.backgroundView",
    checked: a => a.view.background,
    run: ({ actions }) => showBackground(actions),
  },
  {
    id: "view.gridAndMargins",
    tab: "view",
    groupKey: "ribbon.groups.display",
    labelKey: "ribbon.view.gridAndMargins",
    run: ({ actions }) => actions.openGridSetup(),
  },
  ...displayOptions.filter(option => option !== autoExpand)
    .map(option => viewSwitch(option, "ribbon.groups.display")),
  ...moreViewOptions.map(option => viewSwitch(option, "ribbon.moreView")),
  {
    id: "view.flowSettings",
    tab: "view",
    groupKey: "ribbon.moreView",
    labelKey: "flowSettings.title",
    run: ({ actions }) => actions.openFlowSettings(),
  },
  {
    id: "view.customZoom",
    tab: "view",
    groupKey: "ribbon.groups.zoom",
    labelKey: "status.customZoom",
    run: ({ actions }) => actions.openZoomDialog(),
  },
  {
    id: "view.preview",
    tab: "view",
    groupKey: "ribbon.groups.zoom",
    labelKey: "ribbon.pagePreview",
    checked: a => a.pagePreview,
    run: ({ actions }) => actions.togglePagePreview(),
  },
  {
    id: "view.zoomIn",
    tab: "view",
    groupKey: "ribbon.groups.zoom",
    labelKey: "status.zoomIn",
    run: ({ actions }) => actions.zoomIn(),
  },
  {
    id: "view.zoomOut",
    tab: "view",
    groupKey: "ribbon.groups.zoom",
    labelKey: "ribbon.zoomOut",
    run: ({ actions }) => actions.zoomOut(),
  },
  {
    id: "view.fitWidth",
    tab: "view",
    groupKey: "ribbon.groups.zoom",
    labelKey: "ribbon.fitWidth",
    run: ({ actions }) => actions.fitWidth(),
  },
  {
    id: "view.fitPage",
    tab: "view",
    groupKey: "ribbon.groups.zoom",
    labelKey: "ribbon.fitPage",
    run: ({ actions }) => actions.fitPage(),
  },
  // 符号
  {
    id: "symbols.select",
    tab: "symbols",
    groupKey: "ribbon.groups.drawTools",
    labelKey: "ribbon.select",
    run: ({ actions }) => actions.setTool("select"),
  },
  ...(["penTool","moveAnchor","addAnchor","deleteAnchor","convertAnchor"] as const).map<CommandEntry>(tool=>({
    id:"symbols."+tool, tab:"symbols", groupKey:"ribbon.groups.drawTools",
    labelKey:"ribbon."+tool,run:({actions})=>actions.setTool(tool),
  })),
  ...booleanActions.map<CommandEntry>(([key,,operation])=>({
    id:"symbols."+key, tab:"symbols", groupKey:"ribbon.groups.boolean",
    keywords: operation === "clip_top" ? ["剪裁顶层", "裁剪上層"] :
      operation === "clip_bottom" ? ["裁剪下層"] : undefined,
    available: ({scene}) => canBoolean(scene), reason: () => "qat.reasons.needSelection",
    labelKey:"ribbon."+key,run:({actions})=>{
      if(canBoolean(actions.scene)) actions.arrange({kind:"boolean",operation});
    },
  })),
  {
    id: "symbols.textTool",
    tab: "symbols",
    groupKey: "ribbon.groups.symbolEdit",
    available: ({scene}) => symbolEditCaps(scene).text, reason: () => "qat.reasons.needText",
    labelKey: "ribbon.textTool",
    run: ({ actions }) => { if(symbolEditCaps(actions.scene).text) actions.setTool("text"); },
  },
  {
    id: "symbols.textFrame", tab: "symbols", groupKey:"ribbon.groups.symbolEdit",
    available: ({scene}) => symbolEditCaps(scene).text, reason: () => "qat.reasons.needText",
    labelKey:"symbolText.frame", run:({actions})=> { if(symbolEditCaps(actions.scene).text) actions.setTool("textFrame"); },
  },
  {
    id: "symbols.shapeText", tab: "symbols", groupKey:"ribbon.groups.symbolEdit",
    available: ({scene}) => symbolEditCaps(scene).text, reason: () => "qat.reasons.needText",
    labelKey:"symbolText.shape", run:({actions})=> { if(symbolEditCaps(actions.scene).text) actions.setTool("shapeText"); },
  },
  {
    id: "symbols.textAdjust", tab: "symbols", groupKey:"ribbon.groups.symbolEdit",
    available: ({scene}) => symbolEditCaps(scene).text, reason: () => "qat.reasons.needText",
    labelKey:"symbolText.adjust", run:({actions})=> { if(symbolEditCaps(actions.scene).text) actions.setTool("textAdjust"); },
  },
  {
    id:"symbols.symbolData",tab:"symbols",groupKey:"ribbon.groups.symbolEdit",
    available: (a) => a.symbolSheetOpen || canSaveSymbol(a.scene), reason: () => "qat.reasons.needSelection",
    labelKey:"ribbon.symbolData",run:({actions})=>{
      if(actions.symbolSheetOpen||canSaveSymbol(actions.scene))actions.toggleSymbolSheet();
    },
  },
  {
    id: "symbols.smartShape",
    tab: "symbols",
    groupKey: "ribbon.groups.symbolEdit",
    labelKey: "ribbon.smartShape",
    available: ({scene}) => canSmartShape(scene), reason: () => "qat.reasons.needSelection",
    keywords: ["编辑智能形状","編輯智慧圖形","edit smart shape"],
    run: ({actions}) => { if (canSmartShape(actions.scene)) actions.openSmartShape(); },
  },
  {
    id: "symbols.newLibrary",
    tab: "symbols",
    groupKey: "ribbon.groups.library",
    labelKey: "ribbon.newLibrary",
    run: ({ actions }) => actions.newLibrary(),
  },
  {
    id: "symbols.library",
    tab: "symbols",
    groupKey: "ribbon.groups.library",
    labelKey: "ribbon.predefinedLibrary",
    run: ({ actions }) => actions.openLibraryDialog(),
  },
  // 高级
  {
    id: "advanced.spellCheck",
    tab: "advanced",
    groupKey: "ribbon.groups.proofread",
    labelKey: "ribbon.spellCheck",
    run: ({actions}) => actions.openSpelling(),
  },
  {
    id: "advanced.historyVersions",
    tab: "advanced",
    groupKey: "ribbon.groups.file",
    labelKey: "ribbon.historyVersions",
    run: ({files}) => files?.manage(false),
  },
  {
    id: "advanced.fileRecovery",
    tab: "advanced",
    groupKey: "ribbon.groups.file",
    labelKey: "ribbon.fileRecovery",
    run: ({files}) => files?.recover(),
  },
  {
    id: "advanced.fileEncrypt",
    tab: "advanced",
    groupKey: "ribbon.groups.file",
    labelKey: "ribbon.fileEncrypt",
    run: ({files}) => files?.protect(),
  },
  {
    id: "advanced.find",
    tab: "advanced",
    groupKey: "ribbon.groups.proofread",
    labelKey: "ribbon.find",
    run: ({ actions }) => actions.openFindReplace(),
  },
  {
    id: "advanced.dataShapes",
    tab: "advanced",
    groupKey: "ribbon.groups.other",
    labelKey: "ribbon.dataShapes",
    run: ({ actions }) => actions.openPanel("properties"),
  },
  {
    id: "advanced.screenshot",
    tab: "advanced",
    groupKey: "ribbon.groups.other",
    labelKey: "ribbon.screenshot",
    run: ({ actions }) => actions.openCapture(),
  },
  {
    id: "advanced.shapeStats",
    openControl: true,
    tab: "advanced",
    groupKey: "ribbon.groups.other",
    labelKey: "ribbon.shapeStats",
  },
  // 文件弹层与右上入口：不在某个选项卡里，执行后功能区停在「开始」
  {
    id: "file.open",
    tab: "home",
    groupKey: "qat.file",
    labelKey: "qat.fileMenu.open",
    run: ({ actions }) => actions.openDocument?.(),
  },
  {
    id: "file.print",
    tab: "home",
    groupKey: "qat.file",
    labelKey: "qat.fileMenu.print",
    shortcut: commandKeys("print"),
    run: ({ actions }) => actions.print(),
  },
  ...PROJECT_FORMATS.map(({ kind, label, copy, extension }): CommandEntry => ({
    id: "file." + kind,
    tab: "home",
    groupKey: "qat.file",
    labelKey: label,
    keywords: [extension],
    available: (_, files) => !!files, reason: () => "qat.reasons.needProject",
    run: ({ files }) => files?.save(copy),
  })),
  ...EXPORT_FORMATS.map((format): CommandEntry => ({
    id: "file.export." + format.kind,
    tab: "home",
    groupKey: "qat.export",
    labelKey: format.label,
    keywords: [...format.extensions],
    available: ({ scene }) => canExport(format, scene),
    run: ({ actions }) => actions.openExport(format.kind),
  })),
  {
    id: "file.new",
    tab: "home",
    groupKey: "qat.file",
    labelKey: "qat.fileMenu.blankDrawing",
    run: ({ actions }) => actions.newDocument(),
  },
  {
    id: "file.templates",
    tab: "home",
    groupKey: "qat.file",
    labelKey: "qat.fileMenu.fromTemplate",
    run: ({ goHome }) => goHome(),
  },
  {
    id: "file.close",
    tab: "home",
    groupKey: "qat.file",
    labelKey: "qat.fileMenu.closeDocument",
    run: ({ actions }) => actions.closeDocument(),
  },
  {
    id: "file.settings",
    tab: "home",
    groupKey: "qat.file",
    labelKey: "qat.fileMenu.options",
    run: ({ openSettings }) => openSettings(),
  },
];

/** 只开放能直接执行的动作。需先打开功能区控件的命令不接受录制。 */
export const shortcutCommands = COMMANDS.filter((entry) => {
  if (!entry.run || entry.openControl) return false;
  const { id, groupKey } = entry;
  if (groupKey === "ribbon.groups.tools")
    return id !== "home.selectAll" && !id.startsWith("home.select.");
  if (groupKey === "ribbon.groups.font" || groupKey === "qat.export") return true;
  if (id.startsWith("symbols.")) return id !== "symbols.select" && id !== "symbols.textTool";
  if (id.startsWith("view.")) return true;
  if (id.startsWith("insert.")) return true;
  if (groupKey === "ribbon.groups.arrange")
    return !["home.group", "home.ungroup", "home.editTimeline"].includes(id);
  return ["advanced.spellCheck", "advanced.screenshot", "advanced.dataShapes", "advanced.find"].includes(id);
});

/** 搜索框触发的额外入参：当前输入、输入变化、回车与上下键。 */
interface SearchTriggerExtra {
  listId: string;
  activeId?: string;
  value: string;
  onChange: (value: string) => void;
  /** 回车：执行当前高亮的那条。 */
  onEnter: () => void;
  /** 上下键移动高亮：1 向下，-1 向上。 */
  onMove: (step: number) => void;
}

/**
 * 搜索框本身：有输入就点开浮层，清空就收起；已经有关键字时再聚焦也重新打开。
 * 回车执行前先收起浮层（收起只有菜单的触发器知道怎么做）；Esc 不在这里拦，浮层由菜单自己收起。
 */
function SearchTrigger({
  label,
  open,
  toggle,
  value,
  onChange,
  onEnter,
  onMove,
  listId,
  activeId,
}: RibbonMenuTriggerProps & SearchTriggerExtra) {
  const { t } = useTranslation();
  return (
    <div className="command-field flex h-6 w-full items-center gap-1.5 rounded-sm border border-border bg-background px-2 text-muted-foreground focus-within:border-primary focus-within:ring-2 focus-within:ring-primary/20">
      <Icon name="search" size={14} />
      <input
        type="search"
        data-command-search=""
        autoComplete="off"
        aria-keyshortcuts="Control+k Meta+k"
        title={t("studio.quickSearch") + " · " + (isMacPlatform() ? "⌘K" : "Ctrl+K")}
        aria-autocomplete="list"
        aria-controls={open ? listId : undefined}
        aria-activedescendant={open ? activeId : undefined}
        aria-label={label}
        placeholder={t("qat.searchPlaceholder")}
        value={value}
        onChange={(event) => {
          const next = event.currentTarget.value;
          onChange(next);
          if (!open) toggle();
        }}
        onFocus={() => { if (!open) toggle(); }}
        onClick={() => { if (!open) toggle(); }}
        onKeyDown={(event) => {
          if (event.nativeEvent.isComposing || event.keyCode === 229) {
            event.stopPropagation();
            return;
          }
          if (event.key === "ArrowDown" || event.key === "ArrowUp") {
            event.preventDefault();
            event.stopPropagation();
            if (!open) toggle();
            if (open || event.key === "ArrowUp") onMove(event.key === "ArrowDown" ? 1 : -1);
          } else if (event.key === "Enter") {
            // 输入框里的回车不能冒泡成「进入文字编辑」或激活别的控件
            event.preventDefault();
            event.stopPropagation();
            if (open && activeId) {
              toggle();
              onEnter();
            }
          } else if (event.key === "Escape") {
            event.preventDefault();
            event.stopPropagation();
            if (open) toggle();
            onChange("");
            // 有输入时保留光标，方便紧接着搜下一条。空搜索再退出到画布。
            if (!value) {
              document.querySelector<HTMLElement>("[data-canvas-viewport]")?.focus({ preventScroll: true });
            }
          }
        }}
        className="min-w-0 flex-1 bg-transparent text-xs text-foreground outline-none placeholder:text-tertiary"
      />
      {!value && <kbd aria-hidden className="command-keys text-xs">{isMacPlatform() ? "⌘K" : "Ctrl+K"}</kbd>}
    </div>
  );
}

/** 结果浮层：一行一条命令，右侧标它所在的选项卡与分组；点击执行。
 *  现在用不了的命令排在后面灰显、带原因、点不动（`blocked`）。 */
function CommandCheck({ state }: { state: CheckState }) {
  const { t } = useTranslation();
  return (
    <span role="img" className={cn("flex h-2 w-2 items-center rounded-full border border-current",
      state === true && "bg-primary")}
      aria-label={t(state === "mixed" ? "ribbon.style.mixedValues" : state ? "studio.enabled" : "studio.disabled")}>
      {state === "mixed" && <span className="h-px w-full bg-current" />}
    </span>
  );
}

function SearchResults({
  actions,
  suggested,
  listId,
  results,
  blocked,
  highlight,
  onHighlight,
  onPick,
}: {
  listId: string;
  actions: EditorActions;
  suggested: boolean;
  results: CommandEntry[];
  blocked: { entry: CommandEntry; reason: string }[];
  highlight: number;
  onHighlight: (index: number) => void;
  onPick: (entry: CommandEntry) => void;
}) {
  const { t } = useTranslation();
  const close = useCloseRibbonMenu();
  const list = useRef<HTMLDivElement>(null);
  const selected = results[highlight]?.id;
  useLayoutEffect(() => {
    if (selected) list.current?.querySelectorAll("button")[highlight]
      ?.scrollIntoView?.({ block: "nearest", inline: "nearest" });
  }, [selected, highlight]);
  return (
    <div
      id={listId}
      ref={list}
      role="listbox"
      aria-label={t("qat.searchPlaceholder")}
      className="command-list max-h-80 w-search-box overflow-y-auto"
    >
      {suggested && <div className="flex justify-between gap-3 border-b border-border px-2 pb-2 text-xs text-muted-foreground">
        <strong>{t("studio.suggested")}</strong><span>{t("studio.commandHint")}</span>
      </div>}
      {results.length === 0 && blocked.length === 0 && <div className="px-2 py-2 text-tertiary">{t("qat.searchNone")}</div>}
      {results.map((entry, index) => (
        <button
          key={entry.id}
          type="button"
          role="option"
          tabIndex={-1}
          id={listId + "-" + entry.id}
          onMouseDown={(e) => e.preventDefault()}
          aria-selected={index === highlight}
          onMouseMove={() => onHighlight(index)}
          onClick={(event) => {
            // 执行完不留焦点在结果上：下一次按键还是落在搜索框 / 画布
            event.currentTarget.blur();
            close();
            onPick(entry);
          }}
          className={cn(
            "flex w-full items-center gap-2 rounded-sm px-2 py-1 text-left",
            index === highlight ? "bg-accent text-primary" : "hover:bg-accent hover:text-primary",
          )}
        >
          <span className="min-w-0 flex-1 truncate py-1">{entry.label ?? t(entry.labelKey)}</span>
          {entry.checked && <CommandCheck state={entry.checked(actions)} />}
          {entry.shortcut && (entry.showShortcut?.(actions) ?? true) && <kbd className="text-muted-foreground">{entry.shortcut}</kbd>}
          <span className="shrink-0 text-muted-foreground">
            {[...new Set([t(`tabs.${entry.tab}`), t(entry.groupKey)])].join(" · ")}
          </span>
        </button>
      ))}
      {blocked.map(({ entry, reason }) => (
        <div
          key={entry.id}
          data-search-blocked={entry.id}
          aria-disabled="true"
          title={t(reason)}
          className="flex w-full cursor-default items-center gap-2 rounded-sm px-2 py-1 text-left text-disabled"
        >
          <span className="min-w-0 flex-1 truncate py-1">{entry.label ?? t(entry.labelKey)}</span>
          <span className="shrink-0">{t(reason)}</span>
        </div>
      ))}
    </div>
  );
}

/**
 * 功能区顶部的命令搜索：输入即在前端筛命令表（三种界面语言里的叫法都能搜到），
 * ↑ ↓ 移动高亮，回车 / 点击执行并切到它所在的选项卡，Esc 清空并收起。
 * 浮层复用功能区下拉菜单的（点外面收起、贴边回收）。
 */
export function CommandSearch({
  onNavigate,
  context,
}: {
  /** 执行前先切到命令所在的选项卡。 */
  onNavigate: (tab: RibbonTabId, menu?: string) => void;
  context: CommandContext;
}) {
  const { t, i18n } = useTranslation();
  const listId = useId();
  const [query, setQuery] = useState("");
  const [highlight, setHighlight] = useState(0);

  // 三语索引不随画布手势或搜索结果高亮重建。
  const index = useMemo(() => {
    const translations = (key: string) =>
      LANGUAGES.map((lng) => String(i18n.t(key, { lng })).toLowerCase());
    return COMMANDS.map((entry) => {
      const labels = translations(entry.labelKey);
      const texts = [
        ...labels,
        ...translations(entry.groupKey),
        ...translations("tabs." + entry.tab),
        ...(entry.keywords ?? []).map((word) => word.toLowerCase()),
      ];
      return { entry, labels, texts };
    });
  }, [i18n]);
  const matches = useMemo(() => {
    const words = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
    if (!words.length) return COMMANDS;
    const phrase = words.join(" ");
    const rank = (labels: string[]) => {
      if (labels.includes(phrase)) return 0;
      if (labels.some((label) => label.startsWith(phrase))) return 1;
      if (labels.some((label) => words.every((word) => label.includes(word)))) return 2;
      return 3;
    };
    return index
      .filter(({ texts }) => words.every((word) => texts.some((text) => text.includes(word))))
      .map(({ entry, labels }) => ({ entry, rank: rank(labels) }))
      .sort((a, b) => a.rank - b.rank)
      .map((item) => item.entry);
  }, [query, index]);
  const [recent, setRecent] = useState(recentCommands.read);
  const suggested = !query.trim();
  const library = useMemo(() => {
    if (!query.trim()) return false;
    return searchSymbols(context.actions.symbols, query.trim(),
      s => s.name ? [s.name] : LANGUAGES.map(lng => i18n.t(`shape.${s.id}`,{lng})), [],
      key => LANGUAGES.map(lng => i18n.t(key, {lng}))).length > 0;
  }, [query, context.actions.symbols, i18n]);
  // 搜索时用不了的命令不藏：排在可用项之后、灰显并说明原因（没写原因的给通用说法）。建议列表只列可用的。
  const blocked = useMemo(() => {
    if (suggested) return [];
    const reason = (entry: CommandEntry) =>
      entry.reason?.(context.actions, context.files) ?? "qat.reasons.unavailable";
    return splitByAvailability(
      matches,
      (entry) => !entry.available || entry.available(context.actions, context.files),
      reason,
    ).blocked;
  }, [matches, suggested, context.actions, context.files]);
  const results = useMemo(() => {
    const available = (entry: CommandEntry) => !entry.available || entry.available(context.actions, context.files);
    if (!suggested) {
      const entries = matches.filter(available);
      if (library) entries.push({ id:"symbols.results",tab:"symbols",groupKey:"ribbon.groups.library",
        labelKey:"library.search",label:t("studio.symbolResult",{query:query.trim()}),
        run:({actions})=>actions.searchLibrary(query.trim()) });
      return entries;
    }
    const choices = new Set(["home.editTimeline", "view.fitSelection", "view.previous", "view.outline",
      ...recent, "view.fitContent", "view.flow", "view.snap", "design.tryTheme", "view.focus", "symbols.library", "view.style"]);
    // 空搜索仅检查实际候选，避免每个手势帧都为未显示的分类命令遍历大图。
    return [...choices].flatMap(id => {
      const entry = matches.find(e => e.id === id);
      return entry && available(entry) ? [entry] : [];
    }).slice(0, 8);
  },[matches, suggested, recent, library, context.actions, context.files, query, t]);
  const current = Math.min(highlight, Math.max(results.length - 1, 0));

  const execute = (entry: CommandEntry) => {
    if (entry.available && !entry.available(context.actions, context.files)) return;
    setQuery("");
    setHighlight(0);
    if (entry.id !== "symbols.results" && !entry.id.startsWith("file.") && (entry.run || entry.openControl))
      setRecent(recentCommands.push(entry.id));
    document.querySelector<HTMLElement>("[data-canvas-viewport]")?.focus({preventScroll:true});
    onNavigate(entry.tab, entry.openControl ? entry.id : undefined);
    entry.run?.(context);
  };

  return (
    <RibbonMenu
      label={t("qat.searchPlaceholder")}
      trigger={SearchTrigger}
      keepTriggerFocus
      triggerProps={{
        listId,
        activeId: results[current] ? listId + "-" + results[current].id : undefined,
        value: query,
        onChange: (value: string) => {
          setQuery(value);
          setHighlight(0);
        },
        onEnter: () => {
          const entry = results[current];
          if (entry) execute(entry);
        },
        onMove: (step: number) => {
          if (results.length > 0) {
            setHighlight((index) => (index + step + results.length) % results.length);
          }
        },
      }}
    >
      <SearchResults
        actions={context.actions}
        suggested={suggested}
        listId={listId}
        results={results}
        blocked={blocked}
        highlight={current}
        onHighlight={setHighlight}
        onPick={execute}
      />
    </RibbonMenu>
  );
}
