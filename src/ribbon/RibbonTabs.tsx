import type { ComponentType, ReactNode } from "react";
import { useTranslation } from "react-i18next";

import type { Alignment } from "@/lib/types/bindings/Alignment";
import type { DashStyle } from "@/lib/types/bindings/DashStyle";
import type { DistributeAxis } from "@/lib/types/bindings/DistributeAxis";
import type { Reorder } from "@/lib/types/bindings/Reorder";
import type { ShadowPatch } from "@/lib/types/bindings/ShadowPatch";
import { Icon, type IconName } from "@/components/icons/Icon";
import { ShadowChoices } from "@/components/ShadowChoices";
import { ThemePreview } from "@/components/ThemePreview";
import { NumberField } from "@/components/ui/NumberField";
import documentColors from "@/lib/documentColors.json";
import {
  strokePatch,
  styleChange,
  textStylePatch,
  useEditorActions,
  type RibbonTabId,
} from "@/lib/editorActions";
import { ZOOM_PRESETS, zoomOfPreset, zoomPresetOf } from "@/lib/zoomPresets";
import { splitSymbolId } from "@/lib/symbolNames";
import { cn } from "@/lib/utils";

import { nextThemeId, toggleSolidBackground } from "./commandSearch";
import { PageSetupButtons } from "./PageSettings";
import { PlannedButton } from "./PlannedButton";
import { BigButton, Gallery, MediumButton, RibbonGroup, SmallButton } from "./RibbonControls";
import {
  BigButtonTrigger,
  MediumButtonTrigger,
  RibbonCombo,
  RibbonMenu,
  RibbonMenuChoices,
  RibbonMenuHeading,
  RibbonMenuList,
  RibbonMenuSwatches,
  RibbonMenuSwatchGrid,
  useCloseRibbonMenu,
} from "./RibbonMenu";
import {
  ColorMenuButton,
  FontFamilyCombo,
  LineSpacingMenu,
  ListStyleSplitButton,
  PlaceholderButton,
  TextAlignMenu,
  TextOnPathGlyph,
  useTextFormat,
} from "./fontGroup";
import { ShapeStatsMenu } from "./ShapeStatsMenu";
import { SymbolPicker } from "./SymbolPicker";

/** 线宽档位（pt）与线型档位：菜单里的可选项。 */
const LINE_WIDTHS = [1, 2, 3, 4];
const LINE_DASHES: Array<{ value: DashStyle; id: string }> = [
  { value: "solid", id: "dashSolid" },
  { value: "dash", id: "dashDashed" },
  { value: "dot", id: "dashDotted" },
  { value: "dash_dot", id: "dashDashDot" },
];
/** 字号加减的步长（pt）。 */
const FONT_STEP = 2;
/** 字号下拉里可直接选的常用值（pt）；当前字号不在其中时追加一项。 */
const FONT_SIZES = [8, 9, 10, 11, 12, 14, 16, 18, 20, 24, 28, 32, 36, 48, 60, 72];
/** 字号上限（pt）。 */
const MAX_FONT_SIZE = 400;
/** 元素宽高上限（pt），与页面尺寸上限一致。 */
const MAX_ELEMENT_SIZE = 20_000;
/** 方向键外的旋转档位：功能区按钮一次转 90°。 */
const QUARTER_TURN = 90;

/** 选项卡行上的一个：有内容的选项卡，或还没开放的 AI。 */
export type RibbonTab = RibbonTabId | "ai";

/** 选项卡行的顺序：开始 · 插入 · 设计 · 视图 · 符号 · 高级 · AI（带 HOT 角标，暂未开放）。 */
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
export const DISABLED_TAB_IDS: readonly RibbonTab[] = ["ai"];

/** 快速样式色阶：白 → 灰 → 浅蓝 → 中蓝 → 深蓝。 */
const QUICK_STYLES = [
  "bg-background text-foreground border-border",
  "bg-secondary text-foreground border-border",
  "bg-accent text-foreground border-primary/30",
  "bg-primary/25 text-foreground border-primary/40",
  "bg-primary/55 text-primary-foreground border-primary/60",
  "bg-primary text-primary-foreground border-primary",
];

