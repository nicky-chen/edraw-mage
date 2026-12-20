import { useMemo, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import type { TFunction } from "i18next";

import { Icon } from "@/components/icons/Icon";
import { ShadowChoices } from "@/components/ShadowChoices";
import { ThemePreview } from "@/components/ThemePreview";
import { NumberField } from "@/components/ui/NumberField";
import documentColors from "@/lib/documentColors.json";
import {
  strokePatch,
  styleChange,
  textStylePatch,
  useEditorActions,
  type EditorActions,
} from "@/lib/editorActions";
import {
  EDITOR_SHORTCUTS,
  SLIDESHOW_SHORTCUTS,
  formatCombo,
  groupShortcuts,
  isMacPlatform,
  type Shortcut,
} from "@/lib/shortcuts";
import type { PageAction } from "@/lib/types/bindings/PageAction";
import { matchPreset, PAGE_PRESETS, presetSize, type Orientation } from "@/lib/pageSizes";
import type { Arrowhead } from "@/lib/types/bindings/Arrowhead";
import type { ConnectorKind } from "@/lib/types/bindings/ConnectorKind";
import type { DashStyle } from "@/lib/types/bindings/DashStyle";
import type { PageSummary } from "@/lib/types/bindings/PageSummary";
import type { RenderItem } from "@/lib/types/bindings/RenderItem";
import type { TextAlign } from "@/lib/types/bindings/TextAlign";
import type { ThemeSummary } from "@/lib/types/bindings/ThemeSummary";
import { cn } from "@/lib/utils";

/** 右侧面板顶部的标签：两个等宽，选中项品牌蓝文字 + 2px 下划线。 */
function PanelTab({
  label,
  selected,
  onSelect,
}: {
  label: string;
  selected: boolean;
  onSelect: () => void;
}) {
  return (
    <button
      type="button"
      role="tab"
      aria-selected={selected}
      onClick={onSelect}
      className={cn(
        "relative flex h-full flex-1 items-center justify-center text-xs",
        selected ? "font-medium text-primary" : "text-foreground",
      )}
    >
      {label}
      {selected && <span className="absolute inset-x-6 bottom-0 h-0.5 rounded-full bg-primary" />}
    </button>
  );
}

function SearchBox({
  placeholder,
  value,
  onChange,
}: {
  placeholder: string;
  value: string;
  onChange: (value: string) => void;
}) {
  return (
    <label className="flex h-7 items-center gap-1.5 rounded-sm border border-border px-2 text-tertiary focus-within:border-primary">
      <Icon name="search" size={14} />
      <input
        type="search"
        placeholder={placeholder}
        aria-label={placeholder}
        value={value}
        onChange={(event) => onChange(event.target.value)}
        className="min-w-0 flex-1 bg-transparent text-xs text-foreground outline-none placeholder:text-tertiary"
      />
    </label>
  );
}

const LINE_WIDTHS = [1, 2, 3, 4];
const LINE_DASHES: Array<{ value: DashStyle; id: string }> = [
  { value: "solid", id: "dashSolid" },
  { value: "dash", id: "dashDashed" },
  { value: "dot", id: "dashDotted" },
  { value: "dash_dot", id: "dashDashDot" },
];
const ARROWS: Array<{ value: Arrowhead; id: string }> = [
  { value: "none", id: "none" },
  { value: "triangle", id: "triangle" },
  { value: "open", id: "open" },
  { value: "stealth", id: "stealth" },
  { value: "diamond", id: "diamond" },
  { value: "circle", id: "circle" },
];
const CONNECTOR_KINDS: Array<{ value: ConnectorKind; id: string }> = [
  { value: "straight", id: "straight" },
  { value: "curved", id: "curved" },
  { value: "orthogonal", id: "orthogonal" },
];
const ALIGNS: Array<{ value: TextAlign; id: string }> = [
  { value: "left", id: "left" },
  { value: "center", id: "center" },
  { value: "right", id: "right" },
];
/** 字号加减的步长（pt）。 */
const FONT_STEP = 2;
/** 行距倍数档位。 */
const LINE_HEIGHTS = [1, 1.15, 1.5, 2, 3];
/** 页面宽高上限（pt），与引擎一致。 */
const MAX_PAGE_SIZE = 20_000;

/** 面板里的分区：小标题 + 控件。 */
function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="mt-4">
      <h3 className="text-xs font-medium text-foreground">{title}</h3>
      <div className="mt-2">{children}</div>
    </section>
  );
}

