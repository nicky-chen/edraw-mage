import { PageSetupDialog } from "./PageSetupDialog";
import { ProjectContext } from "@/components/Projects";
import { TextSettingsDialog } from "./TextSettingsDialog";
import { canSaveSymbol, selectionCaps } from "@/lib/selectionCaps";
import { DesignDefaults } from "./DesignDefaults";
import {AiContext,AI_TASKS} from "@/components/LocalAi";
import {Bot,Workflow,ImagePlus,ScanSearch,BookOpen,Scissors,Eraser,WandSparkles,TextCursor,ScanText} from "lucide-react";
import { useContext,useRef,useState, type ComponentType, type ReactNode } from "react";
import { useTranslation } from "react-i18next";

import { Icon } from "@/components/icons/Icon";
import { ThemePreview } from "@/components/ThemePreview";
import documentColors from "@/lib/documentColors.json";
import { textStylePatch, useEditorActions, type RibbonTabId } from "@/lib/editorActions";
import { ZOOM_PRESETS, zoomOfPreset, zoomPresetOf } from "@/lib/zoomPresets";
import { cn } from "@/lib/utils";

import { nextThemeId, toggleGridAndMargins, toggleSolidBackground } from "./commandSearch";
import { PageSetupButtons } from "./PageSettings";
import { PlannedButton } from "./PlannedButton";
import { BigButton, Gallery, RibbonGroup, SmallButton } from "./RibbonControls";
import {
  BigButtonTrigger,
  RibbonMenu,
  RibbonMenuHeading,
  RibbonMenuIconItem,
  RibbonMenuList,
  RibbonMenuSwatchGrid,
  useCloseRibbonMenu,
} from "./RibbonMenu";
import {
  ColorMenuButton,
  FontFamilyCombo,
  FontSizeCombo,
  LineSpacingMenu,
  ListStyleSplitButton,
  PlaceholderButton,
  TextAlignMenu,
  TextOnPathGlyph,
  useTextFormat,
} from "./fontGroup";
import { ShapeStatsMenu } from "./ShapeStatsMenu";
import { ArrangeGroup } from "./arrangeGroup";
import {
  BackgroundImageButton,
  BorderTitleButton,
  GridBackgroundButton,
  WatermarkButton,
} from "./designGroup";
import { TableInsertDialog, TablePicker } from "./TablePicker";
import { ClipboardGroup, ToolsGroup, DrawingGlyph, symbolTools } from "./homeTools";
import { SymbolPicker } from "./SymbolPicker";
import { StyleGroup } from "./styleGroup";
import { ThemeSchemeMenu } from "./ThemeSchemeMenu";

/** 字号加减的步长（pt）。 */
const FONT_STEP = 2;
/** 功能区选项卡。 */
export type RibbonTab = RibbonTabId;

/** 选项卡行的顺序：开始 · 插入 · 设计 · 视图 · 符号 · 高级 · AI（带 HOT 角标）。 */
export const RIBBON_TAB_IDS: readonly RibbonTab[] = [
  "home",
  "insert",
  "design",
  "view",
  "symbols",
  "advanced",
  "ai",
];

/** 还没开放的选项卡（禁用 + 统一提示）。 */
export const DISABLED_TAB_IDS: readonly RibbonTab[] = [];

/** 竖排的按钮行容器。 */
function Stack({ children, className }: { children: ReactNode; className?: string }) {
  return <div className={cn("flex flex-col gap-0.5", className)}>{children}</div>;
}

function Row({ children }: { children: ReactNode }) {
  return <div className="flex items-center gap-0.5">{children}</div>;
}