/** 竖排的按钮行容器。 */
function Stack({ children, className }: { children: ReactNode; className?: string }) {
  return <div className={cn("flex flex-col gap-0.5", className)}>{children}</div>;
}

function Row({ children }: { children: ReactNode }) {
  return <div className="flex items-center gap-0.5">{children}</div>;
}

/** 字号列表：常用档位 + 自定义输入。 */
function FontSizeList({ value, onPick }: { value: number; onPick: (size: number) => void }) {
  const { t } = useTranslation();
  const sizes = FONT_SIZES.includes(value)
    ? FONT_SIZES
    : [...FONT_SIZES, value].sort((a, b) => a - b);
  return (
    <>
      <RibbonMenuList
        options={sizes.map((size) => ({ value: size, label: String(size) }))}
        value={value}
        onPick={onPick}
      />
      <div className="px-2 py-1">
        <NumberField
          label={t("ribbon.menu.customSize")}
          value={value}
          min={1}
          max={MAX_FONT_SIZE}
          onCommit={onPick}
        />
      </div>
    </>
  );
}

/** 阴影菜单的内容：阴影选择器是通用组件，选完收起菜单的逻辑留在这里。 */
function ShadowMenuPicker({
  value,
  onPick,
}: {
  value: Parameters<typeof ShadowChoices>[0]["value"];
  onPick: (patch: ShadowPatch) => void;
}) {
  const close = useCloseRibbonMenu();
  return (
    <ShadowChoices
      value={value}
      onPick={(patch) => {
        onPick(patch);
        close();
      }}
    />
  );
}

