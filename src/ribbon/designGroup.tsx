import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";

import { Icon, type IconName } from "@/components/icons/Icon";
import { useEditorActions } from "@/lib/editorActions";
import { assetIdOfHref, chooseImage, readImagePick } from "@/lib/imageAssets";
import { assetUpload } from "@/lib/ipc";
import {
  FRAME_PRESET_IDS,
  WATERMARK_PRESET_IDS,
  framePreset,
  sameSettings,
  watermarkPreset,
} from "@/lib/pageDecorations";
import type { FrameSides } from "@/lib/types/bindings/FrameSides";
import type { TitlePosition } from "@/lib/types/bindings/TitlePosition";
import { cn } from "@/lib/utils";

import { BigButton } from "./RibbonControls";
import {
  BigButtonTrigger,
  RibbonMenu,
  RibbonMenuIconItem,
  RibbonMenuRadioItem,
  RibbonMenuSeparator,
  type RibbonMenuTriggerProps,
} from "./RibbonMenu";

// 「设计」选项卡「背景」组里这一轮接通的三个按钮：网格背景（显示开关）、边框和标题（页面属性）、
// 水印（页面属性）。后两个是「切换 + 下拉」的分体大按钮：主体切换开 / 关，箭头打开预置菜单。

/**
 * 分体大按钮的触发器：主体（图标在上、标签在下）切换当前页的开关，右侧的箭头点开预置菜单。
 * 两半连体：`aria-pressed` 只在主体上，`aria-haspopup` / `aria-expanded` 只在箭头上。
 */
function BigSplitTrigger({
  label,
  disabled,
  open,
  toggle,
  icon,
  active,
  onMain,
  arrowLabel,
}: RibbonMenuTriggerProps & {
  icon: IconName;
  /** 主体此刻是否生效（当前页有这个页面属性）。 */
  active: boolean;
  /** 点主体：切换开 / 关。 */
  onMain: () => void;
  /** 箭头的无障碍名称（「…的更多选项」）。 */
  arrowLabel: string;
}) {
  const state = (on: boolean) =>
    on ? "bg-accent text-primary hover:bg-accent" : "text-foreground hover:bg-secondary";
  return (
    <span className={cn("inline-flex h-14 items-stretch", disabled && "text-disabled")}>
      <button
        type="button"
        title={label}
        aria-label={label}
        aria-pressed={active}
        disabled={disabled}
        onClick={onMain}
        className={cn(
          "flex w-12 flex-col items-center justify-start gap-0.5 rounded-l-md pb-0.5 pt-1 text-xs leading-4",
          disabled ? "text-disabled" : state(active),
        )}
      >
        <Icon name={icon} size={32} className={cn(disabled && "opacity-50")} />
        <span className="whitespace-nowrap">{label}</span>
      </button>
      <button
        type="button"
        title={arrowLabel}
        aria-label={arrowLabel}
        aria-haspopup="menu"
        aria-expanded={open}
        disabled={disabled}
        onClick={toggle}
        className={cn(
          "flex w-5 items-center justify-center rounded-r-md",
          disabled ? "text-disabled" : state(open),
        )}
      >
        <Icon name="caretDown" size={10} className={cn(!open && !disabled && "text-tertiary")} />
      </button>
    </span>
  );
}

