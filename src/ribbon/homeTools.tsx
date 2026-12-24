import { usePortDefinition } from "./PortDefinition";
import { commandKeys } from "@/lib/shortcuts";
import { brushState, pasteAvailable, toggleBrush } from "./clipboardTools";
import { Lasso, Shapes, TextCursorInput, Waypoints } from "lucide-react";
import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";

import { Icon, type IconName } from "@/components/icons/Icon";
import { styleChange, useEditorActions, type DrawingShape } from "@/lib/editorActions";
import type { ConnectorKind } from "@/lib/types/bindings/ConnectorKind";
import { chooseConnector, connectorTools, drawingTools, selectionKinds } from "./drawingTools";
import { allowsStyle, clipboardCaps, hasSelectableKind, selectionCaps } from "@/lib/selectionCaps";
import { cn } from "@/lib/utils";

import { RibbonGroup } from "./RibbonControls";
import {
  RibbonMenu,
  RibbonMenuCheckItem,
  RibbonMenuIconItem,
  RibbonMenuRadioItem,
  RibbonMenuSeparator,
  SplitTrigger,
} from "./RibbonMenu";

// 「开始」选项卡的「剪贴板」与「工具」两个分组：主体按钮用当前工具 / 执行当前动作，
// 右侧的箭头点开下拉换工具、开关选项。下拉里的每一项要么真能用，要么是 disabled 并提示「即将推出」。

/** 图标表里没有的小图形：绘图工具、线型，以及「选中全部」「按类型选择」的示意。 */
type GlyphName =
  | "rectangle"
  | "ellipse"
  | "line"
  | "orthogonal"
  | "port"
  | "fixedText"
  | "fitText"
  | "bezier"
  | "selectAll"
  | "byKind"
  | "curved"
  | "straight"
  | "freehand";

/** 24 网格、1.8 描边的小图形，与自绘图标同一套视觉规格；只用图标色。 */
function Glyph({ name, size = 18 }: { name: GlyphName; size?: number }) {
  const ink = "stroke-icon-ink";
  return (
    <svg
      viewBox="0 0 24 24"
      width={size}
      height={size}
      fill="none"
      strokeWidth={size === 18 ? 1.8 : 2.5}
      strokeLinecap="round"
      strokeLinejoin="round"
      className="shrink-0"
      aria-hidden="true"
    >
      {(name === "fixedText" || name === "fitText") && (
        <>
          <rect x="1" y="1" width="22" height="22" strokeDasharray="1 4" className={ink} />
          <path d="M7 9V7H17V9M12 7V17M10 17H14" className={ink} />
          {name === "fixedText" && <path d="M2 22L22 2" className={ink} />}
        </>
      )}
      {name === "port" && (
        <g className={ink}>
          <path d="M5 5l14 14M19 5L5 19" strokeWidth="2.4" />
          {[
            [6, 6],
            [18, 6],
            [6, 18],
            [18, 18],
          ].map(([x, y]) => (
            <circle
              key={x + "-" + y}
              cx={x}
              cy={y}
              r="1.8"
              className="fill-icon-gray stroke-none"
            />
          ))}
        </g>
      )}
      {name === "rectangle" && (
        <rect x="3" y="4" width="18" height="16" strokeWidth="2.6" className={ink} />
      )}
      {name === "ellipse" && (
        <ellipse cx="12" cy="12" rx="9.3" ry="7.5" strokeWidth="2.6" className={ink} />
      )}
      {name === "line" && <path d="M4 18 20 6" strokeWidth="2.7" className={ink} />}
      {name === "bezier" && (
        <g className="fill-icon-ink">
          <path
            d="M11 5C21 5 21 19 11 19"
            strokeWidth="2.5"
            className="fill-none stroke-icon-gray"
          />
          <circle cx="6" cy="5" r="2.6" />
          <circle cx="6" cy="19" r="2.6" />
        </g>
      )}
      {name === "selectAll" && (
        <rect x="4" y="4" width="16" height="16" rx="1.5" strokeDasharray="3 2.4" className={ink} />
      )}
      {name === "byKind" && (
        <>
          <rect x="4" y="4.5" width="7.5" height="6" rx="1" className={ink} />
          <circle cx="16.5" cy="16" r="3.4" className={ink} />
          <path d="M5 16.5h5.5M7.75 13.75v5.5" className={ink} />
        </>
      )}
      {(name === "curved" || name === "straight" || name === "orthogonal") && (
        <g className="fill-icon-ink">
          <path
            d={
              name === "curved"
                ? "M10 6H12C17 6 17 12 12 12S7 18 12 18H14"
                : name === "straight"
                  ? "M8.5 8.5L15.5 15.5"
                  : "M10 6H13V18H14"
            }
            className="fill-none stroke-icon-ink"
            strokeWidth="2.6"
          />
          <circle cx="5" cy="5.5" r="2.6" />
          <circle cx="19" cy="18.5" r="2.6" />
        </g>
      )}
      {name === "freehand" && (
        <g className={ink} strokeWidth="2.7">
          <path d="M5 16C-1 7 20 7 21 13Q22 17 18 18M15 4L10 20" />
          <circle cx="10" cy="15" r="1.8" className="fill-icon-ink" />
        </g>
      )}
    </svg>
  );
}