/** 一排互斥的小按钮（线宽 / 线型 / 箭头 / 对齐）。 */
function Choices<T extends string | number>({
  options,
  value,
  onPick,
}: {
  options: Array<{ value: T; label: string }>;
  value: T | undefined;
  onPick: (value: T) => void;
}) {
  return (
    <div role="group" className="flex flex-wrap gap-1">
      {options.map((option) => (
        <button
          key={String(option.value)}
          type="button"
          title={option.label}
          aria-label={option.label}
          aria-pressed={option.value === value}
          onClick={() => onPick(option.value)}
          className={cn(
            "rounded-sm border px-2 py-0.5 text-xs text-foreground hover:border-primary",
            option.value === value && "border-primary bg-accent text-primary",
          )}
        >
          {option.label}
        </button>
      ))}
    </div>
  );
}

/** 开关按钮（加粗 / 斜体 / 下划线）。 */
function Toggle({
  label,
  active,
  onToggle,
}: {
  label: string;
  active: boolean;
  onToggle: () => void;
}) {
  return (
    <button
      type="button"
      title={label}
      aria-label={label}
      aria-pressed={active}
      onClick={onToggle}
      className={cn(
        "rounded-sm px-2 py-0.5 text-xs text-foreground hover:bg-secondary",
        active && "bg-accent text-primary",
      )}
    >
      {label}
    </button>
  );
}

/** 色板：圆角色块。默认是文档色板；高光这类另有预置色的传自己的色表。 */
function Swatches({
  onPick,
  colors = documentColors.palette,
}: {
  onPick: (color: string) => void;
  colors?: string[];
}) {
  return (
    <div role="group" className="mt-2 grid grid-cols-10 gap-1">
      {colors.map((color) => (
        <button
          key={color}
          type="button"
          title={color}
          aria-label={color}
          onClick={() => onPick(color)}
          className="h-5 w-5 rounded-sm border border-border hover:ring-1 hover:ring-primary"
        >
          <span className="block h-full w-full rounded-sm" style={{ backgroundColor: color }} />
        </button>
      ))}
    </div>
  );
}

/** 指南条目：标题词条 `panel.<id>`，分步说明词条 `panel.guideSteps.<id>.<序号>`（自写的内容）。 */
const GUIDE_ENTRIES = ["howToFromTemplate", "howToFromScratch", "howToSwimlane"] as const;
type GuideEntryId = (typeof GUIDE_ENTRIES)[number];

/** 某个条目的分步说明（按序号排）；词条读不成对象（语言包出问题时）按没有步骤处理。 */
function guideSteps(id: GuideEntryId, t: TFunction): string[] {
  const steps = t(`panel.guideSteps.${id}`, { returnObjects: true });
  return steps && typeof steps === "object"
    ? Object.entries(steps)
        .sort(([a], [b]) => Number(a) - Number(b))
        .map(([, step]) => String(step))
    : [];
}

/** 搜索词是否命中（空搜索词命中一切）。 */
function hit(needle: string, text: string): boolean {
  return needle === "" || text.toLowerCase().includes(needle);
}