/** 「边框和标题」预置的示意小图形：页面轮廓 + 边框线 + 标题条（自绘，只用图标色）。 */
function FrameGlyph({ sides, position }: { sides: FrameSides; position: TitlePosition }) {
  const ink = "stroke-icon-ink";
  const inner = { x: 6, y: 5.5, w: 20, h: 13 };
  const top = inner.y;
  const bottom = inner.y + inner.h;
  const bar = { w: 7, h: 2.2 };
  const barY = position === "top_center" ? top + 0.6 : bottom - bar.h - 0.6;
  const barX =
    position === "bottom_left"
      ? inner.x + 0.8
      : position === "bottom_right"
        ? inner.x + inner.w - bar.w - 0.8
        : inner.x + (inner.w - bar.w) / 2;
  return (
    <svg viewBox="0 0 32 24" width={22} height={17} fill="none" aria-hidden="true" className="shrink-0">
      <rect
        x={2.5}
        y={2.5}
        width={27}
        height={19}
        rx={1.5}
        className="stroke-icon-gray"
        strokeWidth={1}
        strokeDasharray="2 2"
      />
      {(sides === "all" || sides === "top" || sides === "top_bottom") && (
        <path d={`M${inner.x} ${top}H${inner.x + inner.w}`} className={ink} strokeWidth={1.4} />
      )}
      {(sides === "all" || sides === "bottom" || sides === "top_bottom") && (
        <path d={`M${inner.x} ${bottom}H${inner.x + inner.w}`} className={ink} strokeWidth={1.4} />
      )}
      {sides === "all" && (
        <>
          <path d={`M${inner.x} ${top}V${bottom}`} className={ink} strokeWidth={1.4} />
          <path d={`M${inner.x + inner.w} ${top}V${bottom}`} className={ink} strokeWidth={1.4} />
        </>
      )}
      <rect x={barX} y={barY} width={bar.w} height={bar.h} rx={0.6} className="fill-icon-blue" />
    </svg>
  );
}

/** 水印预置的示意小图形：页面轮廓 + 几道 45° 的斜杠。 */
function WatermarkGlyph() {
  return (
    <svg viewBox="0 0 32 24" width={22} height={17} fill="none" aria-hidden="true" className="shrink-0">
      <rect
        x={2.5}
        y={2.5}
        width={27}
        height={19}
        rx={1.5}
        className="stroke-icon-gray"
        strokeWidth={1}
      />
      <path
        d="M9 17 15 7M15 17 21 7M21 17 27 7"
        className="stroke-icon-blue"
        strokeWidth={1.6}
        strokeLinecap="round"
      />
    </svg>
  );
}

/** 下拉里的一项（带图标 / 示意小图）：用 `RibbonMenuRadioItem` 的勾选标出当前的预置。 */
function presetItem(label: string, checked: boolean, glyph: ReactNode, onPick: () => void) {
  return (
    <RibbonMenuRadioItem
      key={label}
      label={label}
      checked={checked}
      iconNode={glyph}
      onPick={onPick}
    />
  );
}

/**
 * 网格背景：切换画布上的网格线（与视图选项卡的「网格线」是同一个显示开关）。
 * 按下态 = 现在开着网格线。
 */
export function GridBackgroundButton() {
  const { t } = useTranslation();
  const { scene, view, setView } = useEditorActions();
  return (
    <BigButton
      icon="bgGrid"
      label={t("ribbon.bgGrid")}
      active={view.grid}
      disabled={!scene}
      onClick={() => setView({ grid: !view.grid })}
    />
  );
}

/**
 * 边框和标题：主体切换当前页有没有边框和标题（打开时用「四边框 · 底部居中标题」），
 * 箭头打开预置菜单与「边框和标题选项…」对话框。
 */
export function BorderTitleButton() {
  const { t } = useTranslation();
  const { scene, page, openFrameTitle } = useEditorActions();
  const frame = scene?.page.frame ?? null;
  const pageName = scene?.page.name ?? "";
  const label = t("ribbon.borderTitle");
  return (
    <RibbonMenu
      label={label}
      icon="borderTitle"
      disabled={!scene}
      trigger={BigSplitTrigger}
      triggerProps={{
        active: frame !== null,
        onMain: () =>
          page(
            frame === null
              ? { kind: "set_frame", frame: framePreset("bottomCenter", pageName) }
              : { kind: "set_frame", frame: null },
          ),
        arrowLabel: t("ribbon.moreOptionsNamed", { name: label }),
      }}
    >
      <RibbonMenuRadioItem
        label={t("ribbon.frameMenu.none")}
        checked={frame === null}
        onPick={() => page({ kind: "set_frame", frame: null })}
      />
      {FRAME_PRESET_IDS.map((id) => {
        const preset = framePreset(id, pageName);
        return presetItem(
          t(`ribbon.frameMenu.presets.${id}`),
          sameSettings(frame, preset),
          <FrameGlyph
            sides={(preset.border?.sides ?? "all") as FrameSides}
            position={(preset.title?.position ?? "bottom_center") as TitlePosition}
          />,
          () => page({ kind: "set_frame", frame: preset }),
        );
      })}
      <RibbonMenuSeparator />
      <RibbonMenuIconItem
        label={t("ribbon.frameMenu.options")}
        icon="borderTitle"
        onPick={openFrameTitle}
      />
    </RibbonMenu>
  );
}

