import { styleSelection } from "@/lib/styleSelection";
import { PageGuide, matchesPageGuide } from "./PageGuide";
import {WorkspaceGuide} from "./WorkspaceGuide";
import type {ChartSpec} from "@/lib/chartSpec";
import { PropertyColor, PropertyPercent } from "@/components/PropertyFields";
import { useMemo, useState, type KeyboardEvent, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import type { TFunction } from "i18next";

import { Icon } from "@/components/icons/Icon";
import { ShadowChoices } from "@/components/ShadowChoices";
import {
  FillEditor,
  LineEditor,
  ShadowKindChoices,
} from "@/components/StyleControls";
import { NumberField } from "@/components/ui/NumberField";
import {
  STYLE_TABS,
  strokePatch,
  styleChange,
  useEditorActions,
  type StyleTab,
} from "@/lib/editorActions";
import { useImageAsset } from "@/lib/imageSources";
import {
  selectedShadow,
  offsetToPolar,
  polarToOffset,
  shadowKindOf,
  withShadowKind,
} from "@/lib/shadowKinds";
import {
  EDITOR_SHORTCUTS,
  workspaceShortcuts,
  SLIDESHOW_SHORTCUTS,
  formatCombo,
  groupShortcuts,
  isMacPlatform,
  type Shortcut,
} from "@/lib/shortcuts";
import { selectionCaps, styleCaps } from "@/lib/selectionCaps";
import { SHADOW_PRESETS, shadowPresetPatch } from "@/lib/shadowPresets";
import {
  LINE_WIDTHS,
  STANDARD_COLORS,
  mergeStroke,
  round2,
  toOpacity,
  toTransparency,
} from "@/lib/styleOptions";
import type { Arrowhead } from "@/lib/types/bindings/Arrowhead";
import type { Fill } from "@/lib/types/bindings/Fill";
import type { Shadow } from "@/lib/types/bindings/Shadow";
import type { ShadowPatch } from "@/lib/types/bindings/ShadowPatch";
import type { StrokePatch } from "@/lib/types/bindings/StrokePatch";
import { cn } from "@/lib/utils";

/** 右侧面板顶部的标签：等宽，选中项品牌蓝文字 + 2px 下划线；左右方向键在标签间切换。 */
function PanelTab({
  label,
  selected,
  onSelect,
  onKeyDown,
  underline = true,
}: {
  underline?: boolean;
  label: string;
  selected: boolean;
  onSelect: () => void;
  onKeyDown?: (event: KeyboardEvent<HTMLButtonElement>) => void;
}) {
  return (
    <button
      type="button"
      role="tab"
      aria-selected={selected}
      tabIndex={selected ? 0 : -1}
      onClick={onSelect}
      onKeyDown={onKeyDown}
      className={cn(
        "relative flex h-full flex-1 items-center justify-center text-xs outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-primary",
        selected ? "font-semibold text-primary" : "text-foreground",
      )}
    >
      {label}
      {selected && underline && <span className="absolute inset-x-6 bottom-0 h-0.5 rounded-full bg-primary" />}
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
    <label className="flex h-guide-search items-center gap-1.5 rounded-md border border-panel-line px-2 text-tertiary hover:border-tertiary focus-within:border-primary">
      <Icon name="search" size={15} strokeWidth={2.5} className="text-current" />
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


/** 面板里的分区：小标题 + 控件。 */
function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="mt-4 first:mt-0">
      <h3 className="text-xs font-medium text-foreground">{title}</h3>
      <div className="mt-2">{children}</div>
    </section>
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
function WorkspaceShortcuts({needle}:{needle:string}) {
  const {t}=useTranslation();
  const category=useEditorActions().scene?.doc?.workspace?.category;
  const rows=[...workspaceShortcuts(category),...SLIDESHOW_SHORTCUTS].filter(row=>hit(needle,t(`panel.shortcut.${row.id}`)));
  return rows.length?<ShortcutList shortcuts={rows}/>:<p className="p-4">{t("panel.noResults",{query:needle})}</p>;
}

export function GuidePanel({insertChart}:{insertChart?:(spec:ChartSpec)=>void}={}) {
  const ws=useEditorActions().scene?.doc?.workspace;
  if(ws&&insertChart)return <WorkspaceGuide ws={ws} insertChart={insertChart} Shortcuts={WorkspaceShortcuts}/>;
  return <DefaultGuide/>;
}
function DefaultGuide() {
  const { t } = useTranslation();
  const [tab, setTab] = useState<"guide" | "shortcuts">("guide");
  const [query, setQuery] = useState("");
  const [open, setOpen] = useState<GuideEntryId | null>(null);
  const [pages, setPages] = useState(false);
  const needle = query.trim().toLowerCase();

  const showPages = matchesPageGuide(t, needle);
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
      <div role="tablist" className="grid h-8 box-content shrink-0 grid-cols-2 border-b border-panel-line">
        <PanelTab
          underline={false}
          label={t("panel.guide")}
          selected={tab === "guide"}
          onSelect={() => setTab("guide")}
        />
        <PanelTab
          underline={false}
          label={t("panel.shortcuts")}
          selected={tab === "shortcuts"}
          onSelect={() => setTab("shortcuts")}
        />
      </div>
      <div className="px-4 pt-4">
        <SearchBox placeholder={t("panel.search")} value={query} onChange={setQuery} />
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto pb-4">
        {tab === "guide" ? (
          <div className="px-4">
            {/* 面包屑：首页图标回到顶层列表（收起全部条目） */}
            <div className="mt-4 flex h-6 items-center gap-1 font-medium text-foreground">
              <button
                type="button"
                title={t("panel.home")}
                aria-label={t("panel.home")}
                aria-disabled={!pages && expanded === null && !query}
                onClick={() => { setOpen(null); setPages(false); setQuery(""); }}
                className="flex size-6 items-center justify-center rounded-sm text-ribbon-ink hover:bg-secondary hover:text-primary"
              >
                <Icon name="home" size={17} className="text-current" strokeWidth={2.5} />
              </button>
              <Icon name="chevronRight" size={10} className="text-tertiary" />
              {!pages && !expanded && <span>{t("panel.howToTitle")}</span>}
              {pages && <span>{t("ribbon.groups.pageSetup")}</span>}
              {expanded && (
                <span className="truncate text-xs text-foreground">{t(`panel.${expanded}`)}</span>
              )}
            </div>
            <h3 className="mt-4 text-sm font-bold text-foreground">{t(pages ? "ribbon.groups.pageSetup" : "panel.howToTitle")}</h3>
            {pages ? <PageGuide needle={needle} /> : entries.length === 0 && !showPages ? (
              <p className="mt-3 text-sm text-muted-foreground">
                {t("panel.noResults", { query: query.trim() })}
              </p>
            ) : (
              <ul className="mt-3 text-xs font-medium text-foreground">
                {entries.map((entry) => {
                  const isOpen = entry.id === expanded;
                  return (
                    <li key={entry.id}>
                      <button
                        type="button"
                        aria-expanded={isOpen}
                        aria-controls={`guide-steps-${entry.id}`}
                        onClick={() => setOpen(isOpen ? null : entry.id)}
                        className={cn(
                          "flex min-h-8 w-full items-center gap-1.5 rounded-sm pl-0.5 py-1 text-left hover:bg-secondary hover:text-primary",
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
            {!pages && showPages && (
              <button type="button" className="mt-3 flex w-full items-center justify-between rounded-md px-1.5 py-2 text-sm hover:bg-secondary"
                onClick={() => { setOpen(null); setPages(true); setQuery(""); }}>
                {t("ribbon.groups.pageSetup")}
                <Icon name="chevronRight" size={12} />
              </button>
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

/** 选择集与改样式的动作：回显取选择集末尾的元素，每次改动都记成「上次使用的值」（与功能区一致）。 */
function usePanelStyle() {
  const { scene, setStyle, rememberLastUsed, lastUsed, theme, themeColors, themeFills, themeLine } =
    useEditorActions();
  const sel = selectionCaps(scene);
  const stroke = lastUsed.stroke;
  return {
    sel,
    caps: styleCaps(sel),
    themeColors: theme === null ? [] : themeColors,
    setFill: (next: Fill) => {
      setStyle(styleChange({ fill: next }));
      rememberLastUsed({ fill: next });
    },
    setShadow: (next: ShadowPatch) => {
      setStyle(styleChange({ shadow: next }));
      rememberLastUsed({ shadow: next });
    },
    setArrow: (end: "begin" | "end", arrow: Arrowhead) => {
      setStyle(styleChange(end === "begin" ? { begin_arrow: arrow } : { end_arrow: arrow }));
    },
    /** 只改几个字段：下发的只有改动的字段，「上次使用的线条」记的是回显对象改完的整套。 */
    patchStroke: (patch: Partial<StrokePatch>) => {
      setStyle(styleChange({ stroke: strokePatch(patch) }));
      const current = styleSelection(sel).stroke;
      if (current.width !== null) rememberLastUsed({ stroke: mergeStroke(current, patch) });
    },
    fallbackColor: lastUsed.fill?.color ?? themeFills[0] ?? "",
    fallbackForeground: themeLine,
    fallbackWidth: stroke?.width && stroke.width > 0 ? stroke.width : LINE_WIDTHS[1],
    fallbackLineColor: stroke?.color ?? themeLine,
  };
}

/** 填充页签：填充类型（六种竖排选项）→ 色板 → 亮度 → 透明度；渐变多出起始 / 终止颜色与角度，
 *  图案 / 纹理多出样式网格与前景 / 背景色切换。
 *  选中图片时改显图片的原始尺寸与「替换图片」——图片没有填充，它本身就是内容。 */
function FillTab() {
  const { t } = useTranslation();
  const { sel, caps, setFill, themeColors, fallbackColor, fallbackForeground } = usePanelStyle();
  const { replaceImage, setStyle } = useEditorActions();
  const summary = styleSelection(sel);
  const focus = summary.fillItem ?? sel.focus;
  // 图片的像素尺寸（显示用）：取画布已经在用的那份资源
  const imageAsset = useImageAsset(focus?.kind === "image" ? focus.href : null);
  if (focus?.kind === "image") {
    return (
      <Section title={t("image.section")}>
        <div className="text-xs text-tertiary">
          {imageAsset
            ? t("image.size", { width: imageAsset.width, height: imageAsset.height })
            : t("image.sizeUnknown")}
        </div>
        <button
          type="button"
          onClick={() => replaceImage(focus.id)}
          className="mt-2 rounded-sm border border-border px-2 py-0.5 text-xs text-foreground hover:border-primary"
        >
          {t("image.replace")}
        </button>
      </Section>
    );
  }
  return (
    <FillEditor
      key={focus?.id}
      value={summary.fillItem ? summary.fill : null}
      mixed={summary.mixedFill}
      mixedOpacity={summary.fillOpacityMixed}
      hasFill={summary.hasFill}
      onOpacity={sel.count > 1 ? fill_opacity => setStyle(styleChange({ fill_opacity })) : undefined}
      fallbackColor={fallbackColor}
      fallbackForeground={fallbackForeground}
      themeColors={themeColors}
      standardColors={STANDARD_COLORS}
      disabled={!caps.fill}
      kindControl="segments"
      onChange={setFill}
    />
  );
}

/** 线条页签：无线条 / 线条 → 颜色 → 粗细 → 线型 → 透明度（选择集里有连接线时多出两端的箭头）。
 *  选中的图形有自定义连接点时多出「连接点」分区（一键重置）。 */
function LineTab() {
  const { t } = useTranslation();
  const { scene, editPorts } = useEditorActions();
  const { sel, caps, patchStroke, setArrow, themeColors, fallbackWidth, fallbackLineColor } =
    usePanelStyle();
  const focus = sel.focus;
  const portCount =
    focus?.kind === "shape"
      ? (scene?.custom_ports ?? []).filter((dot) => dot.element === focus.id).length
      : 0;
  const { setStyle } = useEditorActions();
  const { arrows, canStyleConnector, connectorKind, stroke, mixed } = styleSelection(sel);
  const kindSection =
    arrows ? (
      <Section title={t("panel.lineKind")}>
        <div role="radiogroup" aria-label={t("panel.lineKind")} className="flex flex-col items-start gap-0.5">
          {(["straight", "curved", "orthogonal", "freehand", "bezier"] as const).map((kind) => (
            <button
              key={kind}
              type="button"
              disabled={!canStyleConnector}
              aria-pressed={connectorKind === kind}
              onClick={() => setStyle(styleChange({ connector_kind: kind }))}
              className={cn(
                "h-6 w-full rounded-sm px-2 text-left text-xs disabled:opacity-60",
                connectorKind === kind
                  ? "bg-accent text-primary"
                  : "text-foreground hover:bg-secondary",
              )}
            >
              {t(`ribbon.lineTypes.${kind}`)}
            </button>
          ))}
        </div>
      </Section>
    ) : null;
  return (
    <>
      <LineEditor
        panel key={focus?.id}
        value={sel.count ? stroke : null}
        mixed={mixed}
      fallbackColor={fallbackLineColor}
      fallbackWidth={fallbackWidth}
      themeColors={themeColors}
      standardColors={STANDARD_COLORS}
      disabled={!caps.line}
        arrows={arrows}
        arrowsDisabled={!canStyleConnector}
        onChange={patchStroke}
        onArrowChange={setArrow}
      />
      {kindSection}
      {portCount > 0 && focus && (
        <Section title={t("ports.section")}>
          <button
            type="button"
            onClick={() => editPorts({ kind: "reset", id: focus.id })}
            className="h-7 w-full rounded-sm border border-border text-xs text-foreground hover:border-primary"
          >
            {t("ports.reset")}
          </button>
        </Section>
      )}
    </>
  );
}

/** 阴影模糊半径与偏移的范围（pt）；距离与角度（内阴影 / 透视阴影的参数）各自的范围。 */
const SHADOW_BLUR_MAX = 100;
const SHADOW_OFFSET_MAX = 200;
const SHADOW_DISTANCE_MAX = 200;
const SHADOW_ANGLE_MAX = 359;

/** 第一个阴影预置（右下阴影）的五个值：没有阴影时自定义从它起步。 */
const FIRST_PRESET: Shadow = (() => {
  const first = shadowPresetPatch(SHADOW_PRESETS[0].id);
  return first.kind === "set"
    ? first
    : { color: "", opacity: 1, blur: 0, offset_x: 0, offset_y: 0, shadow_kind: "outer" };
})();

/**
 * 阴影页签：预置（外阴影）+ 自定义（颜色、透明度、模糊，偏移按种类给——向外投影是
 * X / Y 偏移，内阴影 / 透视阴影是距离 + 角度）+ 种类（向外投影 / 内阴影 / 透视阴影）。
 */
function ShadowTab() {
  const { t } = useTranslation();
  const { sel, caps, setShadow,themeColors } = usePanelStyle();
  const {focus,shadow,mixed,kindMixed} = selectedShadow(sel);
  const off = !caps.shadow;
  const kind = shadowKindOf(shadow);
  // 没有阴影时在「右下阴影」的基础上改：动任何一个自定义项都会得到一个阴影
  const base: Shadow = shadow ?? FIRST_PRESET;
  const edit = (patch: Partial<Shadow>) => setShadow({ kind: "set", ...base, ...patch });
  const polar = offsetToPolar(base.offset_x, base.offset_y);
  const editPolar = (patch: { distance?: number; angle?: number }) =>
    edit(
      polarToOffset(
        patch.distance ?? polar.distance,
        patch.angle ?? polar.angle,
      ),
    );
  return (
    <>
      <Section title={t("panel.shadow")}>
        <ShadowChoices value={shadow} mixed={mixed} disabled={off} onPick={setShadow} className="px-0" />
      </Section>
      <Section title={t("panel.customShadow")}>
        <div className={cn("flex flex-col gap-3", off && "pointer-events-none opacity-60")}>
          <fieldset disabled={off} key={focus?.id} className="min-w-0 px-1">
          <PropertyColor color={base.color} themeColors={themeColors} onPick={color=>edit({color})}/>
          <PropertyPercent label={t("ribbon.style.transparency")} value={toTransparency(base.opacity)} onCommit={percent=>edit({opacity:toOpacity(percent)})}/>
          </fieldset>
          <div className="flex flex-col gap-1.5">
            <NumberField
              label={t("panel.blur")}
              value={round2(base.blur)}
              min={0}
              max={SHADOW_BLUR_MAX}
              suffix="pt"
              disabled={off}
              onCommit={(blur) => edit({ blur })}
            />
            {kind === "outer" ? (
              <>
                <NumberField
                  label={t("panel.offsetX")}
                  value={round2(base.offset_x)}
                  min={-SHADOW_OFFSET_MAX}
                  max={SHADOW_OFFSET_MAX}
                  suffix="pt"
                  disabled={off}
                  onCommit={(offset_x) => edit({ offset_x })}
                />
                <NumberField
                  label={t("panel.offsetY")}
                  value={round2(base.offset_y)}
                  min={-SHADOW_OFFSET_MAX}
                  max={SHADOW_OFFSET_MAX}
                  suffix="pt"
                  disabled={off}
                  onCommit={(offset_y) => edit({ offset_y })}
                />
              </>
            ) : (
              <>
                <NumberField
                  label={t("panel.shadowDistance")}
                  value={round2(polar.distance)}
                  min={0}
                  max={SHADOW_DISTANCE_MAX}
                  suffix="pt"
                  disabled={off}
                  onCommit={(distance) => editPolar({ distance })}
                />
                <NumberField
                  label={t("panel.shadowAngle")}
                  value={round2(polar.angle)}
                  min={0}
                  max={SHADOW_ANGLE_MAX}
                  suffix="°"
                  disabled={off}
                  onCommit={(angle) => editPolar({ angle })}
                />
              </>
            )}
          </div>
        </div>
      </Section>
      <Section title={t("panel.shadowKind")}>
        <ShadowKindChoices
          value={kindMixed ? null : kind}
          disabled={off}
          onPick={(next) => setShadow(withShadowKind(shadow, next))}
        />
      </Section>
    </>
  );
}

/**
 * 样式面板：三个等宽页签——填充 / 线条 / 阴影。控件常驻：没选中元素时整块置灰；
 * 选择集里没有这一类元素时（只选了连接线时的填充与阴影）也置灰。
 */
export function StylePanel({
  children,
  tab,
  onTabChange,
}: {
  children?: ReactNode;
  tab: StyleTab;
  onTabChange: (tab: StyleTab) => void;
}) {
  const { t } = useTranslation();
  /** 左右方向键 / Home / End 在页签间切换，焦点跟着走。 */
  const onTabKey = (event: KeyboardEvent<HTMLButtonElement>) => {
    const index = STYLE_TABS.indexOf(tab);
    const last = STYLE_TABS.length - 1;
    const next =
      event.key === "ArrowRight"
        ? index >= last
          ? 0
          : index + 1
        : event.key === "ArrowLeft"
          ? index <= 0
            ? last
            : index - 1
          : event.key === "Home"
            ? 0
            : event.key === "End"
              ? last
              : null;
    const target = next === null ? undefined : STYLE_TABS[next];
    if (!target) return;
    event.preventDefault();
    onTabChange(target);
    const tabs = event.currentTarget.parentElement?.querySelectorAll<HTMLButtonElement>('[role="tab"]');
    if (next !== null) tabs?.[next]?.focus();
  };
  return (
    <div className="flex min-h-0 w-full flex-col">
      <div role="tablist" className="grid h-8 shrink-0 grid-cols-3 border-b border-border">
        {STYLE_TABS.map((id) => (
          <PanelTab
            key={id}
            label={t(`panel.${id}`)}
            selected={id === tab}
            onSelect={() => onTabChange(id)}
            underline={false}
            onKeyDown={onTabKey}
          />
        ))}
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto" key={tab}>
        <div className="px-4 pb-4 pt-2" data-style-tab={tab}>
          {tab === "fill" ? <FillTab /> : tab === "line" ? <LineTab /> : <ShadowTab />}
        </div>
        {children && <div className="border-t border-border">{children}</div>}
      </div>
    </div>
  );
}