/** 快捷键清单（按动作归并）：标签 + 每种按法的按键组合。 */
function ShortcutList({ shortcuts }: { shortcuts: readonly Shortcut[] }) {
  const { t } = useTranslation();
  const isMac = useMemo(() => isMacPlatform(), []);
  return (
    <dl className="grid grid-cols-[1fr_auto] gap-x-4 gap-y-2 px-4 pb-4 pt-1 text-xs text-foreground">
      {groupShortcuts(shortcuts).map((row) => [
        <dt key={`${row.id}.label`} className="leading-5">
          {t(`panel.shortcut.${row.id}`)}
        </dt>,
        <dd key={`${row.id}.keys`} className="text-right text-muted-foreground">
          {row.combos.map((combo, index) => (
            <span key={combo.join("+")}>
              {index > 0 && <span className="mx-1 text-tertiary">/</span>}
              <kbd className="rounded-sm border border-border bg-secondary px-1 py-0.5 font-sans text-foreground">
                {formatCombo(combo, isMac)}
              </kbd>
            </span>
          ))}
        </dd>,
      ])}
    </dl>
  );
}

/**
 * 操作指南面板：指南 / 快捷键两个标签。
 * 指南条目点一下在面板里展开自写的分步说明，再点收起（一次只展开一条）；面包屑的首页图标
 * 回到顶层列表。搜索框按标题与步骤文字过滤，没有结果给空态。
 */
export function GuidePanel() {
  const { t } = useTranslation();
  const [tab, setTab] = useState<"guide" | "shortcuts">("guide");
  const [query, setQuery] = useState("");
  const [open, setOpen] = useState<GuideEntryId | null>(null);
  const needle = query.trim().toLowerCase();

  const entries = GUIDE_ENTRIES.map((id) => ({
    id,
    title: t(`panel.${id}`),
    steps: guideSteps(id, t),
  })).filter((entry) => hit(needle, entry.title) || entry.steps.some((step) => hit(needle, step)));
  // 展开着的那条被搜索词滤掉了，就当没展开
  const expanded = entries.find((entry) => entry.id === open)?.id ?? null;
  const shortcutRows = [...EDITOR_SHORTCUTS, ...SLIDESHOW_SHORTCUTS].filter((item) =>
    hit(needle, t(`panel.shortcut.${item.id}`)),
  );

  return (
    <div className="flex min-h-0 w-full flex-col">
      <div role="tablist" className="grid h-8 shrink-0 grid-cols-2">
        <PanelTab
          label={t("panel.guide")}
          selected={tab === "guide"}
          onSelect={() => setTab("guide")}
        />
        <PanelTab
          label={t("panel.shortcuts")}
          selected={tab === "shortcuts"}
          onSelect={() => setTab("shortcuts")}
        />
      </div>
      <div className="px-4 pt-3">
        <SearchBox placeholder={t("panel.search")} value={query} onChange={setQuery} />
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto pb-4">
        {tab === "guide" ? (
          <div className="px-4">
            {/* 面包屑：首页图标回到顶层列表（收起全部条目） */}
            <div className="flex h-8 items-center gap-1 text-muted-foreground">
              <button
                type="button"
                title={t("panel.home")}
                aria-label={t("panel.home")}
                aria-disabled={expanded === null}
                onClick={() => setOpen(null)}
                className="flex h-5 w-5 items-center justify-center rounded-sm text-foreground hover:bg-secondary hover:text-primary"
              >
                <Icon name="home" size={14} />
              </button>
              <Icon name="chevronRight" size={10} className="text-tertiary" />
              {expanded && (
                <span className="truncate text-xs text-foreground">{t(`panel.${expanded}`)}</span>
              )}
            </div>
            <h3 className="text-base font-semibold text-foreground">{t("panel.howToTitle")}</h3>
            {entries.length === 0 ? (
              <p className="mt-3 text-sm text-muted-foreground">
                {t("panel.noResults", { query: query.trim() })}
              </p>
            ) : (
              <ul className="mt-3 text-sm text-foreground">
                {entries.map((entry) => {
                  const isOpen = entry.id === expanded;
                  return (
                    <li key={entry.id} className="mt-1 first:mt-0">
                      <button
                        type="button"
                        aria-expanded={isOpen}
                        aria-controls={`guide-steps-${entry.id}`}
                        onClick={() => setOpen(isOpen ? null : entry.id)}
                        className={cn(
                          "flex w-full items-center gap-2 rounded-md px-1.5 py-1 text-left hover:bg-secondary",
                          isOpen && "bg-accent text-primary",
                        )}
                      >
                        <span
                          className={cn(
                            "h-1 w-1 shrink-0 rounded-full",
                            isOpen ? "bg-primary" : "bg-foreground",
                          )}
                        />
                        <span className="min-w-0 flex-1">{entry.title}</span>
                        <Icon
                          name="caretDown"
                          size={12}
                          className={cn(
                            "shrink-0 text-tertiary transition-transform",
                            !isOpen && "-rotate-90",
                          )}
                        />
                      </button>
                      {isOpen && (
                        <ol
                          id={`guide-steps-${entry.id}`}
                          className="mb-1 ml-2 mt-1 border-l border-border pl-4"
                        >
                          {entry.steps.map((step, index) => (
                            <li key={index} className="mt-2 text-xs leading-5 first:mt-0">
                              <span className="mr-1.5 font-medium text-primary">{index + 1}.</span>
                              {step}
                            </li>
                          ))}
                        </ol>
                      )}
                    </li>
                  );
                })}
              </ul>
            )}
          </div>
        ) : shortcutRows.length === 0 ? (
          <p className="px-4 pt-3 text-sm text-muted-foreground">
            {t("panel.noResults", { query: query.trim() })}
          </p>
        ) : (
          <ShortcutList shortcuts={shortcutRows} />
        )}
      </div>
    </div>
  );
}