/** 绘图工具的小图形（下拉项与主体按钮共用）。 */
export const symbolTools = [
  "rectangle",
  "pentagon",
  "star5",
  "line",
  "rounded_rectangle",
  "ellipse",
  "quarter_arc",
  "spiral",
] as const;

export function DrawingGlyph({
  name,
  size = 18,
}: {
  name: DrawingShape | "line" | "bezier" | "pencil";
  size?: number;
}) {
  const { symbols } = useEditorActions();
  if (name === "pencil") return <Icon name="pencil" size={size} />;
  if (name === "line" || name === "bezier" || name === "rectangle" || name === "ellipse")
    return <Glyph name={name} size={size} />;
  const item = symbols
    .find((group) => group.category === "basic")
    ?.symbols.find((entry) => entry.id === name);
  if (!item) return <Shapes size={size} />;
  return (
    <svg
      aria-hidden
      width={size}
      height={size}
      viewBox={"0 0 " + item.width + " " + item.height}
      className="overflow-visible fill-none stroke-icon-ink p-0.5"
    >
      <path
        d={item.path}
        strokeWidth={1.6}
        strokeLinejoin="round"
        vectorEffect="non-scaling-stroke"
      />
    </svg>
  );
}

/** 剪贴板四宫格里的一格：上排剪切与格式刷，下排复制与粘贴。 */
function CellButton({
  icon,
  label,
  shortcut,
  disabled,
  active = false,
  onClick,
  onDoubleClick,
}: {
  icon: IconName;
  label: string;
  shortcut?: string;
  disabled?: boolean;
  active?: boolean;
  onClick: () => void;
  onDoubleClick?: () => void;
}) {
  return (
    <button
      type="button"
      title={shortcut ? label + " · " + shortcut : label}
      aria-label={label}
      aria-pressed={active}
      disabled={disabled}
      onClick={onClick}
      onDoubleClick={onDoubleClick}
      className={cn(
        "flex h-6 w-7 items-center justify-center rounded-md",
        disabled ? "text-disabled" : "text-foreground hover:bg-secondary",
        active && "bg-accent text-primary hover:bg-accent",
      )}
    >
      <Icon name={icon} size={17} className={cn(disabled && "opacity-50")} />
    </button>
  );
}

/**
 * 「剪贴板」分组：四宫格——右下「粘贴」（主体直接粘，箭头点开「粘贴 / 选择性粘贴…」），
 * 左上剪切，左下复制，右上格式刷（点一下吸取样式、点目标套用；双击 = 锁定，连续套用）。
 */