function HomeTab() {
  const { t } = useTranslation();
  const actions = useEditorActions();
  const { scene, tool, formatBrush, fonts, loadFonts } = actions;
  const b = (id: string) => t(`ribbon.${id}`);
  const g = (id: string) => t(`ribbon.groups.${id}`);
  const m = (id: string) => t(`ribbon.menu.${id}`);
  const selection = scene?.selection;
  const hasSelection = (selection?.ids.length ?? 0) > 0;
  // 样式按钮反映「第一个选中元素」的现状（线条 / 文字）
  const focus = selection ? scene?.items.find((item) => item.id === selection.ids[0]) : undefined;
  // 文字的当前值：字体 / 字号取第一个选中元素的（它自己的文字样式，设了样式还没输入文字也给，
  // 都没有就显示新文字的默认值）；开关类按钮要对全部选中元素都成立才亮（混合态不亮），
  // 对齐方式要全部一致才标当前格
  const { style: textStyle, fontFamily, fontSize, every, align, vAlign, text } = useTextFormat();
  const style = (patch: Parameters<typeof styleChange>[0]) => actions.setStyle(styleChange(patch));
  // 阴影、替换形状只对图形有意义
  const isShape = focus?.kind === "shape";
  const canShadow = isShape;
  return (
    <>
      <RibbonGroup>
        {/* 格式刷：点一下吸取当前选中元素的样式，再点目标元素套用；已吸取时再点一下取消 */}
        <BigButton
          icon="painter"
          label={b("formatPainter")}
          tall
          active={formatBrush !== null}
          disabled={!hasSelection && formatBrush === null}
          onClick={() =>
            formatBrush !== null ? actions.cancelFormatBrush() : actions.armFormatBrush()
          }
        />
        <div className="flex gap-0.5 pt-1.5">
          <SmallButton
            icon="cut"
            label={b("cut")}
            iconOnly
            disabled={!hasSelection}
            onClick={() => actions.clipboard("cut")}
          />
          <SmallButton
            icon="copy"
            label={b("copy")}
            iconOnly
            disabled={!hasSelection}
            onClick={() => actions.clipboard("copy")}
          />
          <SmallButton
            icon="paste"
            label={b("paste")}
            iconOnly
            menu
            onClick={() => actions.clipboard("paste")}
          />
        </div>
      </RibbonGroup>
      <RibbonGroup label={g("font")} launcher>
        <Stack>
          <Row>
            <FontFamilyCombo
              value={fontFamily}
              fonts={fonts}
              disabled={!hasSelection}
              onOpen={loadFonts}
              onPick={(font_family) => text({ font_family })}
            />
            <RibbonCombo label={b("fontSize")} value={String(fontSize)} disabled={!hasSelection}>
              <FontSizeList value={fontSize} onPick={(font_size) => text({ font_size })} />
            </RibbonCombo>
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
          </Row>
          <Row>
            <LineSpacingMenu
              value={textStyle?.line_height}
              disabled={!hasSelection}
              onPick={(line_height) => text({ line_height })}
            />
            {/* 项目符号或编号：主体切换默认项目符号，箭头选样式 */}
            <ListStyleSplitButton style={textStyle} disabled={!hasSelection} onPick={text} />
            {/* 高光：柔和的荧光色系做主题颜色，原来的纯色做标准颜色；按钮底色是当前高光色 */}
            <ColorMenuButton
              label={b("highlight")}
              icon="highlight"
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
              icon="fontColor"
              look="bar"
              value={textStyle?.color ?? null}
              disabled={!hasSelection}
              onChange={(color) => text({ color })}
            />
          </Row>
        </Stack>
      </RibbonGroup>
      <RibbonGroup label={g("tools")}>
        <Stack>
          <Row>
            <MediumButton
              icon="select"
              label={b("select")}
              menu
              active={tool === "select"}
              onClick={() => actions.setTool("select")}
            />
            <RibbonMenu label={b("shapes")} trigger={MediumButtonTrigger} icon="shapes">
              <SymbolPicker onPick={actions.insertSymbol} />
            </RibbonMenu>
          </Row>
          <Row>
            <MediumButton
              icon="textTool"
              label={b("text")}
              menu
              active={tool === "text"}
              onClick={() => actions.setTool(tool === "text" ? "select" : "text")}
            />
            <MediumButton
              icon="connector"
              label={b("connector")}
              menu
              active={tool === "connector"}
              onClick={() => actions.setTool(tool === "connector" ? "select" : "connector")}
            />
          </Row>
        </Stack>
      </RibbonGroup>
      <RibbonGroup label={g("styles")}>
        <Stack>
          <Gallery
            prev={t("ribbon.quickStyleGalleryPrev")}
            next={t("ribbon.quickStyleGalleryNext")}
          >
            {QUICK_STYLES.map((cls, index) => (
              <button
                key={cls}
                type="button"
                aria-label={`${t("ribbon.quickStyle")} ${index + 1}`}
                title={t("ribbon.quickStyle")}
                disabled={!hasSelection}
                onClick={() => {
                  // 外观（Tailwind 类）与文档色值一一对应：色值是文档数据，见 documentColors
                  const preset = documentColors.quickStyles[index];
                  if (preset) {
                    style({
                      fill: { kind: "solid", color: preset.fill },
                      stroke: strokePatch({ color: preset.stroke }),
                    });
                  }
                }}
                className="flex h-12 w-9 shrink-0 flex-col items-center rounded-md pt-0.5 hover:bg-secondary disabled:hover:bg-transparent"
              >
                <span
                  className={cn(
                    "flex h-6 w-6 items-center justify-center rounded-sm border text-xs",
                    cls,
                  )}
                >
                  Abc
                </span>
                <Icon name="caretDown" size={8} className="text-tertiary" />
              </button>
            ))}
          </Gallery>
          <Row>
            <RibbonMenu
              icon="fill"
              label={b("fill")}
              disabled={!hasSelection}
              items={[
                {
                  label: m("noFill"),
                  onPick: () => style({ fill: { kind: "none", color: null } }),
                },
              ]}
            >
              <RibbonMenuHeading>{m("fillColor")}</RibbonMenuHeading>
              <RibbonMenuSwatches
                colors={documentColors.palette}
                onPick={(color) => style({ fill: { kind: "solid", color } })}
              />
            </RibbonMenu>
            <RibbonMenu
              icon="line"
              label={b("line")}
              disabled={!hasSelection}
              items={[
                {
                  label: m("noLine"),
                  onPick: () => style({ stroke: strokePatch({ width: 0 }) }),
                },
              ]}
            >
              <RibbonMenuHeading>{m("lineColor")}</RibbonMenuHeading>
              <RibbonMenuSwatches
                colors={documentColors.palette}
                onPick={(color) =>
                  // 原本没有线（线宽 0）时取色要顺手把线找回来
                  style({
                    stroke: strokePatch({
                      color,
                      width: focus?.stroke_width || LINE_WIDTHS[0],
                    }),
                  })
                }
              />
              <RibbonMenuHeading>{m("lineWidth")}</RibbonMenuHeading>
              <RibbonMenuChoices
                options={LINE_WIDTHS.map((value) => ({ value, label: `${value}pt` }))}
                value={focus?.stroke_width}
                onPick={(width) => style({ stroke: strokePatch({ width }) })}
              />
              <RibbonMenuHeading>{m("lineDash")}</RibbonMenuHeading>
              <RibbonMenuChoices
                options={LINE_DASHES.map((dash) => ({ value: dash.value, label: m(dash.id) }))}
                value={focus?.dash}
                onPick={(dash) => style({ stroke: strokePatch({ dash }) })}
              />
            </RibbonMenu>
            <RibbonMenu icon="shadow" label={b("shadow")} disabled={!hasSelection || !canShadow}>
              <ShadowMenuPicker value={focus?.shadow} onPick={(shadow) => style({ shadow })} />
            </RibbonMenu>
          </Row>
        </Stack>
      </RibbonGroup>
      <RibbonGroup label={g("arrange")} launcher>
        <Stack>
          <Row>
            <RibbonMenu
              icon="position"
              label={b("position")}
              disabled={!hasSelection}
              items={(
                [
                  ["to_front", "toFront"],
                  ["forward", "forward"],
                  ["backward", "backward"],
                  ["to_back", "toBack"],
                ] as Array<[Reorder, string]>
              ).map(([order, id]) => ({
                label: m(id),
                onPick: () => actions.arrange({ kind: "reorder", order }),
              }))}
            />
            <RibbonMenu
              icon="group"
              label={b("group")}
              disabled={!hasSelection}
              items={[
                { label: m("group"), onPick: () => actions.arrange({ kind: "group" }) },
                { label: m("ungroup"), onPick: () => actions.arrange({ kind: "ungroup" }) },
              ]}
            />
            <RibbonMenu
              icon="flip"
              label={b("flip")}
              disabled={!hasSelection}
              items={[
                {
                  label: m("flipHorizontal"),
                  onPick: () => actions.arrange({ kind: "flip", horizontal: true }),
                },
                {
                  label: m("flipVertical"),
                  onPick: () => actions.arrange({ kind: "flip", horizontal: false }),
                },
              ]}
            />
          </Row>
          <Row>
            <RibbonMenu
              icon="align"
              label={b("align")}
              disabled={!hasSelection}
              items={[
                ...(
                  [
                    ["left", "alignLeft"],
                    ["center", "alignCenterH"],
                    ["right", "alignRight"],
                    ["top", "alignTop"],
                    ["middle", "alignMiddle"],
                    ["bottom", "alignBottom"],
                  ] as Array<[Alignment, string]>
                ).map(([alignment, id]) => ({
                  label: m(id),
                  onPick: () => actions.arrange({ kind: "align", alignment }),
                })),
                ...(
                  [
                    ["horizontal", "distributeH"],
                    ["vertical", "distributeV"],
                  ] as Array<[DistributeAxis, string]>
                ).map(([axis, id]) => ({
                  label: m(id),
                  onPick: () => actions.arrange({ kind: "distribute", axis }),
                })),
              ]}
            />
            <RibbonMenu icon="size" label={b("size")} disabled={!hasSelection}>
              <div className="flex flex-col gap-1 px-2 py-1">
                <NumberField
                  label={t("common.width")}
                  value={Math.round(focus?.width ?? 0)}
                  min={1}
                  max={MAX_ELEMENT_SIZE}
                  onCommit={(width) =>
                    actions.arrange({
                      kind: "set_size",
                      width,
                      height: focus?.height ?? width,
                    })
                  }
                />
                <NumberField
                  label={t("common.height")}
                  value={Math.round(focus?.height ?? 0)}
                  min={1}
                  max={MAX_ELEMENT_SIZE}
                  onCommit={(height) =>
                    actions.arrange({
                      kind: "set_size",
                      width: focus?.width ?? height,
                      height,
                    })
                  }
                />
              </div>
            </RibbonMenu>
            <RibbonMenu
              icon="lock"
              label={b("lock")}
              disabled={!hasSelection}
              items={[
                { label: m("lock"), onPick: () => actions.arrange({ kind: "lock" }) },
                { label: m("unlock"), onPick: () => actions.arrange({ kind: "unlock" }) },
              ]}
            />
          </Row>
        </Stack>
      </RibbonGroup>
      <RibbonGroup label={g("replace")}>
        <Stack>
          <RibbonMenu
            icon="rotate"
            label={b("rotate")}
            disabled={!hasSelection}
            items={[
              {
                label: m("rotateRight"),
                onPick: () => actions.arrange({ kind: "rotate", degrees: QUARTER_TURN }),
              },
              {
                label: m("rotateLeft"),
                onPick: () => actions.arrange({ kind: "rotate", degrees: -QUARTER_TURN }),
              },
            ]}
          />
          <RibbonMenu
            icon="replaceShape"
            label={b("replaceShape")}
            disabled={!hasSelection || !isShape}
          >
            {/* 当前值：符号包里的符号按 `包/符号` 标，内置形状按形状名标 */}
            <SymbolPicker
              value={focus?.stencil ?? focus?.shape}
              onPick={(id) => actions.arrange({ kind: "replace_shape", ...splitSymbolId(id) })}
            />
          </RibbonMenu>
        </Stack>
      </RibbonGroup>
    </>
  );
}