function HomeTab() {
  const { t } = useTranslation();
  const actions = useEditorActions();
  const { scene, fonts, loadFonts } = actions;
  const b = (id: string) => t(`ribbon.${id}`);
  const g = (id: string) => t(`ribbon.groups.${id}`);
  const m = (id: string) => t(`ribbon.menu.${id}`);
  const textTrigger = useRef<HTMLButtonElement>(null);
  const [editingText, setEditingText] = useState(false);
  const caps = selectionCaps(scene);
  const hasSelection = caps.count > caps.imageCount;
  // 文字的当前值：字体 / 字号取第一个选中元素的（它自己的文字样式，设了样式还没输入文字也给，
  // 都没有就显示新文字的默认值）；开关类按钮要对全部选中元素都成立才亮（混合态不亮），
  // 对齐方式要全部一致才标当前格
  const { style: textStyle, fontFamily, fontSize, every, align, vAlign, lineHeight, text } = useTextFormat();
  return (
    <>
      <ClipboardGroup />
      <RibbonGroup label={g("font")} launcher={{
        label: t("ribbon.typeset.title"),
        triggerRef: textTrigger,
        dialog: true,
        disabled: !hasSelection,
        onClick: () => { loadFonts(); setEditingText(true); },
      }}>
        <Stack className="gap-2.5 pt-1">
          <Row>
            <FontFamilyCombo
              value={fontFamily}
              fonts={fonts}
              disabled={!hasSelection}
              onOpen={loadFonts}
              onPick={(font_family) => text({ font_family })}
            />
            <FontSizeCombo value={fontSize} disabled={!hasSelection} onPick={(font_size) => text({ font_size })} />
            <SmallButton
              icon="fontUp"
              label={b("fontIncrease")}
              iconOnly
              disabled={!hasSelection}
              onClick={() =>
                actions.setTextStyle(textStylePatch({ font_size: fontSize + FONT_STEP }))
              }
            />
            <SmallButton
              icon="fontDown"
              label={b("fontDecrease")}
              iconOnly
              disabled={!hasSelection || fontSize <= FONT_STEP}
              onClick={() =>
                actions.setTextStyle(
                  textStylePatch({ font_size: Math.max(FONT_STEP, fontSize - FONT_STEP) }),
                )
              }
            />
            {/* 文本对齐：水平 × 垂直九宫格，一点同时定两个方向 */}
            <TextAlignMenu
              align={align}
              vAlign={vAlign}
              disabled={!hasSelection}
              onPick={(align, v_align) => text({ align, v_align })}
            />
            {/* 开关类按钮：全部选中元素都开着才亮；点一下取反（混合态按一下全开，再按全关）。
                上标 / 下标 / 删除线作用于选中元素的整段文字（文字没有行内样式） */}
          </Row>
          <Row>
            <SmallButton
              icon="bold"
              label={b("bold")}
              iconOnly
              active={every((item) => item.bold)}
              disabled={!hasSelection}
              onClick={() => text({ bold: !every((item) => item.bold) })}
            />
            <SmallButton
              icon="italic"
              label={b("italic")}
              iconOnly
              active={every((item) => item.italic)}
              disabled={!hasSelection}
              onClick={() => text({ italic: !every((item) => item.italic) })}
            />
            <SmallButton
              icon="underline"
              label={b("underline")}
              iconOnly
              active={every((item) => item.underline)}
              disabled={!hasSelection}
              onClick={() => text({ underline: !every((item) => item.underline) })}
            />
            <SmallButton
              icon="strike"
              label={b("strike")}
              iconOnly
              active={every((item) => item.strike)}
              disabled={!hasSelection}
              onClick={() => text({ strike: !every((item) => item.strike) })}
            />
            <SmallButton
              icon="superscript"
              label={b("superscript")}
              iconOnly
              active={every((item) => item.script === "superscript")}
              disabled={!hasSelection}
              onClick={() =>
                text({
                  script: every((item) => item.script === "superscript") ? "none" : "superscript",
                })
              }
            />
            <SmallButton
              icon="subscript"
              label={b("subscript")}
              iconOnly
              active={every((item) => item.script === "subscript")}
              disabled={!hasSelection}
              onClick={() =>
                text({
                  script: every((item) => item.script === "subscript") ? "none" : "subscript",
                })
              }
            />
            {/* 文本在路径上：还没做（参考软件里也是禁用占位） */}
            <PlaceholderButton label={b("textOnPath")} icon={<TextOnPathGlyph />} />
            <LineSpacingMenu
              value={lineHeight}
              disabled={!hasSelection}
              onPick={(line_height) => text({ line_height })}
            />
            {/* 项目符号或编号：主体切换默认项目符号，箭头选样式 */}
            <ListStyleSplitButton style={textStyle} disabled={!hasSelection} onPick={text} />
            {/* 高光：柔和的荧光色系做主题颜色，原来的纯色做标准颜色；按钮底色是当前高光色 */}
            <ColorMenuButton
              label={b("highlight")}
              look="swatch"
              value={textStyle?.highlight ?? null}
              allowNone
              noneLabel={m("noHighlight")}
              themeColors={documentColors.highlight.theme}
              standardColors={documentColors.highlight.presets}
              disabled={!hasSelection}
              onChange={(color) => text({ highlight: { color } })}
            />
            <ColorMenuButton
              label={b("fontColor")}
              look="bar"
              value={textStyle?.color ?? null}
              disabled={!hasSelection}
              onChange={(color) => text({ color })}
            />
          </Row>
        </Stack>
      </RibbonGroup>
      {editingText && scene && hasSelection && (
        <TextSettingsDialog
          initial={textStyle ?? scene.text_defaults}
          fonts={fonts}
          onApply={text}
          onClose={() => { setEditingText(false); textTrigger.current?.focus(); }}
        />
      )}
      <ToolsGroup />
      <StyleGroup />
      <ArrangeGroup />
    </>
  );
}

