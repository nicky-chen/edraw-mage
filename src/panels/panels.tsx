import { useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";

import { Icon } from "@/components/icons/Icon";
import documentColors from "@/lib/documentColors.json";
import { strokePatch, styleChange, textStylePatch, useEditorActions } from "@/lib/editorActions";
import type { Arrowhead } from "@/lib/types/bindings/Arrowhead";
import type { ConnectorKind } from "@/lib/types/bindings/ConnectorKind";
import type { DashStyle } from "@/lib/types/bindings/DashStyle";
import type { RenderItem } from "@/lib/types/bindings/RenderItem";
import type { TextAlign } from "@/lib/types/bindings/TextAlign";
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

function SearchBox({ placeholder }: { placeholder: string }) {
  return (
    <label className="flex h-7 items-center gap-1.5 rounded-sm border border-border px-2 text-tertiary focus-within:border-primary">
      <Icon name="search" size={14} />
      <input
        type="search"
        placeholder={placeholder}
        aria-label={placeholder}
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

/** 色板：圆角色块。 */
function Swatches({ onPick }: { onPick: (color: string) => void }) {
  return (
    <div role="group" className="mt-2 grid grid-cols-10 gap-1">
      {documentColors.palette.map((color) => (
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

/** 操作指南面板：指南 / 快捷键两个标签。 */
export function GuidePanel() {
  const { t } = useTranslation();
  const [tab, setTab] = useState<"guide" | "shortcuts">("guide");
  const shortcutIds = ["new", "undo", "redo", "copy", "paste", "selectAll"];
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
        <SearchBox placeholder={t("panel.search")} />
      </div>
      {tab === "guide" ? (
        <div className="px-4">
          <div className="flex h-8 items-center gap-1 text-muted-foreground">
            <Icon name="home" size={14} />
            <Icon name="chevronRight" size={10} className="text-tertiary" />
          </div>
          <h3 className="text-base font-semibold text-foreground">{t("panel.howToTitle")}</h3>
          <ul className="mt-3 space-y-2 text-sm text-foreground">
            {["howToFromTemplate", "howToFromScratch", "howToSwimlane"].map((id) => (
              <li key={id} className="flex items-center gap-2">
                <span className="h-1 w-1 shrink-0 rounded-full bg-foreground" />
                {t(`panel.${id}`)}
              </li>
            ))}
          </ul>
        </div>
      ) : (
        <dl className="grid grid-cols-[1fr_auto] gap-x-4 gap-y-2 px-4 pt-3 text-xs text-foreground">
          {shortcutIds.map((id) => [
            <dt key={`${id}.label`}>{t(`panel.shortcut.${id}`)}</dt>,
            <dd key={`${id}.keys`} className="text-right text-muted-foreground">
              {t(`panel.keys.${id}`)}
            </dd>,
          ])}
        </dl>
      )}
    </div>
  );
}

/** 样式面板：三个标签（样式 / 页面 / 主题），样式页对当前选中元素改填充、线条、文字，
 *  连接线再多出线型与箭头。没选中元素时给出提示。 */
export function StylePanel() {
  const { t } = useTranslation();
  const { scene, setStyle, setTextStyle } = useEditorActions();
  const [tab, setTab] = useState<"style" | "page" | "theme">("style");
  const tabs = ["style", "page", "theme"] as const;
  const m = (id: string) => t(`panel.option.${id}`);
  const selection = scene?.selection;
  const focus: RenderItem | undefined = selection
    ? scene?.items.find((item) => item.id === selection.ids[0])
    : undefined;

  const chrome = (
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
  );
  if (!focus) {
    return (
      <div className="flex min-h-0 w-full flex-col">
        {chrome}
        <div className="px-4 pt-3">
          <p className="rounded-md bg-secondary px-3 py-2 text-xs text-muted-foreground">
            {t("panel.noSelection")}
          </p>
        </div>
      </div>
    );
  }

  const style = (patch: Parameters<typeof styleChange>[0]) => setStyle(styleChange(patch));
  const text = (patch: Parameters<typeof textStylePatch>[0]) => setTextStyle(textStylePatch(patch));
  const textStyle = focus.text[0]?.style;
  const fontSize = textStyle?.font_size ?? 10;
  const isShape = focus.kind === "shape";
  const isConnector = focus.kind === "connector";
  // 文本框与图形里的文字才需要文字样式；连接线标注在加上文字后也能调
  const hasText = focus.text.length > 0;

  return (
    <div className="flex min-h-0 w-full flex-col">
      {chrome}
      {tab === "style" && (
        <div className="px-4 pt-3">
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
          {hasText && (
            <Section title={t("panel.text")}>
              <div className="flex items-center gap-1">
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
              </div>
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
            </Section>
          )}
          {isConnector && (
            <Section title={t("panel.connector")}>
              <Choices
                options={CONNECTOR_KINDS.map((kind) => ({
                  value: kind.value,
                  label: m(`connectorKind.${kind.id}`),
                }))}
                value={undefined}
                onPick={(connector_kind) => style({ connector_kind })}
              />
              <div className="mt-2 text-xs text-tertiary">{t("panel.startArrow")}</div>
              <Choices
                options={ARROWS.map((a) => ({ value: a.value, label: m(`arrow.${a.id}`) }))}
                value={undefined}
                onPick={(begin_arrow) => style({ begin_arrow })}
              />
              <div className="mt-2 text-xs text-tertiary">{t("panel.endArrow")}</div>
              <Choices
                options={ARROWS.map((a) => ({ value: a.value, label: m(`arrow.${a.id}`) }))}
                value={undefined}
                onPick={(end_arrow) => style({ end_arrow })}
              />
            </Section>
          )}
        </div>
      )}
      {tab !== "style" && (
        <div className="px-4 pt-3">
          <p className="rounded-md bg-secondary px-3 py-2 text-xs text-muted-foreground">
            {tab === "page" ? t("panel.pageComingSoon") : t("panel.themeComingSoon")}
          </p>
        </div>
      )}
    </div>
  );
}
