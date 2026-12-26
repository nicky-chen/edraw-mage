import type { EditorActions, ViewSettings } from "./editorActions";

export interface ViewOption {
  id: string;
  labelKey: string;
  checked: (a: EditorActions) => boolean;
  run: (a: EditorActions) => void;
  keywords?: string[];
}

type Flag = {
  [K in keyof ViewSettings]-?: ViewSettings[K] extends boolean | undefined ? K : never;
}[keyof ViewSettings];

function flag(
  key: Flag,
  label = "ribbon." + key,
  id: string = key,
  keywords?: string[],
): ViewOption {
  return {
    id,
    labelKey: label,
    keywords,
    checked: (a) => !!a.view[key],
    run: (a) =>
      a.setView({
        [key]: !a.view[key],
        ...((key === "animateFlow" || key === "fullFlow") && !a.view[key]
          ? { highlightFlow: true }
          : {}),
      }),
  };
}

export const autoExpand: ViewOption = {
  id: "autoExpand",
  labelKey: "ribbon.autoExpand",
  checked: (a) => !!a.scene?.page.auto_expand,
  run: (a) => a.page({ kind: "set_auto_expand", enabled: !a.scene?.page.auto_expand }),
};

// 顺序对应功能区的两行四列，保持键盘导航、原生菜单与命令搜索一致。
export const displayOptions = [
  flag("ruler", "ribbon.showRuler", "showRuler"),
  flag("pageBreak"),
  flag("guides"),
  flag("margins"),
  flag("grid", "ribbon.gridlines", "gridlines"),
  autoExpand,
  flag("actionButton"),
  flag("quickLink"),
];

export const playFlow = flag("animateFlow", "interaction.play", "flow", [
  "播放流向",
  "引线",
  "flow animation",
  "动态流程",
  "流动",
]);

export const moreViewOptions: ViewOption[] = [
  flag("snap"),
  {
    id: "nestedPick",
    labelKey: "ribbon.tools.nestedPick",
    checked: (a) => a.nestedPick,
    run: (a) => a.setNestedPick(!a.nestedPick),
  },
  flag("containsOnly", "interaction.contains"),
  flag("highlightFlow", "interaction.flow"),
  flag("fullFlow", "interaction.all", "fullFlow", ["全路径", "上下游", "full flow"]),
  playFlow,
  flag("canvasQuickTools"),
  {
    id: "pageNav",
    labelKey: "ribbon.pageNav",
    checked: (a) => a.pageNav,
    run: (a) => a.setPageNav(!a.pageNav),
  },
];

export const inspectorOptions = [
  flag("grid", "interaction.grid"),
  flag("guides", "interaction.guides"),
  flag("snap", "interaction.snap"),
  flag("containsOnly", "interaction.contains"),
  flag("highlightFlow", "interaction.flow"),
  flag("fullFlow", "interaction.all"),
  playFlow,
];

export function showBackground(a: EditorActions) {
  a.setView({ background: true });
  a.selectRibbonTab("design");
}
