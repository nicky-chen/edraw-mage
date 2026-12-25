import { JUMP_STYLES, SHEET_FORMATS, formatLabel, sheetCode, sheetFor } from "@/lib/sheetFormats";
import { useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import { Icon } from "@/components/icons/Icon";
import { Button } from "@/components/ui/button";
import { NumberField } from "@/components/ui/NumberField";
import { useEditorActions } from "@/lib/editorActions";
import { PAGE_PRESETS, PAGE_SIZE_LIMITS, matchPreset, presetSize } from "@/lib/pageSizes";
import { RULER_UNITS } from "@/lib/rulerUnits";
import type { LineJumpStyle } from "@/lib/types/bindings/LineJumpStyle";
import { cn } from "@/lib/utils";

import {
  BigButtonTrigger,
  RibbonMenu,
  RibbonMenuRadioItem,
  RibbonMenuSeparator,
  useCloseRibbonMenu,
} from "./RibbonMenu";
import { BigButton } from "./RibbonControls";

type Orientation = "landscape" | "portrait";

/** 方向：对得上纸型按纸型的方向算；自定义尺寸按长边在哪侧算。 */
function orientationOf(width: number, height: number): Orientation {
  return matchPreset(width, height)?.orientation ?? (width >= height ? "landscape" : "portrait");
}

/** 自动扩展（切换按钮）：按下态读页面的真实值，点一下翻转。 */
function AutoExpandButton() {
  const { t } = useTranslation();
  const { scene, page } = useEditorActions();
  const enabled = scene?.page.auto_expand ?? false;
  return (
    <BigButton
      icon="autoExpand"
      label={t("ribbon.autoExpand")}
      active={enabled}
      onClick={() => page({ kind: "set_auto_expand", enabled: !enabled })}
    />
  );
}

/** 页面适应到绘图：当前页缩到刚好装下全部内容。 */
function FitToDrawingButton() {
  const { t } = useTranslation();
  const { page } = useEditorActions();
  return (
    <BigButton
      icon="fitToDrawing"
      label={t("ribbon.fitToDrawing")}
      onClick={() => page({ kind: "fit_to_drawing" })}
    />
  );
}

/** 方向（大按钮下拉）：横向 / 纵向，当前值高亮。换方向时宽高对调，较长的一边横过来 / 竖起来。 */
function OrientationMenu() {
  const { t } = useTranslation();
  const { scene, page } = useEditorActions();
  const m = (id: string) => t(`ribbon.menu.${id}`);
  const current = scene?.page;
  const orientation = current ? orientationOf(current.width, current.height) : "landscape";
  const setOrientation = (next: Orientation) => {
    if (!current || orientationOf(current.width, current.height) === next) return;
    const long = Math.max(current.width, current.height);
    const short = Math.min(current.width, current.height);
    page({
      kind: "resize",
      width: next === "landscape" ? long : short,
      height: next === "landscape" ? short : long,
    });
  };
  return (
    <RibbonMenu searchCommand="design.orientation" icon="orientation" label={t("ribbon.orientation")} trigger={BigButtonTrigger}>
      <DirectionChoices
        direction={orientation}
        onPick={setOrientation}
        portrait={m("orientationPortrait")}
        landscape={m("orientationLandscape")}
      />
    </RibbonMenu>
  );
}

function DirectionChoices({
  direction,
  onPick,
  portrait,
  landscape,
}: {
  direction: Orientation;
  onPick: (direction: Orientation) => void;
  portrait: string;
  landscape: string;
}) {
  const close = useCloseRibbonMenu();
  return (
    <div role="group">
      {(["portrait", "landscape"] as const).map((id) => {
        const selected = id === direction;
        return (
          <button
            type="button"
            key={id}
            data-autofocus={selected ? "" : undefined}
            aria-pressed={selected}
            onClick={() => {
              close();
              onPick(id);
            }}
            className={cn(
              "flex h-9 w-full items-center gap-3 rounded-sm px-3 text-menu hover:bg-menu-hover",
              selected && "bg-menu-hover",
            )}
          >
            <svg
              aria-hidden="true"
              width="22"
              height="22"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.5"
            >
              {id === "portrait" ? (
                <rect x="5" y="2" width="14" height="20" rx="1" />
              ) : (
                <rect x="2" y="5" width="20" height="14" rx="1" />
              )}
              <path d="M8 10h8m-8 4h6" />
            </svg>
            {id === "portrait" ? portrait : landscape}
            {selected && <Icon name="check" size={14} className="ml-auto text-primary" />}
          </button>
        );
      })}
    </div>
  );
}

/** 自定义页面大小的小面板：填宽、高（pt），应用或取消后收起下拉。 */
function CustomSizeForm({
  width,
  height,
  onApply,
}: {
  width: number;
  height: number;
  onApply: (width: number, height: number) => void;
}) {
  const { t } = useTranslation();
  const close = useCloseRibbonMenu();
  const [draft, setDraft] = useState({ width, height });
  return (
    <div
      role="group"
      aria-label={t("ribbon.pageSizeCustom")}
      className="flex flex-col gap-1 px-2 py-1"
    >
      <NumberField
        label={t("common.width")}
        autoFocus
        suffix="pt"
        value={draft.width}
        min={PAGE_SIZE_LIMITS.min}
        max={PAGE_SIZE_LIMITS.max}
        onCommit={(next) => setDraft((current) => ({ ...current, width: next }))}
      />
      <NumberField
        label={t("common.height")}
        suffix="pt"
        value={draft.height}
        min={PAGE_SIZE_LIMITS.min}
        max={PAGE_SIZE_LIMITS.max}
        onCommit={(next) => setDraft((current) => ({ ...current, height: next }))}
      />
      <div className="mt-1 flex justify-end gap-1">
        <Button size="sm" variant="ghost" onClick={close}>
          {t("common.cancel")}
        </Button>
        <Button
          size="sm"
          onClick={() => {
            onApply(draft.width, draft.height);
            close();
          }}
        >
          {t("common.apply")}
        </Button>
      </div>
    </div>
  );
}

/**
 * 页面大小（大按钮下拉）：纸型列表（当前纸型高亮）+「自定义页面大小…」。
 * 当前尺寸对不上任何纸型时高亮「自定义页面大小…」；点它换成填宽高的小面板。
 */
function PageSizeMenu() {
  const { t } = useTranslation();
  const { scene, page } = useEditorActions();
  const current = scene?.page;
  const matched = current && sheetFor(current.width, current.height, current.setup?.paper);
  function resize(width: number, height: number, paper: string | null) {
    if (!current) return;
    // 旧文档的标准纸型能由宽高唯一识别。其余情况记录纸型，避免同尺寸选项丢失。
    if (!current.setup && (sheetFor(width, height)?.id ?? null) === paper) {
      page({ kind: "resize", width, height });
      return;
    }
    page({
      kind: "setup",
      width,
      height,
      all: false,
      auto_expand: current.auto_expand,
      line_jump: current.line_jump ?? null,
      setup: { scale: current.setup?.scale ?? 1, rule: current.setup?.rule ?? "later", paper },
    });
  }
  /** 下拉里正在填自定义尺寸。 */
  const [editing, setEditing] = useState(false);
  // 换页 / 换尺寸后，自定义面板填的已经不是现状：回到纸型列表
  const pageKey = current ? `${current.id}:${current.width}x${current.height}` : "";
  const [seenKey, setSeenKey] = useState(pageKey);
  if (seenKey !== pageKey) {
    setSeenKey(pageKey);
    setEditing(false);
  }
  const orientation = current ? orientationOf(current.width, current.height) : "portrait";
  return (
    <RibbonMenu
      onOpen={() => setEditing(false)}
      popupClassName="!w-rotate-popup px-1 py-1"
      searchCommand="design.pageSize" icon="pageSize"
      label={t("ribbon.pageSize")}
      trigger={BigButtonTrigger}
    >
      {editing && current ? (
        <CustomSizeForm
          width={current.width}
          height={current.height}
          onApply={(width, height) => resize(width, height, null)}
        />
      ) : (
        <>
          <SheetList
            selected={matched?.id}
            onPick={(sheet) => {
              if (matched?.id === sheet.id) return;
              const code = sheetCode(sheet.id);
              const horizontal =
                sheet.unit === "px" ? sheet.x > sheet.y : orientation === "landscape";
              const size = PAGE_PRESETS.some((item) => item.id === code)
                ? presetSize(code, orientation)
                : horizontal
                  ? { width: sheet.height, height: sheet.width }
                  : sheet;
              resize(size.width, size.height, sheet.id);
            }}
          />
          <RibbonMenuSeparator />
          <button
            type="button"
            aria-current={!matched ? "true" : undefined}
            onClick={() => setEditing(true)}
            className={cn(
              "flex h-tool-row w-full items-center gap-2 rounded-sm px-3 text-menu hover:bg-menu-hover",
              !matched && "bg-menu-hover",
            )}
          >
            <span className="flex w-4 shrink-0 items-center justify-center text-tertiary">
              <Icon name="pageSettings" size={16} />
            </span>
            {t("ribbon.pageSizeCustom")}
          </button>
        </>
      )}
    </RibbonMenu>
  );
}

function SheetList({
  selected,
  onPick,
}: {
  selected?: string;
  onPick: (sheet: (typeof SHEET_FORMATS)[number]) => void;
}) {
  const { t } = useTranslation();
  const close = useCloseRibbonMenu();
  const typed = useRef({ prefix: "", at: 0 });
  return (
    <div
      role="listbox"
      aria-label={t("ribbon.pageSize")}
      className="max-h-72 overflow-y-auto overscroll-contain"
      onKeyDown={(event) => {
        if (event.ctrlKey || event.altKey || event.metaKey || event.nativeEvent.isComposing) return;
        const buttons = Array.from(event.currentTarget.querySelectorAll("button"));
        const at = buttons.indexOf(event.target as HTMLButtonElement);
        if (at < 0) return;
        let index = -1;
        if (event.key === "PageUp" || event.key === "PageDown") {
          const step = Math.max(
            1,
            Math.floor(event.currentTarget.clientHeight / (buttons[at]?.offsetHeight || 1)) - 1,
          );
          index = Math.min(
            buttons.length - 1,
            Math.max(0, at + (event.key === "PageUp" ? -step : step)),
          );
        } else if (event.key.length === 1 && event.key !== " ") {
          const now = Date.now();
          const next = event.key.toLowerCase();
          let prefix = (now - typed.current.at < 800 ? typed.current.prefix : "") + next;
          const find = (text: string) =>
            buttons.findIndex((btn) =>
              btn.getAttribute("aria-label")?.toLowerCase().startsWith(text),
            );
          index = find(prefix);
          if (index < 0) {
            prefix = next;
            index = find(next);
          }
          typed.current = { prefix, at: now };
        } else return;
        event.preventDefault();
        event.stopPropagation();
        buttons[index]?.focus();
      }}
    >
      {SHEET_FORMATS.map((sheet) => {
        const full = formatLabel(t, sheet);
        const code = sheetCode(sheet.id);
        const label = sheet.unit === "px" ? full.split(",")[0] : sheet.name ? code : full;
        const active = selected === sheet.id;
        return (
          <button
            type="button"
            key={sheet.id}
            role="option"
            title={full}
            aria-label={label}
            data-autofocus={active ? "" : undefined}
            aria-selected={active}
            onClick={() => {
              close();
              onPick(sheet);
            }}
            className={cn(
              "flex h-8 w-full items-center gap-1 rounded-sm px-2 text-left text-menu hover:bg-menu-hover focus-visible:bg-menu-hover focus-visible:outline-none",
              active && "bg-menu-hover",
            )}
          >
            <span className="w-4 shrink-0">
              {active && <Icon name="check" size={14} className="text-primary" />}
            </span>
            <span className="truncate">{full}</span>
          </button>
        );
      })}
    </div>
  );
}

const jumpPaths: Record<LineJumpStyle, string> = {
  arc: "M1 12h8a5 5 0 0 1 10 0h8",
  gap: "M1 12h8m10 0h8",
  square: "M1 12h8V6h10v6h8",
  two_side: "M1 12h8l5-6 5 6h8",
  three_side: "M1 12h8l3-6h4l3 6h8",
  dot: "M1 12h26",
};
function JumpPreview({ style }: { style: LineJumpStyle | null }) {
  return (
    <svg
      aria-hidden="true"
      width="28"
      height="22"
      viewBox="0 0 28 22"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
    >
      <path d="M14 2v18" className="text-tertiary" />
      <path d={style ? jumpPaths[style] : jumpPaths.dot} />
      {style === "dot" && <circle cx="14" cy="12" r="3" fill="currentColor" />}
    </svg>
  );
}

/** 跳线样式（大按钮下拉）：无与六种交点样式，当前值打勾。 */
function LineJumpMenu() {
  const { t } = useTranslation();
  const { scene, page } = useEditorActions();
  const current = scene?.page.line_jump ?? null;
  const options: Array<{ value: LineJumpStyle | null; label: string }> = [
    { value: null, label: t("ribbon.lineJump.none") },
    ...JUMP_STYLES.map((value) => ({ value, label: t(`ribbon.lineJump.${value}`) })),
  ];
  return (
    <RibbonMenu searchCommand="design.jumper"
      popupClassName="min-w-40"
      icon="jumper"
      label={t("ribbon.jumper")}
      trigger={BigButtonTrigger}
    >
      {options.map((option) => (
        <RibbonMenuRadioItem
          key={option.label}
          label={option.label}
          iconNode={
            <>
              <span className="w-3 shrink-0">
                {current === option.value && (
                  <Icon name="check" size={12} className="text-primary" />
                )}
              </span>
              <JumpPreview style={option.value} />
            </>
          }
          checked={current === option.value}
          onPick={() => page({ kind: "set_line_jump", style: option.value })}
        />
      ))}
    </RibbonMenu>
  );
}

/** 标尺单位：四个单位单选，当前的高亮；与标尺左上角的小方格改的是同一份偏好。 */
function UnitMenu() {
  const { t } = useTranslation();
  const { rulerUnit, setRulerUnit } = useEditorActions();
  return (
    <RibbonMenu searchCommand="design.unit" icon="unit" label={t("ribbon.unit")} trigger={BigButtonTrigger}>
      {RULER_UNITS.map((unit) => (
        <RibbonMenuRadioItem
          key={unit}
          label={t(`ruler.unit.${unit}`)}
          checked={rulerUnit === unit}
          onPick={() => setRulerUnit(unit)}
        />
      ))}
    </RibbonMenu>
  );
}

/**
 * 页面设置的按钮，设计、视图两个选项卡共用。
 * `autoExpand` 带上「自动扩展」切换按钮（视图选项卡把它放在「显示」组里当勾选项，这里不要）；
 * `extras` 带上跳线样式 / 单位（只在设计选项卡里有；单位与标尺左上角共用同一份本地偏好）。
 */
export function PageSetupButtons({
  autoExpand = false,
  extras = false,
}: {
  autoExpand?: boolean;
  extras?: boolean;
}) {
  return (
    <>
      {autoExpand && <AutoExpandButton />}
      <FitToDrawingButton />
      <OrientationMenu />
      <PageSizeMenu />
      {extras && (
        <>
          <LineJumpMenu />
          <UnitMenu />
        </>
      )}
    </>
  );
}
