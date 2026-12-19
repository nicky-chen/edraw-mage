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
import { strokePatch, styleChange, textStylePatch, useEditorActions } from "@/lib/editorActions";
import { PAGE_PRESETS, matchPreset, presetSize } from "@/lib/pageSizes";
import { splitSymbolId } from "@/lib/symbolNames";
import { cn } from "@/lib/utils";

import { BigButton, Gallery, MediumButton, RibbonGroup, SmallButton } from "./RibbonControls";
import {
  MediumButtonTrigger,
  RibbonCombo,
  RibbonMenu,
  RibbonMenuChoices,
  RibbonMenuHeading,
  RibbonMenuList,
  RibbonMenuSwatches,
  useCloseRibbonMenu,
} from "./RibbonMenu";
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
/** 行距倍数档位。 */
const LINE_HEIGHTS = [1, 1.15, 1.5, 2, 3];
/** 方向键外的旋转档位：功能区按钮一次转 90°。 */
const QUARTER_TURN = 90;

export type RibbonTabId =
  | "home"
  | "insert"
  | "design"
  | "view"
  | "symbols"
  | "advanced"
  | "publish"
  | "share"
  | "options"
  | "help";

/** 功能区选项卡的顺序。 */
export const RIBBON_TAB_IDS: readonly RibbonTabId[] = [
  "home",
  "insert",
  "design",
  "view",
  "symbols",
  "advanced",
  "publish",
  "share",
  "options",
  "help",
];

/** 入口型选项卡：点击触发入口，不切换功能区内容。 */
export const ENTRY_TAB_IDS: readonly RibbonTabId[] = ["publish", "share", "options", "help"];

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

