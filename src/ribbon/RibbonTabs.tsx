import { preferences } from "@/preferences";
import { SymbolBoolean } from "./SymbolBoolean";
import { SymbolPorts } from "./SymbolPorts";
import { NoteOptions } from "./NoteOptions";
import { PageFieldMenu } from "./PageFieldMenu";
import { PageSetupDialog } from "./PageSetupDialog";
import { ProjectContext } from "@/components/Projects";
import { TextSettingsDialog } from "./TextSettingsDialog";
import { allowsStyle, canSaveSymbol, canSmartShape, selectionCaps, symbolEditCaps } from "@/lib/selectionCaps";
import { DesignDefaults } from "./DesignDefaults";
import {AiContext,AI_TASKS,canOpenAiTask} from "@/components/LocalAi";
import {Bot,Workflow,ImagePlus,ScanSearch,BookOpen,Scissors,Eraser,WandSparkles,TextCursor,ScanText} from "lucide-react";
import { useContext,useRef,useState, type ComponentType, type ReactNode } from "react";
import { useTranslation } from "react-i18next";

import { Icon } from "@/components/icons/Icon";
import { moveGridFocus } from "@/components/SwatchGrid";
import { ViewGroups } from "./ViewGroups";
import { ThemeGallery } from "./ThemeGallery";
import documentColors from "@/lib/documentColors.json";
import { useEditorActions, type RibbonTabId } from "@/lib/editorActions";
import { ZOOM_PRESETS, zoomOfPreset, zoomPresetOf } from "@/lib/zoomPresets";
import { cn } from "@/lib/utils";

import { GridMenu } from "./GridSetup";
import { setGridBackground } from "./commandSearch";
import { PageSetupButtons } from "./PageSettings";
import { BigButton, RibbonGroup, SmallButton } from "./RibbonControls";
import {
  BigButtonTrigger,
  RibbonMenu,
  RibbonMenuHeading,
  RibbonMenuCheckItem,
  type RibbonMenuTriggerProps,
  RibbonMenuIconItem,
  RibbonMenuList,
  RibbonMenuSeparator,
  RibbonMenuSwatchGrid,
  useCloseRibbonMenu,
} from "./RibbonMenu";
import {
  ColorMenuButton,
  FontFamilyCombo,
  FontSizeCombo,
  LineSpacingMenu,
  ListStyleSplitButton,
  PathLabelMenu,
  TextAlignMenu,
  MAX_FONT_SIZE,
  useTextFormat,
} from "./fontGroup";
import { hideCaptureKey, nativeCapture } from "@/lib/screenCapture";
import { ShapeStatsMenu } from "./ShapeStatsMenu";
import { ArrangeGroup } from "./arrangeGroup";
import {
  BigSplitTrigger,
  BackgroundImageButton,
  BorderTitleButton,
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
  return <div className="flex items-center">{children}</div>;
}