export function ClipboardGroup() {
  const { t } = useTranslation();
  const actions = useEditorActions();
  const { scene } = actions;
  const paste = t("ribbon.paste");
  const clipboard = clipboardCaps(scene);
  const brush = brushState(actions);
  const canPaste = pasteAvailable(actions);
  return (
    <RibbonGroup label={t("ribbon.groups.clipboard")}>
      <div className="home-clipboard grid grid-flow-col grid-rows-2 gap-x-1 gap-y-2.5 pt-1">
        <CellButton
          icon="cut"
          label={t("ribbon.cut")}
          shortcut={commandKeys("cut")}
          disabled={!clipboard.cut}
          onClick={() => actions.clipboard("cut")}
        />
        <CellButton
          icon="copy"
          label={t("ribbon.copy")}
          shortcut={commandKeys("copy")}
          disabled={!clipboard.copy}
          onClick={() => actions.clipboard("copy")}
        />
        {/* 格式刷：点一下吸取当前选中元素的样式，再点目标元素套用（用完即收）；双击锁定，
            套用一次后不收。进行中再点一下 = 解除 */}
        <CellButton
          icon="painter"
          label={t("ribbon.formatPainter")}
          active={brush.active}
          disabled={!brush.available}
          onClick={() => toggleBrush(actions)}
          onDoubleClick={() => actions.lockFormatBrush()}
        />
        <RibbonMenu
          label={paste}
          description={t("ribbon.hint.paste") + " · " + commandKeys("paste")}
          disabled={!canPaste}
          trigger={SplitTrigger}
          triggerProps={{
            size: "icon",
            iconNode: <Icon name="paste" size={17} />,
            onMain: () => actions.clipboard("paste"),
            arrowLabel: t("ribbon.moreOptionsNamed", { name: paste }),
          }}
        >
          <RibbonMenuIconItem
            label={paste}
            title={paste + " · " + commandKeys("paste")}
            icon="paste"
            disabled={!canPaste}
            onPick={() => actions.clipboard("paste")}
          />
          <RibbonMenuIconItem
            label={t("ribbon.clipboard.pasteSpecial")}
            title={t("ribbon.clipboard.pasteSpecial") + " · " + commandKeys("pasteSpecial")}
            disabled={!canPaste}
            iconNode={
              <span className="flex h-4 w-4 shrink-0 items-center justify-center">
                <Icon name="paste" size={16} />
              </span>
            }
            onPick={() => actions.openPasteSpecial()}
          />
        </RibbonMenu>
      </div>
    </RibbonGroup>
  );
}

/** 连接线工具主体按钮的图标：直角线用图标表里的「连接线」，曲线 / 直线用小图形。 */
function connectorGlyph(kind: ConnectorKind, size: number): ReactNode {
  if (kind === "curved") return <Glyph name="curved" size={size} />;
  if (kind === "straight") return <Glyph name="straight" size={size} />;
  return <Icon name="connector" size={size} />;
}

/** 部分开启时保留半选，下一次操作统一开启。 */
function checkedState(values: boolean[]): boolean | "mixed" {
  return values.every(Boolean) ? true : values.some(Boolean) ? "mixed" : false;
}

/**
 * 「工具」分组：选择 / 形状 / 文本 / 连接线四个分体按钮——主体用当前工具，箭头点开下拉：
 * 选择（套索、全选、按类型与层选择）、形状（矩形 / 椭圆 / 线条、重复当前工具）、
 * 文本（文本框大小随不随文字走、自动换行）、连接线（线型、重复、自动避障）。
 */