/** 字体列表：系统字体族，每一项用它自己的字体显示；当前字体不在列表里（系统没装）也列在最前。 */
function FontList({
  fonts,
  value,
  onPick,
}: {
  fonts: string[];
  value: string;
  onPick: (fontFamily: string) => void;
}) {
  const names = value && !fonts.includes(value) ? [value, ...fonts] : fonts;
  return (
    <RibbonMenuList
      options={names.map((name) => ({
        value: name,
        label: name,
        style: { fontFamily: `"${name}"` },
      }))}
      value={value || undefined}
      onPick={onPick}
    />
  );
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
  const textStyle = focus?.text[0]?.style;
  // 选中元素还没有文字（或没选中）时，字体 / 字号显示新文字的默认值
  const defaults = scene?.text_defaults;
  const fontFamily = textStyle?.font_family ?? defaults?.font_family ?? "";
  const fontSize = textStyle?.font_size ?? defaults?.font_size ?? 10;
  const style = (patch: Parameters<typeof styleChange>[0]) => actions.setStyle(styleChange(patch));
  const text = (patch: Parameters<typeof textStylePatch>[0]) =>
    actions.setTextStyle(textStylePatch(patch));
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
            <RibbonCombo
              label={b("fontName")}
              value={fontFamily}
              wide
              disabled={!hasSelection}
              onOpen={loadFonts}
            >
              <FontList
                fonts={fonts}
                value={fontFamily}
                onPick={(font_family) => text({ font_family })}
              />
            </RibbonCombo>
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
          </Row>
          <Row>
            <SmallButton
              icon="bold"
              label={b("bold")}
              iconOnly
              active={textStyle?.bold}
              disabled={!hasSelection}
              onClick={() => actions.setTextStyle(textStylePatch({ bold: !textStyle?.bold }))}
            />
            <SmallButton
              icon="italic"
              label={b("italic")}
              iconOnly
              active={textStyle?.italic}
              disabled={!hasSelection}
              onClick={() => actions.setTextStyle(textStylePatch({ italic: !textStyle?.italic }))}
            />
            <SmallButton
              icon="underline"
              label={b("underline")}
              iconOnly
              active={textStyle?.underline}
              disabled={!hasSelection}
              onClick={() =>
                actions.setTextStyle(textStylePatch({ underline: !textStyle?.underline }))
              }
            />
            {/* 上标 / 下标 / 文本高光作用于选中元素的整段文字（文字没有行内样式） */}
            <SmallButton
              icon="superscript"
              label={b("superscript")}
              iconOnly
              active={textStyle?.script === "superscript"}
              disabled={!hasSelection}
              onClick={() =>
                actions.setTextStyle(
                  textStylePatch({
                    script: textStyle?.script === "superscript" ? "none" : "superscript",
                  }),
                )
              }
            />
            <SmallButton
              icon="subscript"
              label={b("subscript")}
              iconOnly
              active={textStyle?.script === "subscript"}
              disabled={!hasSelection}
              onClick={() =>
                actions.setTextStyle(
                  textStylePatch({
                    script: textStyle?.script === "subscript" ? "none" : "subscript",
                  }),
                )
              }
            />
            <RibbonMenu
              icon="lineSpacing"
              label={b("lineSpacing")}
              iconOnly
              disabled={!hasSelection}
            >
              <RibbonMenuChoices
                options={LINE_HEIGHTS.map((value) => ({ value, label: String(value) }))}
                value={textStyle?.line_height}
                onPick={(line_height) => text({ line_height })}
              />
            </RibbonMenu>
            <SmallButton
              icon="bullets"
              label={b("bullets")}
              iconOnly
              disabled={!hasSelection}
              active={textStyle?.list === "bullet"}
              onClick={() => text({ list: textStyle?.list === "bullet" ? "none" : "bullet" })}
            />
            <SmallButton
              icon="numbering"
              label={b("numbering")}
              iconOnly
              disabled={!hasSelection}
              active={textStyle?.list === "decimal"}
              onClick={() => text({ list: textStyle?.list === "decimal" ? "none" : "decimal" })}
            />
            <RibbonMenu
              icon="highlight"
              label={b("highlight")}
              iconOnly
              disabled={!hasSelection}
              items={[
                {
                  label: m("noHighlight"),
                  active: !textStyle?.highlight,
                  onPick: () => text({ highlight: { color: null } }),
                },
              ]}
            >
              <RibbonMenuHeading>{m("highlightColor")}</RibbonMenuHeading>
              <RibbonMenuSwatches
                colors={documentColors.highlight.presets}
                onPick={(color) => text({ highlight: { color } })}
              />
            </RibbonMenu>
            <RibbonMenu icon="fontColor" label={b("fontColor")} iconOnly disabled={!hasSelection}>
              <RibbonMenuSwatches
                colors={documentColors.palette}
                onPick={(color) => text({ color })}
              />
            </RibbonMenu>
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
      <RibbonGroup label={g("table")}>
        <BigButton icon="table" label={b("table")} menu />
      </RibbonGroup>
      <RibbonGroup label={g("illustration")}>
        <BigButton icon="template" label={b("template")} menu />
        <BigButton icon="image" label={b("image")} />
        <BigButton icon="chart" label={b("chart")} />
        <BigButton icon="timeline" label={b("timeline")} />
        <BigButton icon="map" label={b("map")} />
        <BigButton icon="mermaid" label={b("codeDiagram")} />
      </RibbonGroup>
      <RibbonGroup label={g("parts")}>
        <BigButton icon="container" label={b("container")} />
        <BigButton icon="shapePart" label={b("shapePart")} />
      </RibbonGroup>
      <RibbonGroup label={g("text")}>
        <BigButton icon="vectorText" label={b("vectorText")} onClick={actions.insertText} />
        <BigButton icon="verticalText" label={b("verticalText")} />
        <BigButton icon="formula" label={b("formula")} />
        <BigButton icon="symbolFont" label={b("symbolFont")} />
        <BigButton icon="pageNumber" label={b("pageNumber")} />
        <BigButton icon="date" label={b("date")} />
      </RibbonGroup>
      <RibbonGroup label={g("other")}>
        <BigButton icon="hyperlink" label={b("hyperlink")} disabled />
        <BigButton icon="attachment" label={b("attachment")} />
        <BigButton icon="comment" label={b("annotation")} disabled />
        <BigButton icon="comment" label={b("comment")} />
        <BigButton icon="qr" label={b("qr")} />
      </RibbonGroup>
    </>
  );
}