/** 样式面板：三个标签——样式（对当前选中元素改填充、线条、阴影、文字；连接线再多出线型与箭头）、
 *  页面（尺寸 / 方向 / 背景色）、主题（把内置主题一键套到当前页）。 */
export function StylePanel() {
  const { t } = useTranslation();
  const { scene, themes, theme, applyTheme, fonts, loadFonts, page, setStyle, setTextStyle } =
    useEditorActions();
  const [tab, setTab] = useState<"style" | "page" | "theme">("style");
  const tabs = ["style", "page", "theme"] as const;
  const selection = scene?.selection;
  const focus = selection ? scene?.items.find((item) => item.id === selection.ids[0]) : undefined;

  let body: ReactNode;
  if (tab === "page") {
    body = scene ? <PageSettings page={scene.page} onChange={page} /> : null;
  } else if (tab === "theme") {
    body = <ThemeList themes={themes} active={theme} onPick={applyTheme} />;
  } else if (focus) {
    body = (
      <ElementStyle
        focus={focus}
        fonts={fonts}
        setStyle={setStyle}
        setTextStyle={setTextStyle}
        onOpenFonts={loadFonts}
      />
    );
  } else {
    body = (
      <p className="rounded-md bg-secondary px-3 py-2 text-xs text-muted-foreground">
        {t("panel.noSelection")}
      </p>
    );
  }

  return (
    <div className="flex min-h-0 w-full flex-col">
      <div role="tablist" className="grid h-8 shrink-0 grid-cols-3">
        {tabs.map((id) => (
          <PanelTab
            key={id}
            label={t(`panel.${id}`)}
            selected={id === tab}
            onSelect={() => setTab(id)}
          />
        ))}
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto px-4 pb-4 pt-3">{body}</div>
    </div>
  );
}