/** 插入选项卡。模板、图表这一类没有对应元素的按钮禁用并带提示；表格由一组矩形单元格组成，
 *  入口是网格选择器 + 完整对话框。 */
function InsertTab() {
  const { t } = useTranslation();
  const actions = useEditorActions();
  const b = (id: string) => t(`ribbon.${id}`);
  const g = (id: string) => t(`ribbon.groups.${id}`);
  /** 表格对话框开着没有：状态放在选项卡上，下拉浮层收起后对话框还在。 */
  const [tableDialog, setTableDialog] = useState(false);
  const insertTable = (rows: number, cols: number, header: boolean) =>
    actions.insertTable(rows, cols, header);
  // 超链接与注释作用于选中的元素：没有选中时禁用
  const hasSelection = (actions.scene?.selection?.ids.length ?? 0) > 0;
  return (
    <>
      <RibbonGroup label={g("page")}>
        <BigButton icon="page" label={b("blankPage")} onClick={actions.addPage} />
      </RibbonGroup>
      <RibbonGroup label={g("table")}>
        {/* 表格：下拉是 8×8 网格选择器，底部「插入表格选项…」打完整对话框 */}
        <RibbonMenu icon="table" label={b("table")} trigger={BigButtonTrigger}>
          <TablePicker onInsert={insertTable} onOpenOptions={() => setTableDialog(true)} />
        </RibbonMenu>
      </RibbonGroup>
      <RibbonGroup label={g("illustration")}>
        <BigButton icon="template" label={b("template")} onClick={()=>actions.openMaterials("template")}/>
        {/* 图片：选一个本地文件（PNG / JPG / GIF / WebP / SVG）插到可视区正中 */}
        <BigButton icon="image" label={b("image")} onClick={() => actions.insertImage()} />
        <BigButton icon="chart" label={b("chart")} onClick={()=>actions.openMaterials("chart")}/>
        <PlannedButton icon="timeline" label={b("timeline")} />
        <PlannedButton icon="map" label={b("map")} />
        <BigButton icon="mermaid" label={b("codeDiagram")} onClick={actions.openMermaid} />
      </RibbonGroup>
      <RibbonGroup label={g("parts")}>
        {/* 容器 / 形状：带下拉的大按钮，浮层是符号选择器（容器只列「标题栏与容器」分类） */}
        <RibbonMenu icon="container" label={b("container")} trigger={BigButtonTrigger}>
          <SymbolPicker category="frame" onPick={actions.insertSymbol} />
        </RibbonMenu>
        <RibbonMenu icon="shapePart" label={b("shapePart")} trigger={BigButtonTrigger}>
          <SymbolPicker onPick={actions.insertSymbol} />
        </RibbonMenu>
      </RibbonGroup>
      <RibbonGroup label={g("text")}>
        <BigButton icon="vectorText" label={b("vectorText")} onClick={actions.insertText} />
        <PlannedButton icon="verticalText" label={b("verticalText")} />
        <PlannedButton icon="formula" label={b("formula")} />
        <RibbonMenu
          icon="symbolFont"
          label={b("symbolFont")}
          trigger={BigButtonTrigger}
          triggerProps={{ keepFocus: true }}
        >
          <SymbolCharGrid onPick={actions.insertSymbolChar} />
        </RibbonMenu>
        <PlannedButton icon="pageNumber" label={b("pageNumber")} />
        <PlannedButton icon="date" label={b("date")} />
      </RibbonGroup>
      <RibbonGroup label={g("other")}>
        <BigButton
          icon="hyperlink"
          label={b("hyperlink")}
          disabled={!hasSelection}
          onClick={actions.openLinkDialog}
        />
        <PlannedButton icon="attachment" label={b("attachment")} />
        <BigButton
          icon="comment"
          label={b("annotation")}
          disabled={!hasSelection}
          onClick={actions.openNoteDialog}
        />
        <PlannedButton icon="comment" label={b("comment")} />
        {/* 二维码：对话框里输入文字、本地画 SVG，再按图片插入 */}
        <BigButton icon="qr" label={b("qr")} onClick={() => actions.openQrCode()} />
      </RibbonGroup>
      {/* 表格对话框：行列数 1–20、表头开关；从网格选择器底部的「插入表格选项…」打开 */}
      <TableInsertDialog
        open={tableDialog}
        onClose={() => setTableDialog(false)}
        onInsert={(rows, cols, header) => {
          setTableDialog(false);
          insertTable(rows, cols, header);
        }}
      />
    </>
  );
}

