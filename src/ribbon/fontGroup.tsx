import { pageFontOptions, useFontFilter } from "./useFontFilter";
import { Button } from "@/components/ui/button";
import { moveGridFocus } from "@/components/SwatchGrid";
import documentColors from "@/lib/documentColors.json";
import { paletteThemeRows } from "@/components/PaletteGrid";
import { useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import { ColorMenu, type ColorMenuProps } from "@/components/ColorMenu";
import { ColorPickerDialog } from "@/components/ColorPickerDialog";
import { Icon } from "@/components/icons/Icon";
import listFormats from "@/lib/listFormats.json";
import {
  type EditorActions,
  everyTextStyle,
  mergeTextPreset,
  textPresetPreview,
  selectionTextStyles,
  textStylePatch,
  useEditorActions,
} from "@/lib/editorActions";
import { fontDisplayName, pushRecentFont, recentFonts } from "@/lib/recentFonts";
import type { ListFormat } from "@/lib/types/bindings/ListFormat";
import type { TextAlign } from "@/lib/types/bindings/TextAlign";
import type { TextStyle } from "@/lib/types/bindings/TextStyle";
import type { TextStylePatch } from "@/lib/types/bindings/TextStylePatch";
import type { VAlign } from "@/lib/types/bindings/VAlign";
import { cn } from "@/lib/utils";

import {
  RibbonMenu,
  SplitTrigger,
  type RibbonMenuTriggerProps,
  useCloseRibbonMenu,
} from "./RibbonMenu";

/** 行距倍数档位（竖排列表的顺序）。 */
const LINE_HEIGHTS = [1, 1.15, 1.5, 2, 2.5, 3];

/** 小工具按钮的底子：与小按钮同一套规格（高 24）。 */
const TOOL_BUTTON = "flex h-6 items-center justify-center text-foreground hover:bg-secondary";
/** 选中态与禁用态的文字色（触发器的这两个入参都可以不给）。 */
const buttonState = (disabled: boolean | undefined, active: boolean | undefined) =>
  cn(disabled && "text-disabled", active && "bg-accent text-primary hover:bg-accent");
/** 带下拉箭头的纯图标按钮的宽度（与小按钮的 iconOnly 一致）。 */
const ICON_BUTTON = cn(TOOL_BUTTON, "w-7 gap-1 rounded-md px-0");

/** 「字体和段落」分组共用的当前值与动作。 */
export interface TextFormat {
  /** 空选时回显新文本预设，否则取第一个选中元素的文字样式：元素自己的样式（设了样式还没输入文字也给），没有文字样式为 undefined。 */
  style: TextStyle | undefined;
  /** 没选中、或选中元素没有文字样式时，字体 / 字号显示新文字的默认值。 */
  fontFamily: string;
  fontSize: number;
  mixedSize: boolean;
  canGrow: boolean;
  canShrink: boolean;
  /** 全部选中元素都满足才为真（多选的混合态不亮）；切换样式的目标值取它的反面。 */
  every: (predicate: (style: TextStyle) => boolean) => boolean;
  /** 全部选中元素一致的对齐方式；不一致为 undefined——对齐宫格里就不标当前格。 */
  align: TextAlign | undefined;
  vAlign: VAlign | undefined;
  lineHeight: number | undefined;
  /** 发文字样式补丁。 */
  text: (patch: Partial<TextStylePatch>) => void;
}

/** 功能区「字体和段落」分组的当前值：从编辑器动作里取场景算出来。 */
export function useTextFormat(): TextFormat {
  return textFormatFor(useEditorActions());
}

export function textFormatFor({ scene, setTextStyle, textDefaults, setTextDefaults }: EditorActions): TextFormat {
  const preset = scene && !scene.selection?.ids.length;
  const styles = preset
    ? [textPresetPreview(scene.text_defaults, textDefaults?.style)]
    : selectionTextStyles(scene);
  const style = styles[0];
  const family = style?.font_family ?? scene?.text_defaults.font_family ?? "";
  const size = style?.font_size ?? scene?.text_defaults.font_size ?? 10;
  const mixedFamily = styles.some(s => (s?.font_family ?? scene?.text_defaults.font_family ?? "").toLowerCase() !== family.toLowerCase());
  const sizes = styles.map(s => s?.font_size ?? scene?.text_defaults.font_size ?? 10);
  // 第一个选中元素有这个值，且其余的都跟它一样，才算「当前值」
  const sameForAll = (key: "align" | "v_align") =>
    style !== undefined && everyTextStyle(styles, (item) => item[key] === style[key]);
  return {
    style,
    lineHeight:
      styles.length &&
      styles.every((item) => (item?.line_height ?? 1) === (style?.line_height ?? 1))
        ? (style?.line_height ?? 1)
        : undefined,
    fontFamily: mixedFamily ? "" : family,
    fontSize: size,
    mixedSize: sizes.some(value => value !== size),
    canGrow: sizes.some(value => value < MAX_FONT_SIZE),
    canShrink: sizes.some(value => value > 1),
    every: (predicate) => everyTextStyle(styles, predicate),
    align: style && sameForAll("align") ? style.align : undefined,
    vAlign: style && sameForAll("v_align") ? style.v_align : undefined,
    text: (patch) => {
      if (preset) {
        setTextDefaults?.({ ...textDefaults, style: mergeTextPreset(textDefaults?.style, patch) });
      } else {
        setTextStyle(textStylePatch(patch));
      }
    },
  };
}

export const fontActions = [
  "fontIncrease", "fontDecrease", "bold", "italic", "underline", "strike", "superscript", "subscript",
] as const;

/** 字号以 2pt 步进。混合样式第一次点击统一开启。 */
export function fontAction(format: TextFormat, key: typeof fontActions[number]) {
  const { fontSize, text, every } = format;
  if (key === "fontIncrease" || key === "fontDecrease") {
    const grow = key === "fontIncrease";
    const delta = grow ? 2 : -2;
    const atLimit = grow ? !format.canGrow : !format.canShrink;
    return {
      atLimit,
      onClick: () => {
        if (atLimit) return;
        if (format.mixedSize) text({ font_size_delta: delta });
        else text({ font_size: Math.max(1, Math.min(MAX_FONT_SIZE, fontSize + delta)) });
      },
    };
  }
  if (key === "superscript" || key === "subscript") {
    const active = every(item => item.script === key);
    return { active, onClick: () => text({ script: active ? "none" : key }) };
  }
  const active = every(item => item[key]);
  return { active, onClick: () => text({ [key]: !active }) };
}

function PathLabelTrigger({ label, disabled, open, toggle }: RibbonMenuTriggerProps) {
  return (
    <button
      type="button"
      title={label}
      aria-label={label}
      aria-haspopup="menu"
      aria-expanded={open}
      data-path-label
      disabled={disabled}
      onClick={toggle}
      className={cn(ICON_BUTTON, buttonState(disabled, open))}
    >
      <TextOnPathGlyph />
      <Icon name="menuTriangle" size={10} className="text-tertiary" />
    </button>
  );
}

function PathLabelOptions() {
  const { t } = useTranslation();
  const close = useCloseRibbonMenu();
  const { scene, setTextStyle } = useEditorActions();
  const styles = selectionTextStyles(scene);
  return (
    <div className="min-w-40 text-menu">
      {(["flat", "center", "above", "below", "reverse"] as const).map((mode) => {
        const checked =
          styles.length > 0 && styles.every((style) => (style?.text_path ?? "flat") === mode);
        return (
          <button
            key={mode}
            type="button"
            role="menuitemradio"
            aria-checked={checked}
            data-autofocus={checked ? "" : undefined}
            className={cn(
              "flex h-tool-row w-full items-center gap-2 rounded-sm px-2 text-left hover:bg-menu-hover focus-visible:bg-menu-hover",
              checked && "text-primary",
            )}
            onClick={() => {
              setTextStyle(textStylePatch({ text_path: mode }));
              close();
            }}
          >
            <span className="w-4">{checked && <Icon name="check" size={14} />}</span>
            {t(`pathLabel.${mode}`)}
            <svg className="ml-auto" aria-hidden width="42" height="26" viewBox="0 0 42 26">
              <path
                d="M1 19Q21 5 41 19"
                fill="none"
                stroke="currentColor"
                className="text-tertiary"
              />
              <g
                transform={mode === "reverse" ? "rotate(180 21 13)" : undefined}
                fill="currentColor"
                fontSize="10"
                textAnchor="middle"
              >
                {Array.from("ABC").map((char, i) => {
                  const x = 10 + 11 * i;
                  const y =
                    mode === "flat"
                      ? 10
                      : (mode === "above" ? 8 : mode === "below" ? 22 : 15) + (i === 1 ? 0 : 2);
                  return (
                    <text
                      key={char}
                      x={x}
                      y={y}
                      transform={mode === "flat" ? undefined : `rotate(${(i - 1) * 20} ${x} ${y})`}
                    >
                      {char}
                    </text>
                  );
                })}
              </g>
            </svg>
          </button>
        );
      })}
    </div>
  );
}

export function PathLabelMenu({ label, disabled }: { label: string; disabled: boolean }) {
  return (
    <RibbonMenu searchCommand="home.textOnPath" label={label} disabled={disabled} trigger={PathLabelTrigger}>
      <PathLabelOptions />
    </RibbonMenu>
  );
}

/** 「文本在路径上」的小图：一个字母立在一条起伏的路径上。颜色跟随按钮的文字色。 */
function TextOnPathGlyph() {
  return (
    <svg viewBox="0 0 16 16" width={16} height={16} aria-hidden="true" className="shrink-0">
      <path
        d="M6 3.5h4M8 3.5V9M6.5 9h3"
        fill="none"
        className="stroke-current"
        strokeWidth={1.5}
        strokeLinecap="round"
      />
      <path
        d="M1.5 13c2-2.6 4-2.6 6.5 0s4.5 2.6 6.5 0"
        fill="none"
        className="stroke-current"
        strokeWidth={1.5}
        strokeLinecap="round"
      />
    </svg>
  );
}

// ---------------------------------------------------------------------------
// 文本对齐：3×4 宫格
// ---------------------------------------------------------------------------

/** 十二个对齐方式：水平、垂直、词条名。顺序即宫格的行优先顺序（左上 → 底部右）。 */
const ALIGN_GRID: ReadonlyArray<readonly [TextAlign, VAlign, string]> = [
  ["left", "top", "alignTopLeft"],
  ["center", "top", "alignTopCenter"],
  ["right", "top", "alignTopRight"],
  ["justify", "top", "alignTopJustify"],
  ["left", "middle", "alignMiddleLeft"],
  ["center", "middle", "alignMiddleCenter"],
  ["right", "middle", "alignMiddleRight"],
  ["justify", "middle", "alignMiddleJustify"],
  ["left", "bottom", "alignBottomLeft"],
  ["center", "bottom", "alignBottomCenter"],
  ["right", "bottom", "alignBottomRight"],
  ["justify", "bottom", "alignBottomJustify"],
];

/**
 * 对齐方式的小图：方框里三行文字的样子，整组的左右位置表示水平对齐、上下位置表示垂直对齐。
 * 颜色跟随按钮的文字色（`currentColor`）。
 */
function AlignGlyph({
  align = "center",
  vAlign = "middle",
  size = 16,
}: {
  align?: TextAlign;
  vAlign?: VAlign;
  size?: number;
}) {
  // 三行的长度：首尾长、中间短，像一段文字；行距 3.5
  const lengths = align === "justify" ? [10, 10, 10] : [10, 7, 10];
  const shift = vAlign === "top" ? -1.5 : vAlign === "bottom" ? 1.5 : 0;
  return (
    <svg viewBox="0 0 16 16" width={size} height={size} aria-hidden="true" className="shrink-0">
      <rect
        x={0.5}
        y={0.5}
        width={15}
        height={15}
        rx={2}
        fill="none"
        className="stroke-current"
        strokeWidth={1}
        opacity={0.4}
      />
      {lengths.map((length, row) => {
        const x = align === "left" ? 3 : align === "right" ? 13 - length : 8 - length / 2;
        const y = 4.25 + row * 3.5 + shift;
        return (
          <path
            key={row}
            d={`M${x} ${y}H${x + length}`}
            className="stroke-current"
            strokeWidth={1.5}
            strokeLinecap="round"
          />
        );
      })}
    </svg>
  );
}

/** 文本对齐按钮：图标随当前对齐方式变。 */
function AlignTrigger({
  label,
  disabled,
  open,
  toggle,
  align,
}: RibbonMenuTriggerProps & { align?: TextAlign }) {
  return (
    <button
      type="button"
      title={label}
      aria-label={label}
      aria-haspopup="menu"
      aria-expanded={open}
      disabled={disabled}
      onClick={toggle}
      className={cn(ICON_BUTTON, buttonState(disabled, open))}
    >
      <svg aria-hidden width="16" height="16" viewBox="0 0 16 16" className="shrink-0">
        <path
          d={
            align === "justify"
              ? "M1 3h13M1 8h13M1 13h13"
              : align === "right"
                ? "M1 3h13M6 8h8M1 13h13"
                : align === "center"
                  ? "M1 3h13M3.5 8h8M1 13h13"
                  : "M1 3h13M1 8h8M1 13h13"
          }
          stroke="currentColor"
          strokeWidth="2"
          strokeLinecap="round"
        />
      </svg>
      <Icon name="menuTriangle" size={10} className="text-tertiary" />
    </button>
  );
}

/** 宫格内容：在浮层里，选完收起。 */
function AlignGrid({
  align,
  vAlign,
  onPick,
}: {
  align: TextAlign | undefined;
  vAlign: VAlign | undefined;
  onPick: (align: TextAlign, vAlign: VAlign) => void;
}) {
  const { t } = useTranslation();
  const close = useCloseRibbonMenu();
  return (
    <div
      role="group"
      aria-label={t("ribbon.textAlign")}
      onKeyDown={(event) => {
        const cells = Array.from(event.currentTarget.querySelectorAll("button"));
        if (
          event.key === "ArrowDown" &&
          cells.indexOf(document.activeElement as HTMLButtonElement) >= 8
        ) {
          event.preventDefault();
          event.stopPropagation();
          (event.currentTarget.nextElementSibling as HTMLButtonElement)?.focus();
          return;
        }
        moveGridFocus(event, 4);
      }}
      className="grid grid-cols-4 gap-1 p-0.5"
    >
      {ALIGN_GRID.map(([column, row, id]) => {
        const name = t(`ribbon.font.${id}`);
        const active = column === align && row === vAlign;
        return (
          <button
            key={id}
            type="button"
            data-autofocus={active ? "" : undefined}
            role="menuitem"
            title={name}
            aria-label={name}
            aria-pressed={active}
            onClick={() => {
              close();
              onPick(column, row);
            }}
            className={cn(
              "flex size-9 items-center justify-center rounded-sm text-foreground hover:bg-menu-hover focus-visible:bg-menu-hover",
              active && "bg-accent text-primary",
            )}
          >
            <AlignGlyph align={column} vAlign={row} size={20} />
          </button>
        );
      })}
    </div>
  );
}

function MoreAlignment({ onMore }: { onMore: () => void }) {
  const { t } = useTranslation();
  const close = useCloseRibbonMenu();
  return (
    <button
      type="button"
      role="menuitem"
      className="mt-1 flex h-tool-row w-full items-center border-t border-border px-2 text-menu hover:bg-menu-hover focus-visible:bg-menu-hover"
      onClick={() => {
        close();
        onMore();
      }}
    >
      {t("typeSpacing.more")}
    </button>
  );
}

/** 「文本对齐」下拉：3×4 宫格（左上 → 底部右），当前格高亮。 */
export function TextAlignMenu({
  quickLabel,
  onMore,
  align,
  vAlign,
  disabled,
  onPick,
}: {
  quickLabel?: string;
  align: TextAlign | undefined;
  vAlign: VAlign | undefined;
  disabled: boolean;
  onMore: () => void;
  onPick: (align: TextAlign, vAlign: VAlign) => void;
}) {
  const { t } = useTranslation();
  const label = quickLabel ?? t("ribbon.textAlign");
  return (
    <RibbonMenu searchCommand={quickLabel ? undefined : "home.textAlign"} label={label} disabled={disabled} trigger={AlignTrigger} triggerProps={{ align }}>
      <AlignGrid align={align} vAlign={vAlign} onPick={onPick} />
      <MoreAlignment onMore={onMore} />
    </RibbonMenu>
  );
}

// ---------------------------------------------------------------------------
// 字体：带搜索的分段列表
// ---------------------------------------------------------------------------

const FONT_SIZES = [8, 9, 10, 10.5, 11, 12, 14, 16, 18, 20, 22, 24, 26, 28, 32, 36, 48, 60, 72];
export const MAX_FONT_SIZE = 400;

type SizeProps = { size: number | null; pick: (size: number) => void };

/** 输入框和展开箭头分开，直接输入时无需打开列表。 */
function SizeTrigger({
  inputLabel,
  size,
  pick,
  open,
  toggle,
  label,
  disabled,
}: RibbonMenuTriggerProps & SizeProps & { inputLabel?: string }) {
  const { t } = useTranslation();
  const [draft, setDraft] = useState<string | null>(null);
  const discard = useRef(false);
  const commit = () => {
    if (!discard.current && draft !== null && draft.trim() !== "") {
      const parsed = Number(draft.trim().replace(",", "."));
      if (Number.isFinite(parsed)) {
        const next = Math.max(1, Math.min(parsed, MAX_FONT_SIZE));
        if (next !== size) pick(next);
      }
    }
    setDraft(null);
  };
  return (
    <div
      className={cn(
        "flex h-6 w-16 items-center rounded-sm border border-border bg-background text-menu focus-within:border-primary",
        open && "border-primary",
        disabled && "text-disabled",
      )}
    >
      <input
        aria-label={inputLabel ?? t("ribbon.menu.customSize")}
        disabled={disabled}
        type="text"
        inputMode="decimal"
        className="h-full min-w-0 flex-1 bg-transparent pl-1.5 text-center tabular-nums outline-none"
        value={draft ?? (size === null ? "" : String(size))}
        onFocus={(e) => e.currentTarget.select()}
        onChange={(e) => setDraft(e.target.value)}
        onBlur={commit}
        onKeyDown={(e) => {
          e.stopPropagation();
          if (e.nativeEvent.isComposing || e.keyCode === 229) return;
          if (e.key === "Enter" || e.key === "Escape") {
            e.preventDefault();
            discard.current = true;
            e.currentTarget.blur();
            discard.current = false;
            if (e.key === "Enter") commit();
            else setDraft(null);
          } else if ((e.key === "ArrowDown" || e.key === "ArrowUp") && !open) {
            e.preventDefault();
            toggle();
          }
        }}
      />
      <button
        type="button"
        aria-label={label}
        title={label}
        aria-haspopup="listbox"
        aria-expanded={open}
        disabled={disabled}
        onClick={toggle}
        className="flex h-full w-4 shrink-0 items-center justify-center rounded-sm hover:bg-menu-hover"
      >
        <Icon name="menuTriangle" size={10} className="text-tertiary" />
      </button>
    </div>
  );
}

function SizeList({ size, pick, options = FONT_SIZES }: SizeProps & {options?:number[]}) {
  const { t } = useTranslation();
  const close = useCloseRibbonMenu();
  const sizes = size === null || options.includes(size)
    ? options
    : [...options, size].sort((a, b) => a - b);
  return (
    <div
      role="listbox"
      aria-label={t("ribbon.fontSize")}
      className="h-full overflow-y-auto overscroll-contain"
      onKeyDown={pageFontOptions}
    >
      {sizes.map((n) => (
        <button
          type="button"
          key={n}
          role="option"
          aria-selected={n === size}
          data-autofocus={n === size ? "" : undefined}
          className={cn(
            "flex h-6 w-full items-center justify-center rounded-sm text-menu hover:bg-menu-hover focus-visible:bg-menu-hover",
            n === size && "bg-menu-hover font-medium text-primary",
          )}
          onClick={() => {
            close();
            pick(n);
          }}
        >
          {n}
        </button>
      ))}
    </div>
  );
}
export function FontSizeCombo({
  quickLabel,
  options,
  value,
  onPick,
  disabled,
}: {
  quickLabel?: string;
  options?:number[];
  value: number | null;
  onPick: (size: number) => void;
  disabled: boolean;
}) {
  const { t } = useTranslation();
  return (
    <RibbonMenu
      searchCommand={quickLabel ? undefined : "home.fontSize"}
      label={quickLabel ?? t("ribbon.fontSize")}
      disabled={disabled}
      trigger={SizeTrigger}
      triggerProps={{ size: value, pick: onPick, inputLabel: quickLabel }}
      popupClassName="!w-16 !min-w-0 h-font-sizes overflow-hidden px-1 py-0.5"
    >
      <SizeList options={options} size={value} pick={onPick} />
    </RibbonMenu>
  );
}

/** 字体下拉框的触发器：放大镜 + 当前字体名 + 小箭头。 */
function FontComboTrigger({
  label,
  disabled,
  open,
  toggle,
  value,
}: RibbonMenuTriggerProps & { value: string }) {
  return (
    <button
      type="button"
      title={label}
      aria-label={label}
      aria-haspopup="listbox"
      aria-expanded={open}
      disabled={disabled}
      onClick={toggle}
      className={cn(
        "flex h-6 w-combo-wide items-center gap-1.5 rounded-sm border border-border bg-background pl-1.5 pr-1 text-menu text-foreground hover:border-muted-foreground/40",
        disabled && "text-disabled",
        open && "border-primary",
      )}
    >
      <Icon name="search" size={16} className="shrink-0 text-tertiary" />
      <span className="min-w-0 flex-1 truncate text-left">{value}</span>
      <Icon name="menuTriangle" size={10} className="shrink-0 text-tertiary" />
    </button>
  );
}

/** 列表里的一段：小标题 + 字体项（每一项用它自己的字体显示，当前字体高亮）。 */
function FontSection({
  title,
  names,
  value,
  onPick,
}: {
  title: string;
  names: string[];
  value: string;
  onPick: (fontFamily: string) => void;
}) {
  return (
    <div role="group" aria-label={title}>
      <div className="px-2 pb-0.5 pt-1.5 text-tertiary">{title}</div>
      {names.map((name) => (
        <button
          key={name}
          type="button"
          role="option"
          aria-selected={name === value}
          title={name}
          style={{ fontFamily: `"${name}"` }}
          onClick={() => onPick(name)}
          className={cn(
            "block h-tool-row w-full truncate rounded-sm px-2.5 text-left text-menu text-foreground hover:bg-menu-hover focus-visible:bg-menu-hover",
            name === value && "bg-menu-hover text-primary",
          )}
        >
          {name}
        </button>
      ))}
    </div>
  );
}

/** 字体列表：顶部搜索框（打开即聚焦），分「最近使用字体」「所有字体」两段；搜不到有提示。 */
function FontSearchList({
  fonts,
  value,
  onPick,
}: {
  fonts: string[];
  value: string;
  onPick: (fontFamily: string) => void;
}) {
  const { t } = useTranslation();
  const close = useCloseRibbonMenu();
  const { fontsLoading } = useEditorActions();
  const { query, list, field, onListKey } = useFontFilter();

  // 当前字体不在系统字体列表里（系统没装）也列在最前
  const installed = value && !fonts.includes(value) ? [value, ...fonts] : fonts;
  const needle = query.trim().toLowerCase();
  const matches = (name: string) => needle === "" || name.toLowerCase().includes(needle);
  // 最近使用里只留系统上还找得到的
  const recent = recentFonts()
    .map((name) => fontDisplayName(fonts, name))
    .filter((name) => fonts.includes(name) && matches(name));
  const all = installed.filter(matches);
  const pick = (name: string) => {
    pushRecentFont(name);
    close();
    onPick(name);
  };
  return (
    <div className="flex h-full min-w-0 flex-col">
      {field(() => {
        const first = recent[0] ?? all[0];
        if (first) pick(first);
      })}
      {fontsLoading && (
        <p role="status" className="px-2 pt-2 text-tertiary">
          {t("ribbon.font.loading")}
        </p>
      )}
      <div
        ref={list}
        onKeyDown={onListKey}
        aria-busy={fontsLoading}
        role="listbox"
        aria-label={t("ribbon.fontName")}
        className="mt-1 min-h-0 flex-1 overflow-y-auto overscroll-contain py-0.5"
      >
        {recent.length > 0 && (
          <FontSection title={t("ribbon.font.recent")} names={recent} value={value} onPick={pick} />
        )}
        {all.length > 0 ? (
          <FontSection title={t("ribbon.font.all")} names={all} value={value} onPick={pick} />
        ) : (
          !fontsLoading && (
            <div className="px-2 py-3 text-center text-xs text-tertiary">
              {t("ribbon.font.noMatch", { query: query.trim() })}
            </div>
          )
        )}
      </div>
    </div>
  );
}

/** 字体下拉：带放大镜的组合框 + 搜索 + 两段列表。 */
export function FontFamilyCombo({
  quickLabel,
  value,
  fonts,
  disabled,
  onOpen,
  onPick,
}: {
  quickLabel?: string;
  value: string;
  fonts: string[];
  disabled: boolean;
  /** 浮层每次打开时调用（按需取系统字体）。 */
  onOpen: () => void;
  onPick: (fontFamily: string) => void;
}) {
  const { t } = useTranslation();
  const label = quickLabel ?? t("ribbon.fontName");
  const current = fontDisplayName(fonts, value);
  return (
    <RibbonMenu
      searchCommand={quickLabel ? undefined : "home.fontName"}
      label={label}
      disabled={disabled}
      onOpen={onOpen}
      popupClassName="!w-font-popup h-font-list overflow-hidden py-1"
      trigger={FontComboTrigger}
      triggerProps={{ value: current }}
    >
      <FontSearchList fonts={fonts} value={current} onPick={onPick} />
    </RibbonMenu>
  );
}

// ---------------------------------------------------------------------------
// 行间距
// ---------------------------------------------------------------------------

/** 行距档位列表：在浮层里，选完收起。 */
function LineSpacingOptions({
  value,
  onPick,
}: {
  value: number | undefined;
  onPick: (lineHeight: number) => void;
}) {
  const { t } = useTranslation();
  const close = useCloseRibbonMenu();
  const [custom, setCustom] = useState(false);
  const { scene } = useEditorActions();
  const { style, text } = useTextFormat();
  const styles = selectionTextStyles(scene);
  const distance = style?.letter_spacing ?? 0;
  const same = styles.every((s) => (s?.letter_spacing ?? 0) === distance);
  const [letters, setLetters] = useState(false);
  const [letterDraft, setLetterDraft] = useState(String(distance));
  const letterOption = useRef<HTMLButtonElement>(null);
  const spacing = Number(letterDraft);
  const spacingOk =
    letterDraft.trim() !== "" && Number.isFinite(spacing) && spacing >= -20 && spacing <= 100;
  const setDistance = (letter_spacing: number) => {
    close();
    text({ letter_spacing });
  };
  const [draft, setDraft] = useState(String(value ?? 1));
  const factor = Number(draft);
  const valid = Number.isFinite(factor) && factor >= 0.5 && factor <= 4;
  const options = useRef<HTMLButtonElement>(null);
  const back = () => {
    setCustom(false);
    requestAnimationFrame(() => options.current?.focus());
  };
  const apply = (amount: number) => {
    close();
    onPick(amount);
  };
  const extra = t("ribbon.menu.lineSpacingOptions");
  if (letters) {
    const cancel = () => {
      setLetters(false);
      requestAnimationFrame(() => letterOption.current?.focus());
    };
    return (
      <form
        className="flex w-56 flex-col gap-3 px-2 py-1 text-menu"
        onSubmit={(e) => {
          e.preventDefault();
          if (spacingOk) setDistance(spacing);
        }}
        onKeyDown={(e) => {
          if (e.key === "Escape") {
            e.preventDefault();
            e.stopPropagation();
            cancel();
          }
        }}
      >
        <label className="flex items-center justify-between gap-2">
          {t("typeSpacing.heading")}
          <input
            autoFocus
            type="number"
            min={-20}
            max={100}
            step="any"
            required
            className="h-7 w-20 rounded-sm border border-border bg-background px-2 outline-none focus:border-primary invalid:border-destructive"
            value={letterDraft}
            onFocus={(e) => e.currentTarget.select()}
            onChange={(e) => setLetterDraft(e.target.value)}
          />
        </label>
        <div
          role="img"
          aria-label={t("typeSpacing.preview")}
          className="flex h-16 items-center justify-center overflow-hidden rounded-md border border-border text-base whitespace-nowrap"
          style={{ letterSpacing: `${spacingOk ? spacing : distance}pt` }}
        >
          AaBbCc
        </div>
        <div className="flex justify-end gap-2">
          <Button size="sm" variant="secondary" type="button" onClick={cancel}>
            {t("ribbon.dialog.cancel")}
          </Button>
          <Button size="sm" type="submit" disabled={!spacingOk}>
            {t("ribbon.dialog.ok")}
          </Button>
        </div>
      </form>
    );
  }
  if (custom)
    return (
      <form
        className="flex w-48 flex-col gap-3 px-2 py-1 text-menu"
        onSubmit={(event) => {
          event.preventDefault();
          if (valid) apply(factor);
        }}
        onKeyDown={(event) => {
          if (event.key === "Escape") {
            event.preventDefault();
            event.stopPropagation();
            back();
          }
        }}
      >
        <label className="flex items-center justify-between gap-2">
          {t("ribbon.font.spacingFactor")}
          <input
            autoFocus
            type="number"
            className="h-7 w-20 shrink-0 rounded-sm border border-border bg-background px-2 outline-none focus:border-primary invalid:border-destructive"
            min={0.5}
            max={4}
            step="any"
            required
            value={draft}
            onFocus={(e) => e.currentTarget.select()}
            onChange={(e) => setDraft(e.currentTarget.value)}
          />
        </label>
        <div
          role="img"
          aria-label={t("ribbon.font.spacingPreview")}
          className="flex h-32 flex-col justify-center rounded-md border border-border px-3"
        >
          {[1, 2, 3].map((i) => (
            <span
              key={i}
              className="truncate text-xs"
              style={{ lineHeight: String(valid ? factor : (value ?? 1)) }}
            >
              {t("ribbon.font.listPreview")}
            </span>
          ))}
        </div>
        <div className="flex justify-end gap-2">
          <Button size="sm" variant="secondary" type="button" onClick={back}>
            {t("ribbon.dialog.cancel")}
          </Button>
          <Button size="sm" type="submit" disabled={!valid}>
            {t("ribbon.dialog.ok")}
          </Button>
        </div>
      </form>
    );
  return (
    <div className="min-w-40 text-menu">
      <div className="px-2 py-1 text-xs text-tertiary">{t("ribbon.lineSpacing")}</div>
      <div role="group" aria-label={t("ribbon.lineSpacing")}>
        {LINE_HEIGHTS.map((height) => (
          <button
            key={height}
            type="button"
            data-autofocus={height === value ? "" : undefined}
            aria-pressed={height === value}
            onClick={() => apply(height)}
            className={cn(
              "flex h-tool-row w-full items-center gap-2 rounded-sm px-2 text-left hover:bg-menu-hover focus-visible:bg-menu-hover",
              height === value && "text-primary",
            )}
          >
            <span className="w-4">{height === value && <Icon name="check" size={14} />}</span>
            {height}
            <svg className="ml-auto text-tertiary" aria-hidden width="42" height="26">
              {[-1, 0, 1].map((row) => (
                <path
                  key={row}
                  d={"M2 " + (13 + row * height * 3.5) + "h36"}
                  stroke="currentColor"
                />
              ))}
            </svg>
          </button>
        ))}
      </div>
      <div role="separator" className="my-1 border-t border-border" />
      <button
        type="button"
        ref={options}
        role="menuitem"
        className="flex h-tool-row w-full items-center rounded-sm px-2 hover:bg-menu-hover focus-visible:bg-menu-hover"
        onClick={() => setCustom(true)}
      >
        {extra}
      </button>
      <div role="separator" className="my-1 border-t border-border" />
      <div role="group" aria-label={t("typeSpacing.letters")}>
        <div className="px-2 py-1 text-xs text-tertiary">{t("typeSpacing.letters")}</div>
        {(
          [
            ["tight", -1],
            ["normal", 0],
            ["wide", 2],
          ] as const
        ).map(([name, amount]) => {
          const checked = same && distance === amount;
          return (
            <button
              type="button"
              key={name}
              role="menuitemradio"
              aria-checked={checked}
              onClick={() => setDistance(amount)}
              className="flex h-tool-row w-full items-center gap-2 rounded-sm px-2 hover:bg-menu-hover focus-visible:bg-menu-hover aria-checked:text-primary"
            >
              <span className="w-4">{checked && <Icon name="check" size={14} />}</span>
              {t(`typeSpacing.${name}`)}
              <span
                aria-hidden
                className="ml-auto text-tertiary"
                style={{ letterSpacing: `${amount}pt` }}
              >
                ABC
              </span>
            </button>
          );
        })}
        <button
          ref={letterOption}
          type="button"
          role="menuitem"
          onClick={() => setLetters(true)}
          className="flex h-tool-row w-full items-center rounded-sm px-2 hover:bg-menu-hover focus-visible:bg-menu-hover"
        >
          {t("typeSpacing.custom")}
        </button>
      </div>
    </div>
  );
}

/** 「行间距」下拉：预设直接套用，选项在确认后应用一次。 */
export function LineSpacingMenu({
  value,
  disabled,
  onPick,
}: {
  value: number | undefined;
  disabled: boolean;
  onPick: (lineHeight: number) => void;
}) {
  const { t } = useTranslation();
  return (
    <RibbonMenu searchCommand="home.lineSpacing" icon="lineSpacing" label={t("ribbon.lineSpacing")} iconOnly disabled={disabled}>
      <LineSpacingOptions value={value} onPick={onPick} />
    </RibbonMenu>
  );
}

// ---------------------------------------------------------------------------
// 项目符号或编号
// ---------------------------------------------------------------------------

/** 列表标记的格式目录（取自 `lib/listFormats.json`，引擎的测试保证它与标记生成一一对应）。 */
const FORMATS = listFormats.formats as ReadonlyArray<{
  id: ListFormat;
  kind: "bullet" | "decimal";
  sample: readonly string[];
}>;

/** 元素实际画出来的标记格式：不成列表为 `null`；格式没设或与种类对不上按种类的默认格式。 */
function effectiveListFormat(style: TextStyle | undefined): ListFormat | null {
  if (!style || style.list === "none") return null;
  const format = style.list_format;
  if (format && FORMATS.some((entry) => entry.id === format && entry.kind === style.list)) {
    return format;
  }
  return style.list === "bullet" ? "dot" : "decimal";
}

/**
 * 下拉项的预览文字：前三项的标记 + 一段示例文字，每一项用当前字体渲染。
 * 标记之间空一格；中文序号自带顿号，顿号后面不再空。
 */
function listPreviewText(samples: readonly string[], tail: string): string {
  return `${samples.join(" ").replaceAll("、 ", "、")} ${tail}`;
}

/** 列表样式下拉的内容：无 / 项目符号三种 / 编号六种，每一项用当前字体预览前三项的标记。 */
function ListStyleMenuContent({
  style,
  fontFamily,
  onPick,
}: {
  style: TextStyle | undefined;
  fontFamily: string;
  onPick: (patch: Partial<TextStylePatch>) => void;
}) {
  const { t } = useTranslation();
  const close = useCloseRibbonMenu();
  const current = effectiveListFormat(style);
  const preview = t("ribbon.font.listPreview");
  const itemClass = (active: boolean) =>
    cn(
      "flex h-6 w-full items-center rounded-sm px-2 text-xs text-foreground hover:bg-accent hover:text-primary",
      active && "bg-accent text-primary",
    );
  const section = (kind: "bullet" | "decimal", title: string) => (
    <div role="group" aria-label={title} className="grid grid-cols-3 gap-1">
      <div className="col-span-3 flex h-tool-row items-center px-1 font-medium">{title}</div>
      {FORMATS.filter((entry) => entry.kind === kind).map((entry) => {
        const active = current === entry.id;
        return (
          <button
            key={entry.id}
            type="button"
            role="menuitem"
            aria-pressed={active}
            data-autofocus={active ? "" : undefined}
            aria-label={listPreviewText(entry.sample, preview)}
            title={listPreviewText(entry.sample, preview)}
            style={{ fontFamily: `"${fontFamily}"` }}
            onClick={() => {
              close();
              onPick({ list: entry.kind, list_format: entry.id });
            }}
            className={cn(
              "flex h-16 flex-col justify-center gap-2 rounded-md border px-2 text-xs hover:bg-menu-hover focus-visible:bg-menu-hover",
              active ? "border-primary bg-accent text-primary" : "border-border",
            )}
          >
            {entry.sample.map((sample, i) => (
              <span key={i} aria-hidden className="flex h-2 w-full items-center gap-1 leading-none">
                {sample}
                <span
                  className={cn(
                    "h-0.5 rounded-full bg-current opacity-40",
                    i === 2 ? "w-1/2" : "flex-1",
                  )}
                />
              </span>
            ))}
          </button>
        );
      })}
    </div>
  );
  return (
    <div className="w-60 px-1 pb-1 text-menu">
      <button
        type="button"
        role="menuitem"
        aria-pressed={current === null}
        onClick={() => {
          close();
          onPick({ list: "none" });
        }}
        className={itemClass(current === null)}
      >
        {t("ribbon.font.listNone")}
      </button>
      <div
        onKeyDown={(event) => {
          // 首行往上交给菜单，可回到「无」。
          const index = Array.from(event.currentTarget.querySelectorAll("button")).indexOf(
            document.activeElement as HTMLButtonElement,
          );
          if (index < 3 && event.key === "ArrowUp") {
            event.preventDefault();
            event.stopPropagation();
            (event.currentTarget.previousElementSibling as HTMLButtonElement)?.focus();
            return;
          }
          moveGridFocus(event);
        }}
      >
        {section("bullet", t("ribbon.bullets"))}
        {section("decimal", t("ribbon.numbering"))}
      </div>
    </div>
  );
}

/**
 * 「项目符号或编号」分体按钮：主体在「默认项目符号 •」与「不成列表」之间切换，箭头点开样式下拉。
 * 缩进、起始编号、多级列表不在这一期。
 */
export function ListStyleSplitButton({
  style,
  disabled,
  onPick,
}: {
  style: TextStyle | undefined;
  disabled: boolean;
  onPick: (patch: Partial<TextStylePatch>) => void;
}) {
  const { t } = useTranslation();
  const current = effectiveListFormat(style);
  const label = t("ribbon.listStyle");
  return (
    <RibbonMenu
      searchCommand="home.listStyle"
      label={t("ribbon.listStyleOptions")}
      disabled={disabled}
      icon="bullets"
      trigger={SplitTrigger}
      triggerProps={{
        size: "small",
        active: current !== null,
        mainLabel: label,
        onMain: () => onPick(current ? { list: "none" } : { list: "bullet", list_format: "dot" }),
      }}
    >
      <ListStyleMenuContent style={style} fontFamily={style?.font_family ?? ""} onPick={onPick} />
    </RibbonMenu>
  );
}

// ---------------------------------------------------------------------------
// 颜色：文本高光颜色、字体颜色
// ---------------------------------------------------------------------------

type ColorLook = "bar" | "swatch";

function ColorBarTrigger({
  label,
  disabled,
  open,
  toggle,
  value,
  look,
  onMain,
}: RibbonMenuTriggerProps & { value: string | null; look: ColorLook; onMain: () => void }) {
  const { t } = useTranslation();
  const arrow = t("ribbon.moreOptions", { label });
  return (
    <span
      className={cn(
        "font-paint flex h-6 w-8 items-center rounded-sm hover:bg-menu-hover",
        open && "bg-menu-hover",
      )}
    >
      <button
        type="button"
        title={label}
        aria-label={label}
        disabled={disabled}
        onClick={() => {
          if (open) toggle();
          onMain();
        }}
        style={{ backgroundColor: look === "swatch" ? (value ?? undefined) : undefined }}
        className="relative flex h-6 w-5 shrink-0 items-center justify-center rounded-sm text-sm font-semibold hover:bg-border disabled:text-disabled"
      >
        {look === "swatch" ? (
          "ab"
        ) : (
          <>
            A
            <span
              aria-hidden="true"
              className="absolute inset-x-0.5 bottom-0.5 h-0.5 rounded-full"
              style={{ backgroundColor: value ?? undefined }}
            />
          </>
        )}
      </button>
      <button
        type="button"
        aria-label={arrow}
        title={arrow}
        aria-haspopup="menu"
        aria-expanded={open}
        disabled={disabled}
        className="flex h-6 w-3 items-center justify-center rounded-sm text-tertiary hover:bg-border disabled:text-disabled"
        onClick={toggle}
      >
        <Icon name="menuTriangle" size={10} />
      </button>
    </span>
  );
}

/** 浮层里的取色菜单：选完收起；「更多颜色…」收起菜单，再交给外面打开取色器对话框。 */
function ColorMenuInMenu({ onMore, ...props }: ColorMenuProps) {
  const close = useCloseRibbonMenu();
  return (
    <ColorMenu
      {...props}
      onChange={(color) => {
        close();
        props.onChange(color);
      }}
      onMore={() => {
        close();
        onMore();
      }}
    />
  );
}

/**
 * 带下拉的颜色按钮（文本高光颜色、字体颜色）：点开是取色菜单，按钮上显示当前色；
 * 菜单里的「更多颜色…」打开取色器对话框（对话框渲染在浮层外面）。
 */
export function ColorMenuButton({
  searchCommand,
  label,
  look,
  value,
  disabled,
  allowNone = false,
  noneLabel,
  themeColors,
  standardColors,
  onChange,
}: {
  searchCommand?: string;
  /** 按钮与菜单的名称。 */
  label: string;
  /** 当前色画在哪：`bar` 按钮底部的色条，`swatch` 拿当前色做按钮底色。 */
  look: ColorLook;
  /** 当前颜色；`null` 是没设。 */
  value: string | null;
  disabled: boolean;
  /** 显示「无颜色」项（清除颜色）。 */
  allowNone?: boolean;
  /** 「无颜色」项的文案。 */
  noneLabel?: string;
  /** 「主题颜色」分区；默认文档色板。 */
  themeColors?: readonly string[];
  /** 「标准颜色」分区。 */
  standardColors?: readonly string[];
  /** 选了一个颜色；选「无颜色」给 `null`。 */
  onChange: (color: string | null) => void;
}) {
  const { t } = useTranslation();
  const [pickerOpen, setPickerOpen] = useState(false);
  const [last, setLast] = useState<string | null | undefined>();
  const { scene, themeColors: scheme } = useEditorActions();
  const defaults =
    look === "swatch"
      ? documentColors.highlight.presets[0]
      : (scene?.text_defaults?.color ?? documentColors.palette[1]);
  const paint = last === undefined ? (value ?? defaults) : last;
  const choose = (color: string | null) => {
    if (disabled) return;
    setLast(color);
    onChange(color);
  };
  return (
    <>
      <RibbonMenu
        searchCommand={searchCommand}
        label={label}
        pinTitle={label}
        popupClassName="!w-gallery py-1 text-menu"
        disabled={disabled}
        trigger={ColorBarTrigger}
        triggerProps={{
          value: look === "bar" ? paint : last === undefined ? value : last,
          look,
          onMain: () => choose(paint),
        }}
      >
        <ColorMenuInMenu
          value={value}
          onChange={choose}
          allowNone={allowNone}
          noneLabel={noneLabel}
          themeColors={themeColors ?? (scheme?.length ? paletteThemeRows(scheme) : undefined)}
          standardColors={standardColors}
          onMore={() => setPickerOpen(true)}
        />
      </RibbonMenu>
      {pickerOpen && (
        <ColorPickerDialog
          title={t("color.pickerTitle")}
          value={value}
          onConfirm={(color) => {
            setPickerOpen(false);
            choose(color);
          }}
          onClose={() => setPickerOpen(false)}
        />
      )}
    </>
  );
}