/** 样式标签：对第一个选中元素改填充、线条、阴影、文字；连接线再多出线型与箭头。 */
function ElementStyle({
  focus,
  fonts,
  setStyle,
  setTextStyle,
  onOpenFonts,
}: {
  focus: RenderItem;
  fonts: string[];
  setStyle: EditorActions["setStyle"];
  setTextStyle: EditorActions["setTextStyle"];
  onOpenFonts: () => void;
}) {
  const { t } = useTranslation();
  const m = (id: string) => t(`panel.option.${id}`);
  const style = (patch: Parameters<typeof styleChange>[0]) => setStyle(styleChange(patch));
  const text = (patch: Parameters<typeof textStylePatch>[0]) => setTextStyle(textStylePatch(patch));
  const textStyle = focus.text[0]?.style;
  const fontSize = textStyle?.font_size ?? 10;
  const fontFamily = textStyle?.font_family ?? "";
  const isShape = focus.kind === "shape";
  const isConnector = focus.kind === "connector";
  // 文本框与图形里的文字才需要文字样式；连接线标注在加上文字后也能调
  const hasText = focus.text.length > 0;
  const listOptions = [
    { value: "none" as const, label: t("panel.listNone") },
    { value: "bullet" as const, label: t("panel.bullet") },
    { value: "decimal" as const, label: t("panel.decimal") },
  ];

  return (
    <>
      {isShape && (
        <Section title={t("panel.fill")}>
          <Choices
            value={focus.fill === null ? "none" : "solid"}
            onPick={(kind) =>
              // 切到「纯色」先给默认的白色（文档调色板的第一格）
              style({
                fill:
                  kind === "none"
                    ? { kind: "none", color: null }
                    : { kind: "solid", color: documentColors.palette[0] },
              })
            }
            options={[
              { value: "none", label: m("noFill") },
              { value: "solid", label: m("solidFill") },
            ]}
          />
          {focus.fill !== null && (
            <Swatches onPick={(color) => style({ fill: { kind: "solid", color } })} />
          )}
        </Section>
      )}
      <Section title={t("panel.line")}>
        <Choices
          value={focus.stroke_width === 0 ? "none" : "line"}
          onPick={(kind) =>
            style({ stroke: strokePatch({ width: kind === "none" ? 0 : LINE_WIDTHS[0] }) })
          }
          options={[
            { value: "none", label: m("noLine") },
            { value: "line", label: m("line") },
          ]}
        />
        {focus.stroke_width > 0 && (
          <>
            <Swatches onPick={(color) => style({ stroke: strokePatch({ color }) })} />
            <div className="mt-2">
              <Choices
                options={LINE_WIDTHS.map((value) => ({ value, label: `${value}pt` }))}
                value={focus.stroke_width}
                onPick={(width) => style({ stroke: strokePatch({ width }) })}
              />
            </div>
            <div className="mt-2">
              <Choices
                options={LINE_DASHES.map((dash) => ({ value: dash.value, label: m(dash.id) }))}
                value={focus.dash}
                onPick={(dash) => style({ stroke: strokePatch({ dash }) })}
              />
            </div>
          </>
        )}
      </Section>
      {isShape && (
        <Section title={t("panel.shadow")}>
          <ShadowChoices value={focus.shadow} onPick={(shadow) => style({ shadow })} />
        </Section>
      )}
      {hasText && (
        <Section title={t("panel.text")}>
          <div className="text-xs text-tertiary">{t("panel.fontFamily")}</div>
          <select
            aria-label={t("panel.fontFamily")}
            value={fontFamily}
            // 系统字体列表第一次展开时才取
            onPointerDown={onOpenFonts}
            onFocus={onOpenFonts}
            onChange={(event) => text({ font_family: event.target.value })}
            className="mt-1 h-6 w-full rounded-sm border border-border bg-background px-1.5 text-xs text-foreground outline-none focus:border-primary"
          >
            {/* 当前字体不在系统字体列表里（系统没装）也要有一项，免得下拉显示空白 */}
            {fontFamily && !fonts.includes(fontFamily) && (
              <option value={fontFamily}>{fontFamily}</option>
            )}
            {fonts.map((name) => (
              <option key={name} value={name}>
                {name}
              </option>
            ))}
          </select>
          <div className="mt-2 flex items-center gap-1">
            <span className="text-xs text-foreground">{t("panel.fontSize")}</span>
            <button
              type="button"
              aria-label={t("panel.fontDecrease")}
              onClick={() => text({ font_size: Math.max(FONT_STEP, fontSize - FONT_STEP) })}
              className="h-5 w-5 rounded-sm border border-border text-xs hover:border-primary"
            >
              −
            </button>
            <span className="w-6 text-center text-xs">{fontSize}</span>
            <button
              type="button"
              aria-label={t("panel.fontIncrease")}
              onClick={() => text({ font_size: fontSize + FONT_STEP })}
              className="h-5 w-5 rounded-sm border border-border text-xs hover:border-primary"
            >
              +
            </button>
          </div>
          <div className="mt-2 text-xs text-tertiary">{t("panel.fontColor")}</div>
          <Swatches onPick={(color) => text({ color })} />
          <div className="mt-2 flex gap-1">
            <Toggle
              label={t("panel.bold")}
              active={!!textStyle?.bold}
              onToggle={() => text({ bold: !textStyle?.bold })}
            />
            <Toggle
              label={t("panel.italic")}
              active={!!textStyle?.italic}
              onToggle={() => text({ italic: !textStyle?.italic })}
            />
            <Toggle
              label={t("panel.underline")}
              active={!!textStyle?.underline}
              onToggle={() => text({ underline: !textStyle?.underline })}
            />
            <Toggle
              label={t("panel.superscript")}
              active={textStyle?.script === "superscript"}
              onToggle={() =>
                text({ script: textStyle?.script === "superscript" ? "none" : "superscript" })
              }
            />
            <Toggle
              label={t("panel.subscript")}
              active={textStyle?.script === "subscript"}
              onToggle={() =>
                text({ script: textStyle?.script === "subscript" ? "none" : "subscript" })
              }
            />
          </div>
          <div className="mt-2 flex items-center justify-between">
            <span className="text-xs text-tertiary">{t("panel.highlight")}</span>
            {!!textStyle?.highlight && (
              <button
                type="button"
                onClick={() => text({ highlight: { color: null } })}
                className="text-xs text-primary hover:underline"
              >
                {t("panel.noHighlight")}
              </button>
            )}
          </div>
          <Swatches
            colors={documentColors.highlight.presets}
            onPick={(color) => text({ highlight: { color } })}
          />
          <div className="mt-2">
            <Choices
              options={ALIGNS.map((align) => ({
                value: align.value,
                label: m(`align.${align.id}`),
              }))}
              value={textStyle?.align}
              onPick={(align) => text({ align })}
            />
          </div>
          <div className="mt-2 text-xs text-tertiary">{t("panel.lineHeight")}</div>
          <Choices
            options={LINE_HEIGHTS.map((value) => ({ value, label: String(value) }))}
            value={textStyle?.line_height}
            onPick={(line_height) => text({ line_height })}
          />
          <div className="mt-2 text-xs text-tertiary">{t("panel.list")}</div>
          <Choices
            options={listOptions}
            value={textStyle?.list}
            onPick={(list) => text({ list })}
          />
        </Section>
      )}
      {isConnector && (
        <Section title={t("panel.connector")}>
          <Choices
            options={CONNECTOR_KINDS.map((kind) => ({
              value: kind.value,
              label: m(`connectorKind.${kind.id}`),
            }))}
            value={focus.connector_kind ?? undefined}
            onPick={(connector_kind) => style({ connector_kind })}
          />
          <div className="mt-2 text-xs text-tertiary">{t("panel.startArrow")}</div>
          <Choices
            options={ARROWS.map((a) => ({ value: a.value, label: m(`arrow.${a.id}`) }))}
            value={focus.begin_arrow ?? undefined}
            onPick={(begin_arrow) => style({ begin_arrow })}
          />
          <div className="mt-2 text-xs text-tertiary">{t("panel.endArrow")}</div>
          <Choices
            options={ARROWS.map((a) => ({ value: a.value, label: m(`arrow.${a.id}`) }))}
            value={focus.end_arrow ?? undefined}
            onPick={(end_arrow) => style({ end_arrow })}
          />
        </Section>
      )}
    </>
  );
}