/** 「字体符号」下拉里的字符分组：对勾与星号、箭头、数学符号、希腊字母（都是文本，不涉及素材）。 */
const SYMBOL_CHARS: readonly { group: string; chars: readonly string[] }[] = [
  { group: "marks", chars: ["✓", "✔", "✗", "✘", "★", "☆", "☐", "☑", "☒"] },
  { group: "arrows", chars: ["←", "→", "↑", "↓", "↔", "↕", "⇐", "⇒", "⇑", "⇓"] },
  { group: "math", chars: ["±", "×", "÷", "≠", "≤", "≥", "≈", "∞", "∑", "√", "∫", "∠"] },
  {
    group: "greek",
    chars: [
      "α",
      "β",
      "γ",
      "δ",
      "ε",
      "ζ",
      "η",
      "θ",
      "λ",
      "μ",
      "ξ",
      "π",
      "ρ",
      "σ",
      "φ",
      "ω",
      "Δ",
      "Θ",
      "Λ",
      "Σ",
      "Φ",
      "Ψ",
      "Ω",
    ],
  },
];

/** 「字体符号」浮层：常用特殊字符的网格，点一下插进正在编辑的文字（没在编辑就新建文本框）。 */
function SymbolCharGrid({ onPick }: { onPick: (char: string) => void }) {
  const { t } = useTranslation();
  const close = useCloseRibbonMenu();
  return (
    <div className="max-h-72 overflow-y-auto">
      {SYMBOL_CHARS.map(({ group, chars }) => (
        <div key={group} role="group" aria-label={t(`ribbon.symbols.${group}`)}>
          <RibbonMenuHeading>{t(`ribbon.symbols.${group}`)}</RibbonMenuHeading>
          <div className="grid grid-cols-10 gap-0.5 px-2 py-1">
            {chars.map((char) => (
              <button
                key={char}
                type="button"
                title={char}
                aria-label={char}
                // 按下时不抢焦点：正在编辑的文字框保得住焦点，字符才插得进光标处
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => {
                  onPick(char);
                  close();
                }}
                className="flex h-6 w-6 items-center justify-center rounded-sm text-sm text-foreground hover:bg-accent hover:text-primary"
              >
                {char}
              </button>
            ))}
          </div>
        </div>
      ))}
    </div>
  );
}

function DesignTab() {
  const [editingPage,setEditingPage] = useState(false);
  const pageTrigger=useRef<HTMLButtonElement>(null);
  const { t } = useTranslation();
  const actions = useEditorActions();
  const { scene, themes, theme, applyTheme, page } = actions;
  const b = (id: string) => t(`ribbon.${id}`);
  const g = (id: string) => t(`ribbon.groups.${id}`);
  const m = (id: string) => t(`ribbon.menu.${id}`);
  const background = scene?.page.background ?? null;
  return (
    <>
      <RibbonGroup>
        {/* 一键美化（确定性版本）：套用排在当前主题后面的下一套内置主题，循环着来 */}
        <BigButton
          icon="beautify"
          label={b("oneClickBeautify")}
          tall
          disabled={themes.length === 0}
          onClick={() => {
            const next = nextThemeId(themes, theme);
            if (next) applyTheme(next);
          }}
        />
      </RibbonGroup>
      {/* 主题画廊：点一下给当前页套用；示意小图按主题的配色上色 */}
      <RibbonGroup label={g("beautify")}>
        <Gallery prev={t("ribbon.themeGalleryPrev")} next={t("ribbon.themeGalleryNext")}>
          {themes.map((item) => {
            const label = t(`theme.${item.id}`);
            const active = item.id === theme;
            return (
              <button
                key={item.id}
                type="button"
                title={label}
                aria-label={label}
                aria-pressed={active}
                onClick={() => applyTheme(item.id)}
                className={cn(
                  "shrink-0 rounded-md p-0.5 hover:bg-secondary",
                  active && "bg-accent",
                )}
              >
                <ThemePreview theme={item} />
              </button>
            );
          })}
        </Gallery>
        {/* 颜色作用于主题，连接线和文字默认值作用于之后的新对象。 */}
        <Stack className="mr-1">
          <ThemeSchemeMenu />
          <DesignDefaults />
        </Stack>
      </RibbonGroup>
      <RibbonGroup label={g("background")}>
        {/* 网格背景是显示开关：按下态 = 当前开着网格线 */}
        <GridBackgroundButton />
        {/* 纯色背景是切换按钮：按下态 = 当前页有背景色 */}
        <BigButton
          icon="bgSolid"
          label={b("bgSolid")}
          active={background !== null}
          onClick={() => toggleSolidBackground(actions)}
        />
        <RibbonMenu
          icon="bgColor"
          label={b("bgColor")}
          trigger={BigButtonTrigger}
          items={[
            {
              label: m("noBackground"),
              active: background === null,
              onPick: () => page({ kind: "background", color: null }),
            },
          ]}
        >
          <RibbonMenuSwatchGrid
            colors={documentColors.palette}
            value={background}
            onPick={(color) => page({ kind: "background", color })}
          />
        </RibbonMenu>
        {/* 背景图片：选图 / 切换摆放方式 / 去掉 */}
        <BackgroundImageButton />
        {/* 边框和标题 / 水印是页面属性：切换 + 下拉（预置与选项对话框） */}
        <BorderTitleButton />
        <WatermarkButton />
      </RibbonGroup>
      <RibbonGroup label={g("pageSetup")} launcher={{
        label: g("pageSetup"),
        triggerRef: pageTrigger,
        dialog: true,
        disabled: !scene,
        onClick: () => setEditingPage(true),
      }}>
        <PageSetupButtons autoExpand extras />
      </RibbonGroup>
      {editingPage && scene && (
        <PageSetupDialog
          current={scene.page}
          onApply={page}
          onClose={() => { setEditingPage(false); pageTrigger.current?.focus(); }}
        />
      )}
    </>
  );
}