/** 插入选项卡。引擎只有形状 / 文本 / 连接线三种元素：表格、模板、图片这一类做不了的一律禁用并带提示。 */
function InsertTab() {
  const { t } = useTranslation();
  const actions = useEditorActions();
  const b = (id: string) => t(`ribbon.${id}`);
  const g = (id: string) => t(`ribbon.groups.${id}`);
  return (
    <>
      <RibbonGroup label={g("page")}>
        <BigButton icon="page" label={b("blankPage")} onClick={actions.addPage} />
      </RibbonGroup>
      {/* 表格、模板：没有表格元素，也没有可跳转的模板库——禁用，也不带下拉箭头 */}
      <RibbonGroup label={g("table")}>
        <PlannedButton icon="table" label={b("table")} />
      </RibbonGroup>
      <RibbonGroup label={g("illustration")}>
        <PlannedButton icon="template" label={b("template")} />
        <PlannedButton icon="image" label={b("image")} />
        <PlannedButton icon="chart" label={b("chart")} />
        <PlannedButton icon="timeline" label={b("timeline")} />
        <PlannedButton icon="map" label={b("map")} />
        <PlannedButton icon="mermaid" label={b("codeDiagram")} />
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
        <PlannedButton icon="hyperlink" label={b("hyperlink")} />
        <PlannedButton icon="attachment" label={b("attachment")} />
        <PlannedButton icon="comment" label={b("annotation")} />
        <PlannedButton icon="comment" label={b("comment")} />
        <PlannedButton icon="qr" label={b("qr")} />
      </RibbonGroup>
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
      </RibbonGroup>
      <RibbonGroup label={g("background")}>
        {/* 颜色 / 连接线 / 文本：主题只有一套配色，没有方案可选——禁用并带提示 */}
        <Stack className="mr-1">
          <PlannedButton variant="small" icon="color" label={b("color")} />
          <PlannedButton variant="small" icon="connectorStyle" label={b("connectorStyle")} />
          <PlannedButton variant="small" icon="textStyle" label={b("textStyle")} />
        </Stack>
        {/* 页面背景只有纯色一种：网格背景 / 背景图片 / 边框和标题 / 水印做不了 */}
        <PlannedButton icon="bgGrid" label={b("bgGrid")} />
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
        <PlannedButton icon="bgImage" label={b("bgImage")} />
        <PlannedButton icon="borderTitle" label={b("borderTitle")} />
        <PlannedButton icon="watermark" label={b("watermark")} />
      </RibbonGroup>
      <RibbonGroup label={g("pageSetup")} launcher>
        <PageSetupButtons autoExpand extras />
      </RibbonGroup>
    </>
  );
}