function HomeTab() {
  const { t } = useTranslation();
  const actions = useEditorActions();
  const { scene, fonts, loadFonts } = actions;
  const b = (id: string) => t(`ribbon.${id}`);
  const g = (id: string) => t(`ribbon.groups.${id}`);
  const m = (id: string) => t(`ribbon.menu.${id}`);
  const textTrigger = useRef<HTMLButtonElement>(null);
  const [editingText, setEditingText] = useState<"font" | "paragraph" | null>(null);
  const caps = selectionCaps(scene);
  const hasSelection = caps.items.some((item) => allowsStyle(item, caps.count, "text"));
  const canFormat = hasSelection || (!!scene && !scene.selection?.ids.length);
  // 文字的当前值：字体 / 字号各自混合时留空，增减按第一项（它自己的文字样式，设了样式还没输入文字也给，
  // 都没有就显示新文字的默认值）；开关类按钮要对全部选中元素都成立才亮（混合态不亮），
  // 对齐方式要全部一致才标当前格
  const { style: textStyle, fontFamily, fontSize, mixedSize, every, align, vAlign, lineHeight, text } = useTextFormat();
  return (
    <>
      <ClipboardGroup />
      <RibbonGroup label={g("font")} launcher={{
        label: t("ribbon.typeset.title"),
        triggerRef: textTrigger,
        dialog: true,
        disabled: !canFormat,
        onClick: () => { loadFonts(); setEditingText("font"); },
      }}>
        <Stack className="home-fonts gap-2.5 pt-1">
          <Row>
            <FontFamilyCombo
              value={fontFamily}
              fonts={fonts}
              disabled={!canFormat}
              onOpen={loadFonts}
              onPick={(font_family) => text({ font_family })}
            />
            <FontSizeCombo value={mixedSize ? null : fontSize} disabled={!canFormat} onPick={(font_size) => text({ font_size })} />
            <SmallButton
              icon="fontUp"
              label={b("fontIncrease")}
              iconOnly
              disabled={!canFormat || fontSize >= MAX_FONT_SIZE}
              onClick={() => text({ font_size: Math.min(MAX_FONT_SIZE, fontSize + FONT_STEP) })}
            />
            <SmallButton
              icon="fontDown"
              label={b("fontDecrease")}
              iconOnly
              disabled={!canFormat || fontSize <= 1}
              onClick={() => text({ font_size: Math.max(1, fontSize - FONT_STEP) })}
            />
            {/* 文本对齐：水平 × 垂直十二格，一点同时定两个方向 */}
            <TextAlignMenu
              align={align}
              vAlign={vAlign}
              disabled={!canFormat}
              onMore={() => { loadFonts(); setEditingText("paragraph"); }}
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
              disabled={!canFormat}
              onClick={() => text({ bold: !every((item) => item.bold) })}
            />
            <SmallButton
              icon="italic"
              label={b("italic")}
              iconOnly
              active={every((item) => item.italic)}
              disabled={!canFormat}
              onClick={() => text({ italic: !every((item) => item.italic) })}
            />
            <SmallButton
              icon="underline"
              label={b("underline")}
              iconOnly
              active={every((item) => item.underline)}
              disabled={!canFormat}
              onClick={() => text({ underline: !every((item) => item.underline) })}
            />
            <SmallButton
              icon="strike"
              label={b("strike")}
              iconOnly
              active={every((item) => item.strike)}
              disabled={!canFormat}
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
            <PathLabelMenu label={b("textOnPath")} disabled={!hasSelection || caps.connectorCount !== caps.count} />
            <LineSpacingMenu
              value={lineHeight}
              disabled={!canFormat}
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
              disabled={!canFormat}
              onChange={(color) => text({ highlight: { color } })}
            />
            <ColorMenuButton
              label={b("fontColor")}
              look="bar"
              value={textStyle?.color ?? null}
              disabled={!canFormat}
              onChange={(color) => text({ color })}
            />
          </Row>
        </Stack>
      </RibbonGroup>
      {editingText && scene && canFormat && (
        <TextSettingsDialog
          initialPage={editingText}
          initial={textStyle ?? scene.text_defaults}
          fonts={fonts}
          onApply={text}
          onClose={() => { setEditingText(null); textTrigger.current?.focus(); }}
        />
      )}
      <ToolsGroup />
      <StyleGroup />
      <ArrangeGroup />
    </>
  );
}