/** 「显示」组里的开关项。 */
function CheckItem({
  label,
  checked,
  onToggle,
}: {
  label: string;
  checked: boolean;
  onToggle: () => void;
}) {
  return (
    <button
      type="button"
      role="checkbox"
      aria-checked={checked}
      onClick={onToggle}
      className="flex h-6 items-center gap-1.5 rounded-md px-1.5 text-xs text-foreground hover:bg-secondary"
    >
      <span
        className={cn(
          "flex h-3.5 w-3.5 items-center justify-center rounded-sm border",
          checked
            ? "border-primary bg-primary text-primary-foreground"
            : "border-muted-foreground/50 bg-background",
        )}
      >
        {checked && <Icon name="check" size={10} strokeWidth={3} />}
      </span>
      <span className="whitespace-nowrap">{label}</span>
    </button>
  );
}

/**
 * 「网格和页边距」开关（「显示」组最左边）：按下态 = 网格线与页边距都开着，点一下两条线
 * 一起开 / 一起关，与右边的「网格线」「页边距」两个勾选项是同一份状态。
 * 图标在上、名字在下，与旁边三行勾选项等高。图标只在网格线关着时显示：图标位常驻，
 * 网格线开着时那里留空、名字不会跳上去。
 */
function GridMarginButton({
  grid,
  margins,
  onToggle,
}: {
  grid: boolean;
  margins: boolean;
  onToggle: () => void;
}) {
  const { t } = useTranslation();
  const label = t("ribbon.view.gridAndMargins");
  const on = grid && margins;
  return (
    <button
      type="button"
      title={label}
      aria-label={label}
      aria-pressed={on}
      onClick={onToggle}
      className={cn(
        "mr-2 flex h-20 min-w-12 flex-col items-center justify-between rounded-md px-1 pb-0.5 pt-1 text-xs leading-4",
        on ? "bg-accent text-primary hover:bg-accent" : "text-foreground hover:bg-secondary",
      )}
    >
      {/* 图标位常驻：按钮里只有这一个 svg，网格线开着时它不画 */}
      <span className="flex h-8 items-center justify-center">
        {!grid && <Icon name="gridAndMargin" size={32} />}
      </span>
      <span className="whitespace-nowrap">{label}</span>
    </button>
  );
}

