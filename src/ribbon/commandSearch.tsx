import { useState } from "react";
import { useTranslation } from "react-i18next";

import { Icon } from "@/components/icons/Icon";
import documentColors from "@/lib/documentColors.json";
import type { EditorActions, RibbonTabId, ViewSettings } from "@/lib/editorActions";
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
  /** 执行；导航型命令（要用户再选一步的，如主题画廊）只切到所在选项卡，这里留空。 */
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

/** 自动扩展的开关：按页面的真实值翻转。 */
function toggleAutoExpand(actions: EditorActions) {
  const enabled = actions.scene?.page.auto_expand ?? false;
  actions.page({ kind: "set_auto_expand", enabled: !enabled });
}

/** 纯色背景的默认色：文档色板里的浅蓝（色值是文档数据，见 documentColors，不写在这里）。 */
const DEFAULT_BACKGROUND = documentColors.palette[5];

/** 纯色背景的开关：有背景色就清掉，没有就用默认色。 */
export function toggleSolidBackground(actions: EditorActions) {
  const current = actions.scene?.page.background ?? null;
  actions.page({ kind: "background", color: current ? null : DEFAULT_BACKGROUND });
}

/**
 * 「网格和页边距」开关（视图「显示」组）：网格线与页边距都开着就一起关，
 * 否则——只开了一条或都没开——一起开。与「网格线」「页边距」两个勾选项是同一份状态。
 */
export function toggleGridAndMargins(actions: EditorActions) {
  const on = !(actions.view.grid && actions.view.margins);
  actions.setView({ grid: on, margins: on });
}

/** 视图「显示」组里的开关：入口名的文案键后缀 → 显示设置里的字段名。 */
const VIEW_SWITCHES = [
  ["showRuler", "ruler"],
  ["pageBreak", "pageBreak"],
  ["guides", "guides"],
  ["snap", "snap"],
  ["margins", "margins"],
  ["gridlines", "grid"],
  ["actionButton", "actionButton"],
  ["quickLink", "quickLink"],
] as const;

/** 命令表：功能区上每一个入口。关键词是三种界面语言里的叫法；要用户再选一步的入口是导航型。 */
const COMMANDS: CommandEntry[] = [
  // 开始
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
  {
    id: "home.paste",
    tab: "home",
    groupKey: "ribbon.groups.font",
    labelKey: "ribbon.paste",
    run: ({ actions }) => actions.clipboard("paste"),
  },
  {
    id: "home.formatPainter",
    tab: "home",
    groupKey: "ribbon.groups.font",
    labelKey: "ribbon.formatPainter",
    run: ({ actions }) => actions.armFormatBrush(),
  },
  {
    id: "home.group",
    tab: "home",
    groupKey: "ribbon.groups.arrange",
    labelKey: "ribbon.group",
    run: ({ actions }) => actions.arrange({ kind: "group" }),
  },
  {
    id: "home.ungroup",
    tab: "home",
    groupKey: "ribbon.groups.arrange",
    labelKey: "ribbon.menu.ungroup",
    run: ({ actions }) => actions.arrange({ kind: "ungroup" }),
  },
  {
    id: "home.replaceShape",
    tab: "home",
    groupKey: "ribbon.groups.replace",
    labelKey: "ribbon.replaceShape",
  },
  // 插入
  {
    id: "insert.blankPage",
    tab: "insert",
    groupKey: "ribbon.groups.page",
    labelKey: "ribbon.blankPage",
    run: ({ actions }) => actions.addPage(),
  },
  {
    id: "insert.shape",
    tab: "insert",
    groupKey: "ribbon.groups.parts",
    labelKey: "ribbon.shapePart",
  },
  {
    id: "insert.container",
    tab: "insert",
    groupKey: "ribbon.groups.parts",
    labelKey: "ribbon.container",
  },
  {
    id: "insert.text",
    tab: "insert",
    groupKey: "ribbon.groups.text",
    labelKey: "ribbon.vectorText",
    run: ({ actions }) => actions.insertText(),
  },
  {
    id: "insert.symbolFont",
    tab: "insert",
    groupKey: "ribbon.groups.text",
    labelKey: "ribbon.symbolFont",
  },
  // 设计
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
    tab: "design",
    groupKey: "ribbon.groups.beautify",
    labelKey: "ribbon.theme",
  },
  {
    id: "design.solidBackground",
    tab: "design",
    groupKey: "ribbon.groups.background",
    labelKey: "ribbon.bgSolid",
    run: ({ actions }) => toggleSolidBackground(actions),
  },
  {
    id: "design.bgColor",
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
    run: ({ actions }) => toggleAutoExpand(actions),
  },
  {
    id: "design.orientation",
    tab: "design",
    groupKey: "ribbon.groups.pageSetup",
    labelKey: "ribbon.orientation",
  },
  {
    id: "design.pageSize",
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
    run: ({ actions }) => actions.setView({ background: false }),
  },
  {
    id: "view.backgroundView",
    tab: "view",
    groupKey: "ribbon.groups.view",
    labelKey: "ribbon.backgroundView",
    run: ({ actions }) => actions.setView({ background: true }),
  },
  {
    id: "view.gridAndMargins",
    tab: "view",
    groupKey: "ribbon.groups.display",
    labelKey: "ribbon.view.gridAndMargins",
    run: ({ actions }) => toggleGridAndMargins(actions),
  },
  ...VIEW_SWITCHES.map<CommandEntry>(([label, setting]) => ({
    id: `view.${label}`,
    tab: "view",
    groupKey: "ribbon.groups.display",
    labelKey: `ribbon.${label}`,
    run: ({ actions }) => {
      const patch: Partial<ViewSettings> = {};
      patch[setting] = !actions.view[setting];
      actions.setView(patch);
    },
  })),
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
  {
    id: "symbols.textTool",
    tab: "symbols",
    groupKey: "ribbon.groups.symbolEdit",
    labelKey: "ribbon.textTool",
    run: ({ actions }) => actions.setTool("text"),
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
    id: "advanced.find",
    tab: "advanced",
    groupKey: "ribbon.groups.proofread",
    labelKey: "ribbon.find",
    run: ({ actions }) => actions.openFindReplace(),
  },
  {
    id: "advanced.shapeStats",
    tab: "advanced",
    groupKey: "ribbon.groups.other",
    labelKey: "ribbon.shapeStats",
  },
  // 文件弹层与右上入口：不在某个选项卡里，执行后功能区停在「开始」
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