/**
 * 水印：主体切换当前页有没有水印（打开时用「草稿」），箭头打开预置文字菜单与
 * 「自定义水印…」对话框。
 */
/** 背景图的三种摆放方式（与引擎的 `BackgroundFit` 一一对应）。 */
const BACKGROUND_FITS = ["stretch", "tile", "center"] as const;

/**
 * 「背景图片」：选一张图存进资源表，再把当前页的背景图设成它（默认铺满）；
 * 下拉里切换摆放方式、或把背景图去掉。图片本身是资源、文档只记引用。
 */
export function BackgroundImageButton() {
  const { t } = useTranslation();
  const { scene, page } = useEditorActions();
  const current = scene?.page.background_image ?? null;
  const label = t("ribbon.bgImage");
  const withFit = (fit: (typeof BACKGROUND_FITS)[number]) => {
    const assetId = assetIdOfHref(current?.href);
    if (!current || !assetId) return;
    page({
      kind: "set_background_image",
      image: { asset_id: assetId, fit, width: current.width, height: current.height },
    });
  };
  const choose = async () => {
    const choice = await chooseImage();
    if (!choice) return;
    const content = await readImagePick(choice);
    const uploaded = await assetUpload({ data_url: content.data_url, name: content.name });
    page({
      kind: "set_background_image",
      image: {
        asset_id: uploaded.id,
        fit: current?.fit ?? "stretch",
        width: uploaded.width_pt,
        height: uploaded.height_pt,
      },
    });
  };
  return (
    <RibbonMenu
      label={label}
      icon="bgImage"
      disabled={!scene}
      trigger={BigButtonTrigger}
    >
      <RibbonMenuIconItem
        label={t("ribbon.backgroundImage.pick")}
        icon="image"
        onPick={() => void choose()}
      />
      <RibbonMenuSeparator />
      {BACKGROUND_FITS.map((fit) => (
        <RibbonMenuRadioItem
          key={fit}
          label={t(`ribbon.backgroundImage.${fit}`)}
          checked={current?.fit === fit}
          disabled={!current}
          onPick={() => withFit(fit)}
        />
      ))}
      <RibbonMenuSeparator />
      <RibbonMenuIconItem
        label={t("ribbon.backgroundImage.remove")}
        icon="trash"
        disabled={!current}
        onPick={() => page({ kind: "set_background_image", image: null })}
      />
    </RibbonMenu>
  );
}

export function WatermarkButton() {
  const { t } = useTranslation();
  const { scene, page, openWatermark } = useEditorActions();
  const watermark = scene?.page.watermark ?? null;
  const label = t("ribbon.watermark");
  const presetOf = (id: (typeof WATERMARK_PRESET_IDS)[number]) =>
    watermarkPreset(t(`ribbon.watermarkMenu.presets.${id}`));
  return (
    <RibbonMenu
      label={label}
      icon="watermark"
      disabled={!scene}
      trigger={BigSplitTrigger}
      triggerProps={{
        active: watermark !== null,
        onMain: () =>
          page(
            watermark === null
              ? { kind: "set_watermark", watermark: presetOf("draft") }
              : { kind: "set_watermark", watermark: null },
          ),
        arrowLabel: t("ribbon.moreOptionsNamed", { name: label }),
      }}
    >
      <RibbonMenuRadioItem
        label={t("ribbon.watermarkMenu.none")}
        checked={watermark === null}
        onPick={() => page({ kind: "set_watermark", watermark: null })}
      />
      {WATERMARK_PRESET_IDS.map((id) => {
        const preset = presetOf(id);
        return presetItem(
          t(`ribbon.watermarkMenu.presets.${id}`),
          sameSettings(watermark, preset),
          <WatermarkGlyph />,
          () => page({ kind: "set_watermark", watermark: preset }),
        );
      })}
      <RibbonMenuSeparator />
      <RibbonMenuIconItem
        label={t("ribbon.watermarkMenu.options")}
        icon="watermark"
        onPick={openWatermark}
      />
    </RibbonMenu>
  );
}