function ViewTab() {
  const { t } = useTranslation();
  const actions = useEditorActions();
  const {
    scene,
    view,
    setView,
    selectRibbonTab,
    zoom,
    setZoom,
    zoomOut,
    fitPage,
    fitWidth,
    page,
    present,
    openCustomSlideshow,
    pageNav,
    setPageNav,
    openLayers,
    slideshows,
    presentSlideshow,
  } = useEditorActions();
  const b = (id: string) => t(`ribbon.${id}`);
  const g = (id: string) => t(`ribbon.groups.${id}`);
  const current = scene?.page;
  // 能直接放映的方案：至少还有一页在。页面全删光的方案只留在对话框里（等用户删），不出现在下拉里
  const playable = slideshows.filter((plan) => plan.pages.length > 0);
  return (
    <>
      <RibbonGroup label={g("slideshow")} launcher>
        <BigButton
          icon="slideshowFirst"
          label={b("slideshowFromFirst")}
          onClick={() => present("first")}
        />
        <BigButton
          icon="slideshowCurrent"
          label={b("slideshowFromCurrent")}
          onClick={() => present("current")}
        />
        {/* 保存过的自定义放映方案：有才出现这个下拉，选一套直接放映；一套都没存过时不出现 */}
        {playable.length > 0 && (
          <RibbonMenu
            icon="pagePreview"
            label={t("ribbon.view.slideshowPlans")}
            trigger={BigButtonTrigger}
          >
            {playable.map((plan) => (
              <RibbonMenuIconItem
                key={plan.id}
                label={plan.name}
                icon="slideshow"
                onPick={() => presentSlideshow(plan.pages)}
              />
            ))}
          </RibbonMenu>
        )}
        <BigButton
          icon="slideshowCustom"
          label={b("slideshowCustom")}
          onClick={openCustomSlideshow}
        />
      </RibbonGroup>
      <RibbonGroup label={g("view")}>
        <BigButton
          icon="normalView"
          label={b("normalView")}
          active={!view.background}
          onClick={() => setView({ background: false })}
        />
        {/* 背景视图：淡化页面内容，并把功能区带到「设计」——背景颜色与页面设置都在那里 */}
        <BigButton
          icon="backgroundView"
          label={b("backgroundView")}
          active={view.background}
          onClick={() => {
            setView({ background: true });
            selectRibbonTab("design");
          }}
        />
        {/* 图层：打开非模态的图层浮窗（显示 / 锁定每一层、挪顺序、把选中的元素归到某一层），画布照常可用 */}
        <BigButton icon="layers" label={b("layers")} onClick={openLayers} />
      </RibbonGroup>
      <RibbonGroup label={g("display")} launcher>
        {/* 网格和页边距：一个开关管两条线（图标只在网格线关着时显示），与右边的勾选项联动 */}
        <GridMarginButton
          grid={view.grid}
          margins={view.margins}
          onToggle={() => toggleGridAndMargins(actions)}
        />
        <div className="grid grid-cols-4 content-start gap-x-3 gap-y-1">
          <CheckItem
            label={b("showRuler")}
            checked={view.ruler}
            onToggle={() => setView({ ruler: !view.ruler })}
          />
          <CheckItem
            label={b("pageBreak")}
            checked={view.pageBreak}
            onToggle={() => setView({ pageBreak: !view.pageBreak })}
          />
          <CheckItem
            label={b("guides")}
            checked={view.guides}
            onToggle={() => setView({ guides: !view.guides })}
          />
          {/* 参考线只管画不画对齐线，粘附管吸不吸附：各管各的 */}
          <CheckItem
            label={b("snap")}
            checked={view.snap}
            onToggle={() => setView({ snap: !view.snap })}
          />
          <CheckItem
            label={b("margins")}
            checked={view.margins}
            onToggle={() => setView({ margins: !view.margins })}
          />
          <CheckItem
            label={b("gridlines")}
            checked={view.grid}
            onToggle={() => setView({ grid: !view.grid })}
          />
          {/* 自动扩展是页面属性（跟着文档走），不是显示开关 */}
          <CheckItem
            label={b("autoExpand")}
            checked={!!current?.auto_expand}
            onToggle={() => page({ kind: "set_auto_expand", enabled: !current?.auto_expand })}
          />
          <CheckItem
            label={b("actionButton")}
            checked={view.actionButton}
            onToggle={() => setView({ actionButton: !view.actionButton })}
          />
          <CheckItem
            label={b("quickLink")}
            checked={view.quickLink}
            onToggle={() => setView({ quickLink: !view.quickLink })}
          />
          <CheckItem
            label={t("ribbon.tools.nestedPick")}
            checked={actions.nestedPick}
            onToggle={() => actions.setNestedPick(!actions.nestedPick)}
          />
        </div>
      </RibbonGroup>
      <RibbonGroup label={g("zoom")}>
        <Stack>
          <Row>
            {/* 缩放是分裂按钮：主体缩小一步，箭头点是缩放预设（当前缩放高亮） */}
            <SmallButton icon="zoomOut" label={b("zoomOut")} onClick={zoomOut} />
            <RibbonMenu icon="caretDown" label={b("zoomPresets")} iconOnly>
              <RibbonMenuList
                options={ZOOM_PRESETS.map((percent) => ({ value: percent, label: `${percent}%` }))}
                value={zoomPresetOf(zoom) ?? undefined}
                onPick={(percent) => setZoom(zoomOfPreset(percent))}
              />
            </RibbonMenu>
            {/* 页面导航是开关：右下角的小窗里拖动来平移画布（与状态栏的开关是同一个状态） */}
            <SmallButton
              icon="pagePreview"
              label={b("pageNav")}
              active={pageNav}
              onClick={() => setPageNav(!pageNav)}
            />
          </Row>
          <Row>
            <SmallButton icon="fitWidth" label={b("fitWidth")} onClick={fitWidth} />
            <SmallButton icon="fitPage" label={b("fitPage")} onClick={fitPage} />
          </Row>
        </Stack>
      </RibbonGroup>
      <RibbonGroup label={g("pageSetup")}>
        <PageSetupButtons />
      </RibbonGroup>
    </>
  );
}

