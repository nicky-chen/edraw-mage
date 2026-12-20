import { JUMP_STYLES } from "@/lib/sheetFormats";
import { useState } from "react";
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
  RibbonMenuChoices,
  RibbonMenuList,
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
    <RibbonMenu icon="orientation" label={t("ribbon.orientation")} trigger={BigButtonTrigger}>
      <RibbonMenuChoices
        options={[
          { value: "landscape", label: m("orientationLandscape") },
          { value: "portrait", label: m("orientationPortrait") },
        ]}
        value={orientation}
        onPick={setOrientation}
      />
    </RibbonMenu>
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
        value={draft.width}
        min={PAGE_SIZE_LIMITS.min}
        max={PAGE_SIZE_LIMITS.max}
        onCommit={(next) => setDraft((current) => ({ ...current, width: next }))}
      />
      <NumberField
        label={t("common.height")}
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
  const matched = current ? matchPreset(current.width, current.height) : null;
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
    <RibbonMenu onOpen={() => setEditing(false)} icon="pageSize" label={t("ribbon.pageSize")} trigger={BigButtonTrigger}>
      {editing && current ? (
        <CustomSizeForm
          width={current.width}
          height={current.height}
          onApply={(width, height) => page({ kind: "resize", width, height })}
        />
      ) : (
        <>
          <RibbonMenuList
            options={PAGE_PRESETS.map((preset) => ({ value: preset.id, label: preset.id }))}
            value={matched?.id}
            onPick={(id) => page({ kind: "resize", ...presetSize(id, orientation) })}
          />
          <RibbonMenuSeparator />
          <button
            type="button"
            aria-current={matched === null ? "true" : undefined}
            onClick={() => setEditing(true)}
            className={cn(
              "flex w-full items-center gap-2 rounded-sm px-2 py-1 text-left hover:bg-accent hover:text-primary",
              matched === null && "bg-accent text-primary",
            )}
          >
            <span className="flex w-4 shrink-0 items-center justify-center text-tertiary">
              <Icon name="unit" size={16} />
            </span>
            {t("ribbon.pageSizeCustom")}
          </button>
        </>
      )}
    </RibbonMenu>
  );
}

/** 跳线样式（大按钮下拉）：无与六种交点样式，当前值打勾。 */
function LineJumpMenu() {
  const { t } = useTranslation();
  const { scene, page } = useEditorActions();
  const current = scene?.page.line_jump ?? null;
  const options: Array<{ value: LineJumpStyle | null; label: string }> = [
    { value: null, label: t("ribbon.lineJump.none") },
    ...JUMP_STYLES.map(value => ({ value, label: t(`ribbon.lineJump.${value}`) })),
  ];
  return (
    <RibbonMenu icon="jumper" label={t("ribbon.jumper")} trigger={BigButtonTrigger}>
      {options.map((option) => (
        <RibbonMenuRadioItem
          key={option.label}
          label={option.label}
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
    <RibbonMenu icon="unit" label={t("ribbon.unit")} trigger={BigButtonTrigger}>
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