/** 页面标签：纸型 + 方向、精确宽高、背景色。 */
function PageSettings({
  page,
  onChange,
}: {
  page: PageSummary;
  onChange: (action: PageAction) => void;
}) {
  const { t } = useTranslation();
  const preset = matchPreset(page.width, page.height);
  // 对不上纸型的自定义尺寸：方向按长边在哪侧算
  const orientation: Orientation =
    preset?.orientation ?? (page.width >= page.height ? "landscape" : "portrait");
  const resize = (width: number, height: number) => onChange({ kind: "resize", width, height });

  return (
    <>
      <Section title={t("panel.pageSize")}>
        <Choices
          options={PAGE_PRESETS.map(({ id }) => ({ value: id, label: id }))}
          value={preset?.id}
          onPick={(id) => {
            const size = presetSize(id, orientation);
            resize(size.width, size.height);
          }}
        />
      </Section>
      <Section title={t("panel.orientation")}>
        <Choices
          options={[
            { value: "landscape", label: t("panel.landscape") },
            { value: "portrait", label: t("panel.portrait") },
          ]}
          value={orientation}
          onPick={(next) => {
            if (preset) {
              const size = presetSize(preset.id, next);
              resize(size.width, size.height);
            } else if (next !== orientation) {
              resize(page.height, page.width);
            }
          }}
        />
      </Section>
      <Section title={t("panel.pageCustom")}>
        <div className="flex flex-col gap-1">
          <NumberField
            label={t("common.width")}
            value={Math.round(page.width)}
            min={50}
            max={MAX_PAGE_SIZE}
            onCommit={(width) => resize(width, page.height)}
          />
          <NumberField
            label={t("common.height")}
            value={Math.round(page.height)}
            min={50}
            max={MAX_PAGE_SIZE}
            onCommit={(height) => resize(page.width, height)}
          />
        </div>
      </Section>
      <Section title={t("panel.background")}>
        <div role="group" className="grid grid-cols-10 gap-1">
          <button
            type="button"
            title={t("panel.backgroundNone")}
            aria-label={t("panel.backgroundNone")}
            aria-pressed={page.background === null}
            onClick={() => onChange({ kind: "background", color: null })}
            className={cn(
              "h-5 w-5 rounded-sm border bg-background hover:ring-1 hover:ring-primary",
              page.background === null && "border-primary",
            )}
          >
            <span className="mx-auto block h-px w-3 rotate-45 bg-foreground" />
          </button>
          {documentColors.palette.map((color) => (
            <button
              key={color}
              type="button"
              title={color}
              aria-label={color}
              aria-pressed={page.background === color}
              onClick={() => onChange({ kind: "background", color })}
              className={cn(
                "h-5 w-5 rounded-sm border border-border hover:ring-1 hover:ring-primary",
                page.background === color && "border-primary",
              )}
            >
              <span className="block h-full w-full rounded-sm" style={{ backgroundColor: color }} />
            </button>
          ))}
        </div>
      </Section>
    </>
  );
}

/** 主题标签：内置主题两列排开，点一下套到当前页；当前套用的那个高亮。 */
function ThemeList({
  themes,
  active,
  onPick,
}: {
  themes: ThemeSummary[];
  active: string | null;
  onPick: (theme: string) => void;
}) {
  const { t } = useTranslation();
  return (
    <>
      <p className="text-xs text-muted-foreground">{t("panel.themeHint")}</p>
      <div role="list" className="mt-3 grid grid-cols-2 gap-2">
        {themes.map((item) => {
          const label = t(`theme.${item.id}`);
          const selected = item.id === active;
          return (
            <div role="listitem" key={item.id}>
              <button
                type="button"
                title={label}
                aria-pressed={selected}
                onClick={() => onPick(item.id)}
                className={cn(
                  "flex w-full flex-col items-center gap-1 rounded-md border p-2 hover:border-primary",
                  selected ? "border-primary bg-accent" : "border-border",
                )}
              >
                <ThemePreview theme={item} size="lg" />
                <span className="text-xs text-foreground">{label}</span>
              </button>
            </div>
          );
        })}
      </div>
    </>
  );
}