function SymbolsTab() {
  const { t } = useTranslation();
  const { tool, setTool, openLibraryDialog, setDrawTool, drawTool, saveSelectionAsSymbol, scene } = useEditorActions();
  const b = (id: string) => t(`ribbon.${id}`);
  const g = (id: string) => t(`ribbon.groups.${id}`);
  return (
    <>
      <RibbonGroup label={g("library")}>
        <Stack>
          {/* 新建库对应「我的库」，没实现 */}
          <PlannedButton
            icon="newLibrary"
            label={b("newLibrary")}
            variant="small"
            iconSize={16}
          />
          {/* 预定义库 = 符号库目录对话框 */}
          <SmallButton
            icon="predefinedLibrary"
            label={b("predefinedLibrary")}
            onClick={openLibraryDialog}
          />
        </Stack>
      </RibbonGroup>
      <RibbonGroup label={g("drawTools")}>
        {/* 选择是切换按钮：按下态 = 当前就是选择工具 */}
        <BigButton iconSize={20}
          icon="select"
          label={b("select")}
          active={tool === "select"}
          onClick={() => setTool("select")}
        />
        {/* 钢笔 / 锚点需要可编辑路径 */}
        <PlannedButton iconSize={20} icon="penTool" label={b("penTool")} />
        <BigButton iconSize={20} icon="pencil" label={b("pencil")}
          active={tool === "draw" && drawTool === "pencil"} onClick={() => setDrawTool("pencil")} />
        <PlannedButton iconSize={20} icon="moveAnchor" label={b("moveAnchor")} />
        <PlannedButton iconSize={20} icon="addAnchor" label={b("addAnchor")} />
        <PlannedButton iconSize={20} icon="deleteAnchor" label={b("deleteAnchor")} />
        <PlannedButton iconSize={20} icon="convertAnchor" label={b("convertAnchor")} />
        <div className="ml-2 grid grid-cols-4 gap-x-1" data-symbol-tools="">
          {symbolTools.map(name => {
            const label = t(name === "line" ? "ribbon.tools.line" : "shape." + name);
            const selected = tool === "draw" && drawTool === name;
            return (
              <button type="button" key={name} title={label} aria-label={label}
                aria-pressed={selected} onClick={() => setDrawTool(name)}
                className={cn("flex h-7 w-8 items-center justify-center rounded-sm hover:bg-menu-hover", selected && "bg-accent")}>
                <DrawingGlyph name={name} size={20} />
              </button>
            );
          })}
        </div>
      </RibbonGroup>
      <RibbonGroup label={g("boolean")}>
        {/* 布尔操作：引擎没有路径布尔运算 */}
        <div className="grid grid-cols-3 content-start gap-0.5">
          <PlannedButton icon="boolUnion" label={b("boolUnion")} variant="small" iconSize={18} />
          <PlannedButton
            icon="boolCombine"
            label={b("boolCombine")}
            variant="small"
            iconSize={18}
          />
          <PlannedButton icon="boolClip" label={b("boolClipTop")} variant="small" iconSize={18} />
          <PlannedButton icon="boolSplit" label={b("boolSplit")} variant="small" iconSize={18} />
          <PlannedButton
            icon="boolIntersect"
            label={b("boolIntersect")}
            variant="small"
            iconSize={18}
          />
          <PlannedButton
            icon="boolSubtract"
            label={b("boolClipBottom")}
            variant="small"
            iconSize={18}
          />
        </div>
      </RibbonGroup>
      <RibbonGroup label={g("symbolEdit")}>
        {/* 文本工具与「开始」里的「文本」同一个工具 */}
        <BigButton iconSize={20}
          icon="textTool"
          label={b("textTool")}
          active={tool === "text"}
          onClick={() => setTool("text")}
        />
        {/* 连接点工具：给图形加 / 拖 / 删自定义连接点（开着用，Esc 或再点一下退出） */}
        <BigButton iconSize={20}
          icon="portTool"
          label={b("portTool")}
          active={tool === "ports"}
          onClick={() => setTool(tool === "ports" ? "select" : "ports")}
        />
        <PlannedButton iconSize={20} icon="symbolData" label={b("symbolData")} />
        <PlannedButton iconSize={20} icon="smartShape" label={b("smartShape")} />
      </RibbonGroup>
      <RibbonGroup label={g("save")}>
        <BigButton iconSize={20} icon="saveSymbol" label={b("saveSymbol")}
          disabled={!canSaveSymbol(scene)} onClick={saveSelectionAsSymbol}
          description={t("library.saveSymbolHint")} />
      </RibbonGroup>
    </>
  );
}