/** 「显示」组里的开关项。 */
function CheckItem({
  label,
  checked,
  icon,
  onToggle,
}: {
  label: string;
  checked: boolean;
  icon?: IconName;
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
      {!checked && icon && <Icon name={icon} size={16} />}
      <span className="whitespace-nowrap">{label}</span>
    </button>
  );
}

function ViewTab() {
  const { t } = useTranslation();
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
  } = useEditorActions();
  const b = (id: string) => t(`ribbon.${id}`);
  const g = (id: string) => t(`ribbon.groups.${id}`);
  const current = scene?.page;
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
      </RibbonGroup>
      <RibbonGroup label={g("display")} launcher>
        <div className="grid grid-cols-3 content-start gap-x-3 gap-y-1">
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
            icon="gridBorder"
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
            <SmallButton
              icon="pagePreview"
              label={b("pagePreview")}
              onClick={() => present("preview")}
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
  const { tool, setTool, openLibraryDialog } = useEditorActions();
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
            variant="compact"
            iconSize={16}
          />
          {/* 预定义库 = 符号库目录对话框 */}
          <BigButton
            icon="predefinedLibrary"
            label={b("predefinedLibrary")}
            compact
            iconSize={16}
            onClick={openLibraryDialog}
          />
        </Stack>
      </RibbonGroup>
      <RibbonGroup label={g("drawTools")}>
        {/* 选择是切换按钮：按下态 = 当前就是选择工具 */}
        <BigButton
          icon="select"
          label={b("select")}
          active={tool === "select"}
          onClick={() => setTool("select")}
        />
        {/* 钢笔 / 铅笔 / 锚点：引擎没有路径编辑 */}
        <PlannedButton icon="penTool" label={b("penTool")} />
        <PlannedButton icon="pencil" label={b("pencil")} />
        <PlannedButton icon="moveAnchor" label={b("moveAnchor")} />
        <PlannedButton icon="addAnchor" label={b("addAnchor")} />
        <PlannedButton icon="deleteAnchor" label={b("deleteAnchor")} />
        <PlannedButton icon="convertAnchor" label={b("convertAnchor")} />
      </RibbonGroup>
      <RibbonGroup label={g("boolean")}>
        {/* 布尔操作：引擎没有路径布尔运算 */}
        <div className="grid grid-cols-3 content-start gap-0.5">
          <PlannedButton icon="boolUnion" label={b("boolUnion")} variant="compact" iconSize={18} />
          <PlannedButton
            icon="boolCombine"
            label={b("boolCombine")}
            variant="compact"
            iconSize={18}
          />
          <PlannedButton icon="boolClip" label={b("boolClipTop")} variant="compact" iconSize={18} />
          <PlannedButton icon="boolSplit" label={b("boolSplit")} variant="compact" iconSize={18} />
          <PlannedButton
            icon="boolIntersect"
            label={b("boolIntersect")}
            variant="compact"
            iconSize={18}
          />
          <PlannedButton
            icon="boolSubtract"
            label={b("boolClipBottom")}
            variant="compact"
            iconSize={18}
          />
        </div>
      </RibbonGroup>
      <RibbonGroup label={g("symbolEdit")}>
        {/* 文本工具与「开始」里的「文本」同一个工具 */}
        <BigButton
          icon="textTool"
          label={b("textTool")}
          active={tool === "text"}
          onClick={() => setTool("text")}
        />
        <PlannedButton icon="portTool" label={b("portTool")} />
        <PlannedButton icon="symbolData" label={b("symbolData")} />
        <PlannedButton icon="smartShape" label={b("smartShape")} />
      </RibbonGroup>
      <RibbonGroup label={g("save")}>
        <PlannedButton icon="saveSymbol" label={b("saveSymbol")} />
      </RibbonGroup>
    </>
  );
}

function AdvancedTab() {
  const { t } = useTranslation();
  const { openFindReplace } = useEditorActions();
  const b = (id: string) => t(`ribbon.${id}`);
  const g = (id: string) => t(`ribbon.groups.${id}`);
  return (
    <>
      {/* 历史版本 / 文件恢复 / 文件加密都依赖云文档、多文档或另存为 */}
      <RibbonGroup label={g("file")}>
        <PlannedButton icon="historyVersions" label={b("historyVersions")} />
        <PlannedButton icon="fileRecovery" label={b("fileRecovery")} />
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
export const RIBBON_TAB_CONTENT: Partial<Record<RibbonTabId, ComponentType>> = {
  home: HomeTab,
  insert: InsertTab,
  design: DesignTab,
  view: ViewTab,
  symbols: SymbolsTab,
  advanced: AdvancedTab,
};