/** 插入选项卡。分体按钮的主区执行默认命令，箭头只打开下拉。 */
function InsertTab() {
  const ai = useContext(AiContext);
  const { t } = useTranslation();
  const actions = useEditorActions();
  const b = (id: string) => t(`ribbon.${id}`);
  const g = (id: string) => t(`ribbon.groups.${id}`);
  const split = (id: string, onMain: () => void) => ({ onMain, arrowLabel: t("ribbon.moreOptionsNamed", {name: b(id)}) });
  /** 表格对话框开着没有：状态放在选项卡上，下拉浮层收起后对话框还在。 */
  const [tableDialog, setTableDialog] = useState(false);
  const insertTable = (rows: number, cols: number, header: boolean) =>
    actions.insertTable(rows, cols, header);
  // 超链接与注释作用于选中的元素：没有选中时禁用
  const hasSelection = (actions.scene?.selection?.ids.length ?? 0) > 0;
  const focus = selectionCaps(actions.scene).focus;
  return (
    <>
      <RibbonGroup label={g("page")}>
        <RibbonMenu icon="insertPage" label={b("blankPage")} trigger={BigSplitTrigger}
          triggerProps={split("blankPage", actions.addPage)}>
          <RibbonMenuIconItem icon="insertPage" label={b("blankPage")} onPick={actions.addPage} />
          <RibbonMenuIconItem icon="copy" label={t("insertMenu.duplicate")} disabled={!actions.scene}
            onPick={() => actions.scene && actions.page({kind:"duplicate",index:actions.scene.doc.active_page})} />
        </RibbonMenu>
      </RibbonGroup>
      <RibbonGroup label={g("table")}>
        {/* 表格：下拉是 8×8 网格选择器，底部「插入表格选项…」打完整对话框 */}
        <RibbonMenu icon="insertTable" label={b("table")} trigger={BigButtonTrigger}>
          <TablePicker onInsert={insertTable} onOpenOptions={() => setTableDialog(true)} />
        </RibbonMenu>
      </RibbonGroup>
      <RibbonGroup label={g("illustration")} className="compact-illustration">
        <BigButton icon="insertTemplate" label={b("template")} onClick={()=>actions.openMaterials("template")}/>
        {/* 图片：选一个本地文件（PNG / JPG / GIF / WebP / SVG）插到可视区正中 */}
        <RibbonMenu icon="insertImage" label={b("image")} trigger={BigSplitTrigger}
          triggerProps={split("image", () => actions.insertImage())}>
          <RibbonMenuIconItem icon="insertImage" label={t("rail.insertImage")} onPick={() => actions.insertImage()} />
          <RibbonMenuIconItem icon="insertTemplate" label={t("insertMenu.images")} onPick={() => actions.openMaterials("image")} />
          <RibbonMenuIconItem icon="railIcon" label={t("rail.icon")} onPick={() => actions.openMaterials("icon")} />
          <RibbonMenuIconItem icon="railSticker" label={t("insertMenu.clipArt")} onPick={() => actions.openMaterials("sticker")} />
          <RibbonMenuIconItem icon="sparkles" label={t("insertAi.generate")} onPick={() => ai.open("generate")} />
        </RibbonMenu>
        <RibbonMenu icon="insertChart" label={b("chart")} trigger={BigSplitTrigger}
          triggerProps={split("chart", () => actions.openMaterials("chart"))}>
          <RibbonMenuIconItem icon="insertChart" label={t("insertMenu.chart")} onPick={() => actions.openMaterials("chart")} />
          <RibbonMenuIconItem icon="chart" label={t("insertMenu.echarts")} onPick={() => actions.openMaterials("echarts")} />
        </RibbonMenu>
        <BigButton icon="insertTimeline" label={b("timeline")} onClick={actions.openTimeline} />
        <RibbonMenu icon="insertMap" label={b("map")} trigger={BigSplitTrigger} triggerProps={split("map", actions.openMap)}>
          <RibbonMenuIconItem icon="insertMap" label={b("map")} onPick={actions.openMap} />
          <RibbonMenuIconItem icon="insertShape" label={t(focus?.floor && actions.scene?.selection?.ids.length===1 ? focus.floor.wall_only?"floorPlan.editWall":"floorPlan.edit" : "floorPlan.insert")} onPick={actions.openFloor} />
        </RibbonMenu>
        <BigButton icon="insertMermaid" label={b("codeDiagram")} onClick={actions.openMermaid} />
      </RibbonGroup>
      <RibbonGroup label={g("parts")}>
        {/* 容器 / 形状：带下拉的大按钮，浮层是符号选择器（容器只列「标题栏与容器」分类） */}
        <RibbonMenu icon="insertContainer" label={b("container")} trigger={BigButtonTrigger}>
          <SymbolPicker category="frame" onPick={actions.insertSymbol} />
        </RibbonMenu>
        <RibbonMenu icon="insertShape" label={b("shapePart")} trigger={BigButtonTrigger}>
          <SymbolPicker onPick={actions.insertSymbol} />
        </RibbonMenu>
      </RibbonGroup>
      <RibbonGroup label={g("text")} className="compact-text">
        <BigButton icon="insertVector" label={b("vectorText")} onClick={actions.openVectorText} />
        <RibbonMenu icon="insertVertical" label={b("verticalText")} trigger={BigSplitTrigger}
          triggerProps={{...split("verticalText", actions.openVertical),active:actions.verticalTextActive}}>
          <RibbonMenuIconItem icon="insertVertical" label={b("verticalText")} onPick={actions.openVertical}/>
          <RibbonMenuIconItem icon="verticalText" label={t(actions.scene?.selection?.ids.some(id=>actions.scene?.items.some(item=>item.id===id && item.kind!=="image")) ? "vertical.direction" : "vertical.draw")} onPick={actions.toggleVerticalText}/>
        </RibbonMenu>
        <BigButton icon="formula" label={b("formula")} onClick={actions.openFormula} />
        <RibbonMenu
          icon="pageNumber"
          label={b("symbolFont")}
          trigger={BigButtonTrigger}
          triggerProps={{ keepFocus: true }}
        >
          <SymbolCharGrid onPick={actions.insertSymbolChar} />
        </RibbonMenu>
        <PageFieldMenu kind="number" />
        <PageFieldMenu kind="date" />
      </RibbonGroup>
      <RibbonGroup label={g("other")} className="compact-other">
        <RibbonMenu icon="hyperlink" label={b("hyperlink")} disabled={!hasSelection}
          trigger={BigSplitTrigger} triggerProps={split("hyperlink",actions.openLinkDialog)}>
          <RibbonMenuIconItem icon="hyperlink" label={b("hyperlink")} onPick={actions.openLinkDialog}/>
          <RibbonMenuIconItem icon="actionButton" label={t("link.mapping")} disabled={!focus?.link} onPick={actions.openLinkMapping}/>
        </RibbonMenu>
        <BigButton icon="attachment" label={b("attachment")} disabled={!hasSelection} onClick={() => actions.openAttachments()} />
        <RibbonMenu icon="insertNote" label={b("annotation")} disabled={!hasSelection}
          trigger={BigSplitTrigger} triggerProps={split("annotation",actions.openNoteDialog)}>
          <NoteOptions />
        </RibbonMenu>
        <BigButton icon="comment" label={b("comment")} active={actions.commentsOpen} onClick={actions.toggleComments} />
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
  const { scene, page } = actions;
  const b = (id: string) => t(`ribbon.${id}`);
  const g = (id: string) => t(`ribbon.groups.${id}`);
  const m = (id: string) => t(`ribbon.menu.${id}`);
  const background = scene?.page.background ?? null;
  return (
    <>
      <RibbonGroup>
        <ThemeGallery quick />
        <BigButton icon="theme" label={t("studio.tryTheme")} onClick={() => actions.openThemeStudio()}
          disabled={!actions.themes.length || !scene} />
      </RibbonGroup>
      <RibbonGroup label={g("beautify")}>
        <ThemeGallery />
        {/* 颜色作用于主题，连接线和文字默认值作用于之后的新对象。 */}
        <Stack className="design-defaults">
          <ThemeSchemeMenu />
          <DesignDefaults />
        </Stack>
      </RibbonGroup>
      <RibbonGroup label={g("background")} className="compact-background">
        {(["bgGrid", "bgSolid"] as const).map((mode) => (
          <BigButton
            key={mode}
            icon={mode}
            label={b(mode)}
            active={actions.view.grid === (mode === "bgGrid")}
            disabled={!scene}
            onClick={() => setGridBackground(actions, mode === "bgGrid")}
          />
        ))}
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
      <RibbonGroup label={g("pageSetup")} className="compact-pageSetup" launcher={{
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
        {checked && <Icon name="check" size={10} strokeWidth={3} className="text-primary-foreground" />}
      </span>
      <span className="whitespace-nowrap">{label}</span>
    </button>
  );
}

function ZoomTrigger({label, toggle, open}: RibbonMenuTriggerProps) {
  const { t } = useTranslation();
  return (
    <button type="button" title={label} aria-label={label} aria-expanded={open} aria-haspopup="menu"
      className={cn("flex h-6 items-center gap-1.5 rounded-sm px-1.5 hover:bg-menu-hover",open && "bg-menu-hover")}
      onClick={toggle}>
      <Icon name="zoomOut" size={18} />
      {t("ribbon.groups.zoom")}
      <Icon name="menuTriangle" size={9} className="-ml-1 text-tertiary" />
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
    fitPage,
    fitWidth,
    page,
    present,
    openCustomSlideshow,
    pageNav,
    setPageNav,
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
      <ViewGroups>
        <RibbonGroup label={g("slideshow")} launcher={{
          label: b("view.showSlides"),
          onClick: () => actions.openPanel("slides"),
        }}>
          <BigButton
            icon="viewFirst"
            label={b("slideshowFromFirst")}
            onClick={() => present("first")}
          />
          <BigButton
            icon="viewCurrent"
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
            icon="viewCustom"
            label={b("slideshowCustom")}
            onClick={openCustomSlideshow}
          />
        </RibbonGroup>
        <RibbonGroup label={g("view")}>
          <BigButton
            icon="viewNormal"
            label={b("normalView")}
            active={!view.background}
            onClick={() => setView({ background: false })}
          />
          {/* 背景视图：淡化页面内容，并把功能区带到「设计」——背景颜色与页面设置都在那里 */}
          <BigButton
            icon="viewBackground"
            label={b("backgroundView")}
            active={view.background}
            onClick={() => {
              setView({ background: true });
              selectRibbonTab("design");
            }}
          />
        </RibbonGroup>
        <RibbonGroup label={g("display")} launcher={{
          label: b("gridSettings.open"),
          dialog: true,
          onClick: actions.openGridSetup,
        }}>
          <GridMenu />
          <div className="view-checks grid grid-cols-4 content-start" onKeyDown={event => moveGridFocus(event, 4)}>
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
          </div>
        </RibbonGroup>
        <RibbonGroup label={g("zoom")}>
          <div className="view-zoom grid grid-cols-2" onKeyDown={event => {
            if (!(event.target as Element).closest('[role="menu"]') && !event.defaultPrevented) moveGridFocus(event, 2);
          }}>
            <RibbonMenu trigger={ZoomTrigger} label={b("zoomPresets")} popupClassName="view-zoom-list">
              <RibbonMenuList
                options={ZOOM_PRESETS.map((percent) => ({ value: percent, label: String(percent) + "%" }))}
                value={zoomPresetOf(zoom) ?? undefined}
                onPick={(percent) => setZoom(zoomOfPreset(percent))}
              />
              <RibbonMenuSeparator />
              <RibbonMenuIconItem label={t("status.customZoom")} icon="zoomIn" onPick={actions.openZoomDialog} />
              {scene?.selection && <RibbonMenuIconItem label={t("studio.fitSelection")} icon="zoomIn"
                onPick={() => actions.frameView("selection")} />}
              {scene?.content_bounds && <RibbonMenuIconItem label={t("studio.fitContent")} icon="viewPage"
                onPick={() => actions.frameView("content")} />}
              {actions.canRestoreView && <RibbonMenuIconItem label={t("studio.previousView")} icon="back"
                onPick={() => actions.frameView("previous")} />}
            </RibbonMenu>
            <SmallButton icon="viewPreview" label={b("pagePreview")} active={actions.pagePreview} onClick={actions.togglePagePreview} />
            <SmallButton icon="viewWidth" label={b("fitWidth")} onClick={fitWidth} />
            <SmallButton icon="viewPage" label={b("fitPage")} onClick={fitPage} />
          </div>
        </RibbonGroup>
        <RibbonGroup label={g("pageSetup")}>
          <PageSetupButtons />
        </RibbonGroup>
      </ViewGroups>
      <div className="view-more">
        <RibbonMenu label={b("moreView")} icon="more" align="end">
          <RibbonMenuCheckItem label={b("snap")} checked={view.snap} onPick={() => setView({ snap: !view.snap })} />
          <RibbonMenuCheckItem label={t("ribbon.tools.nestedPick")} checked={actions.nestedPick} onPick={() => actions.setNestedPick(!actions.nestedPick)} />
          <RibbonMenuCheckItem label={t("interaction.contains")} checked={!!view.containsOnly} onPick={()=>setView({containsOnly:!view.containsOnly})}/>
          <RibbonMenuCheckItem label={t("interaction.flow")} checked={!!view.highlightFlow} onPick={()=>setView({highlightFlow:!view.highlightFlow})}/>
          <RibbonMenuCheckItem label={t("interaction.all")} checked={!!view.fullFlow} onPick={()=>setView({fullFlow:!view.fullFlow,highlightFlow:true})}/>
          <RibbonMenuCheckItem label={t("interaction.play")} checked={!!view.animateFlow} onPick={()=>setView({animateFlow:!view.animateFlow,highlightFlow:true})}/>
          <RibbonMenuCheckItem label={b("canvasQuickTools")} checked={view.canvasQuickTools} onPick={() => setView({ canvasQuickTools: !view.canvasQuickTools })} />
          <RibbonMenuCheckItem label={b("pageNav")} checked={pageNav} onPick={() => setPageNav(!pageNav)} />
        </RibbonMenu>
        <CheckItem
          label={t("interaction.play")}
          checked={!!view.animateFlow}
          onToggle={() => setView({ animateFlow: !view.animateFlow, highlightFlow: true })}
        />
        {view.animateFlow && (
          <span role="status" className="hidden text-muted-foreground motion-reduce:block">
            {t("interaction.reducedFlow")}
          </span>
        )}
      </div>
    </>
  );
}

function SymbolToolIcon({ name }: { name: (typeof symbolTools)[number] }) {
  switch (name) {
    case "rectangle": return <Icon name="drawRectangle" size={18} />;
    case "rounded_rectangle": return <Icon name="drawRoundRect" size={18} />;
    case "ellipse": return <Icon name="drawEllipse" size={18} />;
    case "line": return (
      <svg width="20" height="20" viewBox="0 0 20 20" aria-hidden>
        <path d="M3 3 17 17" strokeLinecap="round" />
      </svg>
    );
    default: return <DrawingGlyph name={name} size={18} />;
  }
}

function SymbolsTab() {
  const { t } = useTranslation();
  const { tool, setTool, openLibraryDialog, newLibrary, toggleSymbolSheet, symbolSheetOpen, openPrecision, setDrawTool, drawTool, saveSelectionAsSymbol, openSmartShape, scene } = useEditorActions();
  const b = (id: string) => t(`ribbon.${id}`);
  const g = (id: string) => t(`ribbon.groups.${id}`);
  return (
    <>
      <RibbonGroup label={g("library")}>
        <Stack>
          <SmallButton iconSize={20} icon="newLibrary" label={b("newLibrary")} onClick={newLibrary} />
          {/* 预定义库 = 符号库目录对话框 */}
          <SmallButton iconSize={20}
            icon="predefinedLibrary"
            label={b("predefinedLibrary")}
            onClick={openLibraryDialog}
          />
        </Stack>
      </RibbonGroup>
      <RibbonGroup label={g("drawTools")} className="compact-drawTools">
        {/* 选择是切换按钮：按下态 = 当前就是选择工具 */}
        <BigButton iconSize={20}
          icon="select"
          label={b("select")}
          active={tool === "select"}
          onClick={() => setTool("select")}
        />
        {/* 钢笔 / 锚点需要可编辑路径 */}
        <BigButton iconSize={20} icon="penTool" label={b("penTool")} active={tool === "penTool"} onClick={() => setTool("penTool")} />
        <BigButton iconSize={20} icon="pencil" label={b("pencil")}
          active={tool === "draw" && drawTool === "pencil"} onClick={() => setDrawTool("pencil")} />
        <BigButton iconSize={20} icon="moveAnchor" label={b("moveAnchor")} active={tool === "moveAnchor"} onClick={() => setTool("moveAnchor")} />
        <BigButton iconSize={20} icon="addAnchor" label={b("addAnchor")} active={tool === "addAnchor"} onClick={() => setTool("addAnchor")} />
        <BigButton iconSize={20} icon="deleteAnchor" label={b("deleteAnchor")} active={tool === "deleteAnchor"} onClick={() => setTool("deleteAnchor")} />
        <BigButton iconSize={20} icon="convertAnchor" label={b("convertAnchor")} active={tool === "convertAnchor"} onClick={() => setTool("convertAnchor")} />
        <div className="ml-2 grid grid-cols-4 gap-x-1" data-symbol-tools="" onKeyDown={event => moveGridFocus(event, 4)}>
          {symbolTools.map(name => {
            const label = t(name === "line" ? "ribbon.tools.line" : "shape." + name);
            const selected = tool === "draw" && drawTool === name;
            return (
              <button type="button" key={name} title={label+" · "+t("precisionDraw.hint") +
                (name === "star5" || name === "spiral" || name === "pentagon" ? " · " + t("precisionDraw.canvasHint") : "")} aria-label={label}
                aria-pressed={selected} onClick={() => setDrawTool(name)}
                onDoubleClick={() => openPrecision(name)}
                onKeyDown={event=>{if(event.key==="Enter"){event.preventDefault();event.stopPropagation();openPrecision(name);}}}
                className={cn("flex h-7 w-8 items-center justify-center rounded-sm hover:bg-menu-hover", selected && "bg-accent")}>
                <SymbolToolIcon name={name} />
              </button>
            );
          })}
        </div>
      </RibbonGroup>
      <RibbonGroup label={g("boolean")} className="compact-boolean">
        <SymbolBoolean />
      </RibbonGroup>
      <RibbonGroup label={g("symbolEdit")} className="compact-symbolEdit">
        <RibbonMenu icon="textTool" label={b("textTool")} trigger={BigSplitTrigger}
          disabled={!symbolEditCaps(scene).text} description={t("symbolPorts.single")}
          triggerProps={{arrowLabel:t("ribbon.moreOptionsNamed",{name:b("textTool")}),
            active:["text","textFrame","shapeText","textAdjust"].includes(tool),
            onMain:()=>setTool(tool==="text"?"select":"text")}}>
          <RibbonMenuIconItem icon="textTool" label={t("symbolText.frame")} onPick={()=>setTool("textFrame")} />
          <RibbonMenuIconItem icon="vectorText" label={t("symbolText.shape")} onPick={()=>setTool("shapeText")} />
          <RibbonMenuIconItem icon="size" label={t("symbolText.adjust")} onPick={()=>setTool("textAdjust")} />
        </RibbonMenu>
        <SymbolPorts />
        <BigButton iconSize={20} icon="symbolData" label={b("symbolData")} active={!!symbolSheetOpen}
          onClick={toggleSymbolSheet} disabled={!symbolSheetOpen&&!canSaveSymbol(scene)} description={t("symbolSheet.choose")} />
        <BigButton iconSize={20} icon="smartShape"
          label={scene?.selection?.smart?.rule ? t("smart.edit") : b("smartShape")}
          description={t("smart.hint")} disabled={!canSmartShape(scene)} onClick={openSmartShape} />
      </RibbonGroup>
      <RibbonGroup label={g("save")}>
        <BigButton iconSize={20} icon="saveSymbol" label={b("saveSymbol")}
          disabled={!canSaveSymbol(scene)} onClick={() => saveSelectionAsSymbol()}
          description={t("library.saveSymbolHint")} />
      </RibbonGroup>
    </>
  );
}

function AdvancedTab() {
  const { t } = useTranslation();
  const { openFindReplace, openPanel, shapeDataOpen, openCapture, openSpelling } = useEditorActions();
  const [hide, setHide] = useState(()=>nativeCapture() && preferences.getItem(hideCaptureKey)==="true");
  const files = useContext(ProjectContext);
  const b = (id: string) => t(`ribbon.${id}`);
  const g = (id: string) => t(`ribbon.groups.${id}`);
  return (
    <>
      <RibbonGroup label={g("file")}>
        <BigButton icon="historyVersions" label={b("historyVersions")} disabled={!files} onClick={() => files?.manage(false)} />
        <BigButton icon="fileRecovery" label={b("fileRecovery")} disabled={!files} onClick={files?.recover} />
        <BigButton icon="fileEncrypt" label={b("fileEncrypt")} disabled={!files} onClick={files?.protect} />
      </RibbonGroup>
      <RibbonGroup label={g("proofread")}>
        <BigButton icon="spellCheck" label={b("spellCheck")} onClick={openSpelling} />
        <BigButton icon="find" label={b("find")} onClick={openFindReplace} />
      </RibbonGroup>
      <RibbonGroup label={g("other")}>
        <BigButton icon="dataShapes" label={b("dataShapes")} active={!!shapeDataOpen}
          onClick={()=>openPanel(shapeDataOpen?null:"properties")} />
        <ShapeStatsMenu />
        <RibbonMenu icon="screenshot" label={b("screenshot")} trigger={BigSplitTrigger}
          triggerProps={{arrowLabel:t("ribbon.moreOptionsNamed",{name:b("screenshot")}),onMain:()=>openCapture()}}>
          <RibbonMenuIconItem icon="screenshot" label={b("screenshot")} onPick={()=>openCapture()} />
          {nativeCapture() && <RibbonMenuCheckItem label={t("capture.hide")} checked={hide} onPick={()=>{
            setHide(!hide);
            preferences.setItem(hideCaptureKey,String(!hide));
          }} />}
          <RibbonMenuIconItem icon="insertImage" label={t("capture.fromFile")} onPick={()=>openCapture(true)} />
        </RibbonMenu>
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
 const disabled=!canOpenAiTask(task,item);
 return <button key={task} type="button" disabled={disabled} title={t(disabled?"ai.error.selection":`ai.scope.${task}`)} className="flex h-16 min-w-16 flex-col items-center justify-center gap-2 rounded-md px-2 text-xs hover:bg-accent disabled:text-disabled" onClick={()=>ai.open(task)}>
 <Glyph size={24} strokeWidth={1.6} className={disabled?"text-disabled":"text-primary"}/>{t(`ai.task.${task}`)}</button>;
 });
 return <><RibbonGroup label={t("ai.createGroup")}>{buttons.slice(0,5)}</RibbonGroup><RibbonGroup label={t("ai.tools")}>{buttons.slice(5)}
 <button type="button" className="flex h-16 min-w-16 flex-col items-center justify-center gap-2 rounded-md px-2 text-xs hover:bg-accent disabled:text-disabled" disabled={!scene?.items.length} onClick={openLayout}><Workflow size={24} className="text-primary"/>{t("autoLayout.tidy")}</button>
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