function AdvancedTab() {
  const { t } = useTranslation();
  const { openFindReplace } = useEditorActions();
  const files = useContext(ProjectContext);
  const b = (id: string) => t(`ribbon.${id}`);
  const g = (id: string) => t(`ribbon.groups.${id}`);
  return (
    <>
      <RibbonGroup label={g("file")}>
        <BigButton icon="historyVersions" label={b("historyVersions")} disabled={!files} onClick={() => files?.manage(false)} />
        <BigButton icon="fileRecovery" label={b("fileRecovery")} disabled={!files} onClick={files?.recover} />
        <PlannedButton icon="fileEncrypt" label={b("fileEncrypt")} />
      </RibbonGroup>
      <RibbonGroup label={g("proofread")}>
        {/* 拼写检查需要词典 */}
        <PlannedButton icon="spellCheck" label={b("spellCheck")} />
        <BigButton icon="find" label={b("find")} onClick={openFindReplace} />
      </RibbonGroup>
      <RibbonGroup label={g("other")}>
        {/* 形状数据要给元素加属性表；截取屏幕需要图片元素与系统截屏 */}
        <PlannedButton icon="dataShapes" label={b("dataShapes")} />
        <ShapeStatsMenu />
        <PlannedButton icon="screenshot" label={b("screenshot")} />
      </RibbonGroup>
    </>
  );
}

/** 有功能区内容的选项卡。 */
const TASK_ICONS=[Bot,Workflow,ImagePlus,ScanSearch,BookOpen,Scissors,Eraser,WandSparkles,TextCursor,ScanText];
function AiTab(){
 const ai=useContext(AiContext);
 const {t}=useTranslation();
 const {scene,openLayout}=useEditorActions();
 const selected=scene?.selection?.ids;
 const item=selected?.length===1?scene?.items.find(el=>el.id===selected[0]):undefined;
 const buttons=AI_TASKS.map((task,index)=>{
 const Glyph=TASK_ICONS[index];
 const requiresImage=["ocr","erase","cutout","enhance"].includes(task);
 const disabled=requiresImage?item?.kind!=="image"||item.locked:task==="rewrite"&&(!item?.raw_text||item.locked||item.protection?.text);
 return <button key={task} type="button" disabled={disabled} title={t(disabled?"ai.error.selection":`ai.scope.${task}`)} className="flex h-16 min-w-16 flex-col items-center justify-center gap-2 rounded-md px-2 text-xs hover:bg-accent disabled:text-disabled" onClick={()=>ai.open(task)}>
 <Glyph size={24} strokeWidth={1.6} className={disabled?"text-disabled":"text-primary"}/>{t(`ai.task.${task}`)}</button>;
 });
 return <><RibbonGroup label={t("ai.createGroup")}>{buttons.slice(0,5)}</RibbonGroup><RibbonGroup label={t("ai.tools")}>{buttons.slice(5)}
 <button type="button" className="flex h-16 min-w-16 flex-col items-center justify-center gap-2 rounded-md px-2 text-xs hover:bg-accent disabled:text-disabled" disabled={!scene} onClick={openLayout}><Workflow size={24} className="text-primary"/>{t("autoLayout.tidy")}</button>
 </RibbonGroup></>;
}
export const RIBBON_TAB_CONTENT: Partial<Record<RibbonTabId, ComponentType>> = {
  home: HomeTab,
  insert: InsertTab,
  design: DesignTab,
  view: ViewTab,
  symbols: SymbolsTab,
  advanced: AdvancedTab,
  ai: AiTab,
};