export function ToolsGroup() {
  const ports = usePortDefinition();
  const { t } = useTranslation();
  const actions = useEditorActions();
  const { scene, tool, drawTool, connectorKind, repeatTool, avoidObstacles } = actions;
  const { freehandConnector } = actions;
  const b = (id: string) => t(`ribbon.${id}`);
  const more = (name: string) => t("ribbon.moreOptionsNamed", { name });
  const { items: selected, connectorCount } = selectionCaps(scene);
  const textItems = selected.filter(
    (item) =>
      item.kind === "shape" ||
      item.kind === "text" ||
      (item.kind === "connector" && item.text.length > 0),
  );
  const writable = textItems.filter((item) => allowsStyle(item, selected.length, "text"));
  const targets = writable.length ? writable : textItems;
  const hasText = !!writable.length || !selected.length;
  const wrap = targets.length
    ? checkedState(targets.map((item) => item.text_wrap !== false))
    : actions.textDefaults?.wrap !== false;
  const resizeWithText = targets.length
    ? checkedState(targets.map((item) => item.auto_fit === "resize_shape"))
    : actions.textDefaults?.auto_fit !== "none";
  const applyText = (patch: NonNullable<typeof actions.textDefaults>) => {
    if (targets.length) actions.setTextProps(patch);
    else actions.setTextDefaults?.({ ...actions.textDefaults, ...patch });
  };

  // 自动避障：选中的全是连接线时反映那几条的现状，改的是它们（顺带记作新线的默认值）；
  // 否则是新线默认值的开关
  const connectorsOnly = connectorCount > 0 && selected.length === connectorCount;
  const lines = connectorsOnly ? selected.filter((item) => allowsStyle(item, selected.length)) : [];
  const avoidChecked = connectorsOnly
    ? checkedState((lines.length ? lines : selected).map((item) => item.avoid ?? true))
    : avoidObstacles;
  const setAvoid = (avoid: boolean) => {
    actions.setAvoidObstacles(avoid);
    if (connectorsOnly) actions.setStyle({ ...styleChange({}), avoid });
  };

  const selectLabel = b("select");
  const shapesLabel = b("shapes");
  const textLabel = b("text");
  const connectorLabel = b("connector");
  const toggleRepeat = () => actions.setRepeatTool(!repeatTool);

  return (
    <RibbonGroup label={t("ribbon.groups.tools")}>
      {ports.dialog}
      <div className="home-tools flex flex-col gap-1.5 pt-0.5">
        <div className="flex items-center gap-0.5">
          <RibbonMenu
            label={selectLabel}
            description={t("ribbon.hint.select")}
            popupClassName="min-w-shape-popup"
            icon="select"
            trigger={SplitTrigger}
            triggerProps={{
              onMain: () => actions.setTool("select"),
              active: tool === "select" || tool === "lasso",
              iconNode: tool === "lasso" ? <Lasso size={20} /> : undefined,
              arrowLabel: more(selectLabel),
            }}
          >
            <RibbonMenuIconItem
              label={selectLabel}
              icon="select"
              active={tool === "select"}
              onPick={() => actions.setTool("select")}
            />
            <RibbonMenuIconItem
              label={t("ribbon.tools.lasso")}
              active={tool === "lasso"}
              iconNode={<Lasso size={16} />}
              onPick={() => actions.setTool("lasso")}
            />
            <RibbonMenuSeparator />
            <RibbonMenuIconItem
              label={t("ribbon.tools.selectAll")}
              iconNode={<Glyph name="selectAll" />}
              title={t("ribbon.tools.selectAll") + " · " + commandKeys("selectAll")}
              disabled={!hasSelectableKind(scene)}
              onPick={() => actions.selectAll()}
            />
            {selectionKinds.map(([kind, label]) => {
              const Symbol = { connector: Waypoints, shape: Shapes, text: TextCursorInput }[kind];
              return (
                <RibbonMenuIconItem
                  key={kind}
                  label={t(label)}
                  iconNode={<Symbol size={16} />}
                  disabled={!hasSelectableKind(scene, kind)}
                  onPick={() => actions.selectByKind([kind])}
                />
              );
            })}
            <RibbonMenuSeparator />
            <RibbonMenuIconItem
              label={t("ribbon.tools.byKind")}
              iconNode={<Glyph name="byKind" />}
              onPick={() => actions.openSelectByKind()}
            />
          </RibbonMenu>
          <RibbonMenu
            label={shapesLabel}
            description={t("ribbon.hint.shapes")}
            popupClassName="tool-popup min-w-shape-popup pt-0"
            trigger={SplitTrigger}
            triggerProps={{
              onMain: () => actions.setDrawTool(drawTool),
              active: tool === "draw",
              arrowLabel: more(shapesLabel),
              iconNode: <DrawingGlyph name={drawTool} size={20} />,
            }}
          >
            {drawingTools.map((name) => (
              <RibbonMenuIconItem
                key={name}
                label={t(`ribbon.tools.${name}`)}
                iconNode={<Glyph name={name} />}
                active={tool === "draw" && drawTool === name}
                onPick={() => actions.setDrawTool(name)}
              />
            ))}
            <RibbonMenuSeparator />
            <RibbonMenuCheckItem
              label={t("ribbon.tools.repeat")}
              checked={repeatTool}
              onPick={toggleRepeat}
            />
          </RibbonMenu>
        </div>
        <div className="flex items-center gap-0.5">
          <RibbonMenu
            label={textLabel}
            description={t("ribbon.hint.text")}
            popupClassName="tool-popup min-w-text-popup pt-1.5 pb-2.5"
            icon="textTool"
            trigger={SplitTrigger}
            triggerProps={{
              // 已经是文本工具时再点主体 = 回到选择
              onMain: () => actions.setTool(tool === "text" ? "select" : "text"),
              active: tool === "text",
              arrowLabel: more(textLabel),
            }}
          >
            <RibbonMenuRadioItem
              label={t("ribbon.tools.noResize")}
              iconNode={<Glyph name="fixedText" />}
              disabled={!hasText}
              checked={resizeWithText === false}
              onPick={() => applyText({ auto_fit: "none" })}
            />
            <RibbonMenuRadioItem
              label={t("ribbon.tools.fitText")}
              iconNode={<Glyph name="fitText" />}
              disabled={!hasText}
              checked={resizeWithText === true}
              onPick={() => applyText({ auto_fit: "resize_shape" })}
            />
            <RibbonMenuSeparator />
            <RibbonMenuCheckItem
              label={t("ribbon.tools.wrap")}
              disabled={!hasText}
              checked={wrap}
              onPick={() => applyText({ wrap: wrap !== true })}
            />
          </RibbonMenu>
          <RibbonMenu
            label={connectorLabel}
            description={t("ribbon.hint.connector")}
            popupClassName="tool-popup min-w-connector-popup pt-0 pb-2.5"
            trigger={SplitTrigger}
            triggerProps={{
              onMain: () =>
                freehandConnector
                  ? actions.setTool("connector")
                  : actions.setConnectorKind(connectorKind),
              active: tool === "connector",
              arrowLabel: more(connectorLabel),
              iconNode: freehandConnector ? (
                <Glyph name="freehand" size={20} />
              ) : (
                connectorGlyph(connectorKind, 20)
              ),
            }}
          >
            {connectorTools.map((kind) => (
              <RibbonMenuIconItem
                key={kind}
                label={t(`ribbon.tools.${kind}`)}
                iconNode={<Glyph name={kind} />}
                active={tool === "connector" && !freehandConnector && connectorKind === kind}
                onPick={() => chooseConnector(actions, kind)}
              />
            ))}
            <RibbonMenuIconItem
              label={t("ribbon.tools.freehand")}
              iconNode={<Glyph name="freehand" />}
              active={tool !== "ports" && freehandConnector}
              onPick={() => chooseConnector(actions, "freehand")}
            />
            <RibbonMenuIconItem
              label={b("portTool")}
              active={tool === "ports"}
              iconNode={<Glyph name="port" />}
              onPick={() => actions.setTool("ports")}
            />
            {ports.menuItem}
            <RibbonMenuSeparator />
            <RibbonMenuCheckItem
              label={t("ribbon.tools.repeat")}
              checked={repeatTool}
              onPick={toggleRepeat}
            />
            <RibbonMenuCheckItem
              label={t("ribbon.tools.avoid")}
              disabled={connectorsOnly && !lines.length}
              checked={avoidChecked}
              onPick={() => setAvoid(avoidChecked !== true)}
            />
          </RibbonMenu>
        </div>
      </div>
    </RibbonGroup>
  );
}
