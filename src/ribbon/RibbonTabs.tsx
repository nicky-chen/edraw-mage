import type { ComponentType, ReactNode } from "react";
import { useTranslation } from "react-i18next";

import { Icon, type IconName } from "@/components/icons/Icon";
import { cn } from "@/lib/utils";

import {
  BigButton,
  ComboBox,
  GalleryScroller,
  MediumButton,
  RibbonGroup,
  SmallButton,
} from "./RibbonControls";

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

/** 主题缩略图的节点配色。 */
const THEME_NODE_CLASSES = [
  "fill-icon-blue",
  "fill-icon-teal",
  "fill-icon-orange",
  "fill-icon-purple",
  "fill-icon-green",
  "fill-icon-red",
];

/** 竖排的按钮行容器。 */
function Stack({ children, className }: { children: ReactNode; className?: string }) {
  return <div className={cn("flex flex-col gap-0.5", className)}>{children}</div>;
}

function Row({ children }: { children: ReactNode }) {
  return <div className="flex items-center gap-0.5">{children}</div>;
}

/** 主题缩略图：四个节点的小示意图，只用节点色区分主题。 */
function ThemeThumb({ node, label, active }: { node: string; label: string; active?: boolean }) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      aria-pressed={active}
      className={cn("rounded-md p-0.5 hover:bg-secondary", active && "bg-accent")}
    >
      <svg viewBox="0 0 44 32" width={44} height={32} aria-hidden="true">
        <path d="M8 8h12v8h8v8h8" className="fill-none stroke-icon-ink" strokeWidth={1.2} />
        <rect x="2" y="4" width="12" height="8" rx="1.5" className={node} />
        <rect x="14" y="12" width="12" height="8" rx="1.5" className={node} />
        <rect x="26" y="20" width="12" height="8" rx="1.5" className={node} />
        <rect x="22" y="2" width="12" height="8" rx="1.5" className={cn(node, "opacity-60")} />
      </svg>
    </button>
  );
}