function DesignTab() {
  const { t } = useTranslation();
  const { themes, theme, applyTheme } = useEditorActions();
  const b = (id: string) => t(`ribbon.${id}`);
  const g = (id: string) => t(`ribbon.groups.${id}`);
  return (
    <>
      <RibbonGroup>
        <BigButton icon="beautify" label={b("oneClickBeautify")} tall />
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
        <Stack className="mr-1">
          <SmallButton icon="color" label={b("color")} menu />
          <SmallButton icon="connectorStyle" label={b("connectorStyle")} menu />
          <SmallButton icon="textStyle" label={b("textStyle")} menu />
        </Stack>
        <BigButton icon="bgGrid" label={b("bgGrid")} />
        <BigButton icon="bgSolid" label={b("bgSolid")} active />
        <BigButton icon="bgColor" label={b("bgColor")} />
        <BigButton icon="bgImage" label={b("bgImage")} />
        <BigButton icon="borderTitle" label={b("borderTitle")} />
        <BigButton icon="watermark" label={b("watermark")} />
      </RibbonGroup>
      <RibbonGroup label={g("pageSetup")} launcher>
        <BigButton icon="autoExpand" label={b("autoExpand")} active />
        <BigButton icon="fitToDrawing" label={b("fitToDrawing")} />
        <BigButton icon="orientation" label={b("orientation")} />
        <BigButton icon="pageSize" label={b("pageSize")} />
        <BigButton icon="jumper" label={b("jumper")} />
        <BigButton icon="unit" label={b("unit")} />
      </RibbonGroup>
    </>
  );
}