/** 搜索框触发的额外入参：当前输入、输入变化、回车与上下键。 */
interface SearchTriggerExtra {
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
}: RibbonMenuTriggerProps & SearchTriggerExtra) {
  const { t } = useTranslation();
  return (
    <div className="flex h-6 w-search-box items-center gap-1.5 rounded-sm border border-border bg-background px-2 text-tertiary">
      <Icon name="search" size={14} />
      <input
        type="search"
        aria-label={label}
        placeholder={t("qat.searchPlaceholder")}
        value={value}
        onChange={(event) => {
          const next = event.currentTarget.value;
          onChange(next);
          // 输入即筛：有关键字就展开结果，清空就收起
          if (next.trim() ? !open : open) toggle();
        }}
        onFocus={() => {
          if (value.trim() && !open) toggle();
        }}
        onKeyDown={(event) => {
          if (event.key === "ArrowDown" || event.key === "ArrowUp") {
            event.preventDefault();
            onMove(event.key === "ArrowDown" ? 1 : -1);
          } else if (event.key === "Enter") {
            // 输入框里的回车不能冒泡成「进入文字编辑」或激活别的控件
            event.preventDefault();
            event.stopPropagation();
            if (open) toggle();
            onEnter();
          } else if (event.key === "Escape") {
            // Esc：清空输入。这里不拦事件——浮层由菜单自己的 Esc 处理收起
            onChange("");
          }
        }}
        className="min-w-0 flex-1 bg-transparent text-xs text-foreground outline-none placeholder:text-tertiary"
      />
    </div>
  );
}

/** 结果浮层：一行一条命令，右侧标它所在的选项卡与分组；点击执行。 */
function SearchResults({
  results,
  highlight,
  onHighlight,
  onPick,
}: {
  results: CommandEntry[];
  highlight: number;
  onHighlight: (index: number) => void;
  onPick: (entry: CommandEntry) => void;
}) {
  const { t } = useTranslation();
  const close = useCloseRibbonMenu();
  return (
    <div
      role="listbox"
      aria-label={t("qat.searchPlaceholder")}
      className="max-h-72 w-search-box overflow-y-auto"
    >
      {results.length === 0 && <div className="px-2 py-2 text-tertiary">{t("qat.searchNone")}</div>}
      {results.map((entry, index) => (
        <button
          key={entry.id}
          type="button"
          role="option"
          aria-selected={index === highlight}
          onMouseEnter={() => onHighlight(index)}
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
          <span className="flex-1 truncate">{t(entry.labelKey)}</span>
          <span className="shrink-0 text-tertiary">
            {t(`tabs.${entry.tab}`)} · {t(entry.groupKey)}
          </span>
        </button>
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
  onNavigate: (tab: RibbonTabId) => void;
  context: CommandContext;
}) {
  const { t, i18n } = useTranslation();
  const [query, setQuery] = useState("");
  const [highlight, setHighlight] = useState(0);

  // 每条命令能被搜到的文本：三种语言里的入口名、分组名、选项卡名（几十条命令，现算即可）
  const say = (key: string, lng: string) => String(i18n.t(key, { lng }));
  const searchable = new Map(
    COMMANDS.map((entry) => [
      entry.id,
      LANGUAGES.flatMap((lng) => [
        say(entry.labelKey, lng),
        say(entry.groupKey, lng),
        say(`tabs.${entry.tab}`, lng),
        ...(entry.keywords ?? []),
      ]).map((word) => word.toLowerCase()),
    ]),
  );

  const words = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  // 命中越靠前越相关：入口名以关键字开头 > 入口名里包含 > 只在分组 / 别名里出现
  const rank = (entry: CommandEntry) => {
    const label = t(entry.labelKey).toLowerCase();
    if (words.every((word) => label.startsWith(word))) return 0;
    if (words.every((word) => label.includes(word))) return 1;
    return 2;
  };
  const results =
    words.length === 0
      ? []
      : COMMANDS.filter((entry) => {
          const texts = searchable.get(entry.id) ?? [];
          return words.every((word) => texts.some((text) => text.includes(word)));
        })
          .map((entry) => ({ entry, rank: rank(entry) }))
          .sort((a, b) => a.rank - b.rank)
          .map((item) => item.entry);
  const current = Math.min(highlight, Math.max(results.length - 1, 0));

  const execute = (entry: CommandEntry) => {
    setQuery("");
    onNavigate(entry.tab);
    entry.run?.(context);
  };

  return (
    <RibbonMenu
      label={t("qat.searchPlaceholder")}
      trigger={SearchTrigger}
      triggerProps={{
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
        results={results}
        highlight={current}
        onHighlight={setHighlight}
        onPick={execute}
      />
    </RibbonMenu>
  );
}