function HomeTab() {
  const { t } = useTranslation();
  const b = (id: string) => t(`ribbon.${id}`);
  const g = (id: string) => t(`ribbon.groups.${id}`);
  return (
    <>
      <RibbonGroup>
        <BigButton icon="painter" label={b("formatPainter")} tall />
        <div className="flex gap-0.5 pt-1.5">
          <SmallButton icon="cut" label={b("cut")} iconOnly />
          <SmallButton icon="copy" label={b("copy")} iconOnly />
          <SmallButton icon="paste" label={b("paste")} iconOnly menu />
        </div>
      </RibbonGroup>
      <RibbonGroup label={g("font")} launcher>
        <Stack>
          <Row>
            <ComboBox value="Microsoft YaHei" wide />
            <ComboBox value="10" />
            <SmallButton icon="fontUp" label={b("fontIncrease")} iconOnly />
            <SmallButton icon="fontDown" label={b("fontDecrease")} iconOnly />
          </Row>
          <Row>
            <SmallButton icon="bold" label={b("bold")} iconOnly />
            <SmallButton icon="italic" label={b("italic")} iconOnly />
            <SmallButton icon="underline" label={b("underline")} iconOnly />
            <SmallButton icon="superscript" label={b("superscript")} iconOnly menu />
            <SmallButton icon="subscript" label={b("subscript")} iconOnly menu />
            <SmallButton icon="lineSpacing" label={b("lineSpacing")} iconOnly menu />
            <SmallButton icon="bullets" label={b("bullets")} iconOnly menu />
            <SmallButton icon="numbering" label={b("numbering")} iconOnly menu />
            <SmallButton icon="highlight" label={b("highlight")} iconOnly menu />
            <SmallButton icon="fontColor" label={b("fontColor")} iconOnly menu />
          </Row>
        </Stack>
      </RibbonGroup>
      <RibbonGroup label={g("tools")}>
        <Stack>
          <Row>
            <MediumButton icon="select" label={b("select")} menu active />
            <MediumButton icon="shapes" label={b("shapes")} menu />
          </Row>
          <Row>
            <MediumButton icon="textTool" label={b("text")} menu />
            <MediumButton icon="connector" label={b("connector")} menu />
          </Row>
        </Stack>
      </RibbonGroup>
      <RibbonGroup label={g("styles")}>
        <Stack>
          <div className="flex items-start gap-0.5">
            {QUICK_STYLES.map((cls) => (
              <button
                key={cls}
                type="button"
                aria-label={t("ribbon.quickStyle")}
                title={t("ribbon.quickStyle")}
                className="flex h-12 w-7 flex-col items-center rounded-md pt-0.5 hover:bg-secondary"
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
            <GalleryScroller
              prev={t("ribbon.quickStyleGalleryPrev")}
              next={t("ribbon.quickStyleGalleryNext")}
            />
          </div>
          <Row>
            <SmallButton icon="fill" label={b("fill")} menu />
            <SmallButton icon="line" label={b("line")} menu />
            <SmallButton icon="shadow" label={b("shadow")} menu />
          </Row>
        </Stack>
      </RibbonGroup>
      <RibbonGroup label={g("arrange")} launcher>
        <Stack>
          <Row>
            <SmallButton icon="position" label={b("position")} menu />
            <SmallButton icon="group" label={b("group")} menu />
            <SmallButton icon="flip" label={b("flip")} menu />
          </Row>
          <Row>
            <SmallButton icon="align" label={b("align")} menu />
            <SmallButton icon="size" label={b("size")} menu />
            <SmallButton icon="lock" label={b("lock")} menu />
          </Row>
        </Stack>
      </RibbonGroup>
      <RibbonGroup label={g("replace")}>
        <Stack>
          <SmallButton icon="rotate" label={b("rotate")} menu />
          <SmallButton icon="replaceShape" label={b("replaceShape")} menu />
        </Stack>
      </RibbonGroup>
    </>
  );
}

function InsertTab() {
  const { t } = useTranslation();
  const b = (id: string) => t(`ribbon.${id}`);
  const g = (id: string) => t(`ribbon.groups.${id}`);
  return (
    <>
      <RibbonGroup label={g("page")}>
        <BigButton icon="page" label={b("blankPage")} />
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
        <BigButton icon="vectorText" label={b("vectorText")} />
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
  const b = (id: string) => t(`ribbon.${id}`);
  const g = (id: string) => t(`ribbon.groups.${id}`);
  return (
    <>
      <RibbonGroup>
        <BigButton icon="beautify" label={b("oneClickBeautify")} tall />
      </RibbonGroup>
      <RibbonGroup label={g("beautify")}>
        <div className="flex items-start gap-0.5">
          {THEME_NODE_CLASSES.map((node, i) => (
            <ThemeThumb key={node} node={node} label={b("theme")} active={i === 0} />
          ))}
          <GalleryScroller
            prev={t("ribbon.themeGalleryPrev")}
            next={t("ribbon.themeGalleryNext")}
          />
        </div>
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

function CheckItem({ label, checked, icon }: { label: string; checked: boolean; icon?: IconName }) {
  return (
    <button
      type="button"
      role="checkbox"
      aria-checked={checked}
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
  const b = (id: string) => t(`ribbon.${id}`);
  const g = (id: string) => t(`ribbon.groups.${id}`);
  return (
    <>
      <RibbonGroup label={g("slideshow")} launcher>
        <BigButton icon="slideshowFirst" label={b("slideshowFromFirst")} />
        <BigButton icon="slideshowCurrent" label={b("slideshowFromCurrent")} />
        <BigButton icon="slideshowCustom" label={b("slideshowCustom")} />
      </RibbonGroup>
      <RibbonGroup label={g("view")}>
        <BigButton icon="normalView" label={b("normalView")} active />
        <BigButton icon="backgroundView" label={b("backgroundView")} />
      </RibbonGroup>
      <RibbonGroup label={g("display")} launcher>
        <div className="grid grid-cols-3 content-start gap-x-3 gap-y-1">
          <CheckItem label={b("showRuler")} checked />
          <CheckItem label={b("pageBreak")} checked />
          <CheckItem label={b("guides")} checked />
          <CheckItem label={b("margins")} checked />
          <CheckItem label={b("gridlines")} checked={false} icon="gridBorder" />
          <CheckItem label={b("autoExpand")} checked />
          <CheckItem label={b("actionButton")} checked />
          <CheckItem label={b("quickLink")} checked />
        </div>
      </RibbonGroup>
      <RibbonGroup label={g("zoom")}>
        <Stack>
          <Row>
            <SmallButton icon="zoomOut" label={b("zoomOut")} menu />
            <SmallButton icon="pagePreview" label={b("pagePreview")} />
          </Row>
          <Row>
            <SmallButton icon="fitWidth" label={b("fitWidth")} />
            <SmallButton icon="fitPage" label={b("fitPage")} />
          </Row>
        </Stack>
      </RibbonGroup>
      <RibbonGroup label={g("pageSetup")}>
        <BigButton icon="fitToDrawing" label={b("fitToDrawing")} />
        <BigButton icon="orientation" label={b("orientation")} />
        <BigButton icon="pageSize" label={b("pageSize")} />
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