/** 「显示」组里的开关项。`onToggle` 为空的是还没接线的开关：照常展示，点了不响应。 */
function CheckItem({
  label,
  checked,
  icon,
  onToggle,
}: {
  label: string;
  checked: boolean;
  icon?: IconName;
  onToggle?: () => void;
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
    openPanel,
    zoomOut,
    fitPage,
    fitWidth,
    page,
    present,
    openCustomSlideshow,
  } = useEditorActions();
  const b = (id: string) => t(`ribbon.${id}`);
  const g = (id: string) => t(`ribbon.groups.${id}`);
  const m = (id: string) => t(`ribbon.menu.${id}`);
  const current = scene?.page;
  const landscape = !current || current.width >= current.height;
  /** 换方向：宽高对调，保持较长的一边横过来 / 竖起来。 */
  const setOrientation = (nextLandscape: boolean) => {
    if (!current || nextLandscape === landscape) return;
    const long = Math.max(current.width, current.height);
    const short = Math.min(current.width, current.height);
    page({
      kind: "resize",
      width: nextLandscape ? long : short,
      height: nextLandscape ? short : long,
    });
  };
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
        {/* 背景视图：淡化页面内容，并打开可以改页面背景的样式面板 */}
        <BigButton
          icon="backgroundView"
          label={b("backgroundView")}
          active={view.background}
          onClick={() => {
            setView({ background: true });
            openPanel("style");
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
            <SmallButton icon="zoomOut" label={b("zoomOut")} onClick={zoomOut} />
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
        <BigButton
          icon="fitToDrawing"
          label={b("fitToDrawing")}
          onClick={() => page({ kind: "fit_to_drawing" })}
        />
        <RibbonMenu icon="orientation" label={b("orientation")}>
          <RibbonMenuChoices
            options={[
              { value: "landscape", label: m("orientationLandscape") },
              { value: "portrait", label: m("orientationPortrait") },
            ]}
            value={landscape ? "landscape" : "portrait"}
            onPick={(next) => setOrientation(next === "landscape")}
          />
        </RibbonMenu>
        <RibbonMenu icon="pageSize" label={b("pageSize")}>
          <RibbonMenuList
            options={PAGE_PRESETS.map((preset) => ({ value: preset.id, label: preset.id }))}
            value={current ? matchPreset(current.width, current.height)?.id : undefined}
            onPick={(id) => {
              if (current)
                page({ kind: "resize", ...presetSize(id, landscape ? "landscape" : "portrait") });
            }}
          />
        </RibbonMenu>
      </RibbonGroup>
    </>
  );
}

function SymbolsTab() {
  const { t } = useTranslation();
  const b = (id: string) => t(`ribbon.${id}`);
  const g = (id: string) => t(`ribbon.groups.${id}`);
  return (
    <>
      <RibbonGroup label={g("library")}>
        <Stack>
          <BigButton icon="newLibrary" label={b("newLibrary")} compact iconSize={16} />
          <BigButton
            icon="predefinedLibrary"
            label={b("predefinedLibrary")}
            compact
            iconSize={16}
          />
        </Stack>
      </RibbonGroup>
      <RibbonGroup label={g("drawTools")}>
        <BigButton icon="select" label={b("select")} />
        <BigButton icon="penTool" label={b("penTool")} />
        <BigButton icon="pencil" label={b("pencil")} />
        <BigButton icon="moveAnchor" label={b("moveAnchor")} />
        <BigButton icon="addAnchor" label={b("addAnchor")} />
        <BigButton icon="deleteAnchor" label={b("deleteAnchor")} />
        <BigButton icon="convertAnchor" label={b("convertAnchor")} />
      </RibbonGroup>
      <RibbonGroup label={g("boolean")}>
        <div className="grid grid-cols-3 content-start gap-0.5">
          <BigButton icon="boolUnion" label={b("boolUnion")} compact iconSize={18} />
          <BigButton icon="boolCombine" label={b("boolCombine")} compact iconSize={18} />
          <BigButton icon="boolClip" label={b("boolClipTop")} compact iconSize={18} />
          <BigButton icon="boolSplit" label={b("boolSplit")} compact iconSize={18} />
          <BigButton icon="boolIntersect" label={b("boolIntersect")} compact iconSize={18} />
          <BigButton icon="boolSubtract" label={b("boolClipBottom")} compact iconSize={18} />
        </div>
      </RibbonGroup>
      <RibbonGroup label={g("symbolEdit")}>
        <BigButton icon="textTool" label={b("textTool")} disabled />
        <BigButton icon="portTool" label={b("portTool")} />
        <BigButton icon="symbolData" label={b("symbolData")} />
        <BigButton icon="smartShape" label={b("smartShape")} disabled />
      </RibbonGroup>
      <RibbonGroup label={g("save")}>
        <BigButton icon="saveSymbol" label={b("saveSymbol")} />
      </RibbonGroup>
    </>
  );
}

function AdvancedTab() {
  const { t } = useTranslation();
  const b = (id: string) => t(`ribbon.${id}`);
  const g = (id: string) => t(`ribbon.groups.${id}`);
  return (
    <>
      <RibbonGroup label={g("file")}>
        <BigButton icon="historyVersions" label={b("historyVersions")} />
        <BigButton icon="fileRecovery" label={b("fileRecovery")} />
        <BigButton icon="fileEncrypt" label={b("fileEncrypt")} />
      </RibbonGroup>
      <RibbonGroup label={g("proofread")}>
        <BigButton icon="spellCheck" label={b("spellCheck")} />
        <BigButton icon="find" label={b("find")} />
      </RibbonGroup>
      <RibbonGroup label={g("other")}>
        <BigButton icon="dataShapes" label={b("dataShapes")} />
        <BigButton icon="screenshot" label={b("screenshot")} />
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
