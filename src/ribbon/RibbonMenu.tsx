import {
  createContext,
  useContext,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ComponentType,
  type CSSProperties,
  type ReactNode,
} from "react";

import { useTranslation } from "react-i18next";

import { Icon, type IconName } from "@/components/icons/Icon";
import { cn } from "@/lib/utils";

import { BigButton, MediumButton, SmallButton } from "./RibbonControls";

export interface RibbonMenuItem {
  label: string;
  onPick: () => void;
  /** 当前值：在列表里高亮。 */
  active?: boolean;
}

/** 浮层内容的收起回调：色板、选项这类自定义内容取值后经它收起（与列表项一致）。 */
const CloseMenu = createContext<() => void>(() => {});

/** 给功能区其他文件里的自定义浮层内容用：取值后收起菜单（如阴影选择器）。 */
export function useCloseRibbonMenu() {
  return useContext(CloseMenu);
}

/** 浮层与窗口边缘至少留的间距。 */
const POPUP_MARGIN = 8;

/** 触发器组件的入参：菜单状态 + 无障碍名称；默认触发器还带图标与纯图标模式。 */
export interface RibbonMenuTriggerProps {
  label: string;
  disabled?: boolean;
  open: boolean;
  toggle: () => void;
  icon?: IconName;
  iconOnly?: boolean;
}

/** 默认触发器：带下拉箭头的小按钮。 */
function ButtonTrigger({
  label,
  disabled,
  open,
  toggle,
  icon = "caretDown",
  iconOnly = false,
}: RibbonMenuTriggerProps) {
  return (
    <SmallButton
      icon={icon}
      label={label}
      menu
      iconOnly={iconOnly}
      disabled={disabled}
      active={open}
      onClick={toggle}
    />
  );
}

/**
 * 功能区下拉菜单：触发器（小按钮或自定义组件）点开是浮层。浮层用 fixed 定位——功能区选项卡面板
 * 为了横向滚动开了 overflow，绝对定位的浮层会被裁掉。点外面 / Esc / 选中一项后收起；
 * 靠近窗口右缘或下缘时自动往回收。
 */
export function RibbonMenu<T extends RibbonMenuTriggerProps = RibbonMenuTriggerProps>({
  label,
  icon,
  disabled,
  items,
  children,
  iconOnly = false,
  trigger,
  triggerProps,
  onOpen,
}: {
  label: string;
  /** 默认触发器（小按钮）的图标；给了 `trigger` 时不需要。 */
  icon?: IconName;
  disabled?: boolean;
  /** 菜单项：点一下执行并收起。 */
  items?: RibbonMenuItem[];
  /** 自定义浮层内容（色板、线宽这类非列表内容）。 */
  children?: ReactNode;
  /** 默认触发器只显示图标。 */
  iconOnly?: boolean;
  /** 自定义触发器组件（下拉框样式的字体 / 字号）。 */
  trigger?: ComponentType<T>;
  /** 给自定义触发器的额外入参（当前值、宽度）。 */
  triggerProps?: Omit<T, keyof RibbonMenuTriggerProps>;
  /** 浮层每次打开时调用（按需取数据，如字体列表）。 */
  onOpen?: () => void;
}) {
  const [anchor, setAnchor] = useState<{ left: number; top: number } | null>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  const popupRef = useRef<HTMLDivElement>(null);
  const open = anchor !== null;

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: PointerEvent) => {
      if (!rootRef.current?.contains(event.target as Node)) setAnchor(null);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      // 菜单打开时 Esc 只关菜单：不再冒泡到 window 上的编辑器快捷键（那会连选中一起清掉）
      event.stopPropagation();
      setAnchor(null);
    };
    document.addEventListener("pointerdown", onPointerDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  // 贴边：浮层伸出窗口右缘 / 下缘就直接把样式挪回来（只动 DOM，不进状态）。
  // 打开后才取到的内容（字体列表）把浮层撑大时要再贴一次，所以盯着它的尺寸。
  useLayoutEffect(() => {
    const popup = popupRef.current;
    if (!open || !popup) return;
    const keepInside = () => {
      const box = popup.getBoundingClientRect();
      const shiftX = Math.min(0, window.innerWidth - POPUP_MARGIN - box.right);
      const shiftY = Math.min(0, window.innerHeight - POPUP_MARGIN - box.bottom);
      if (shiftX < -0.5) popup.style.left = `${box.left + shiftX}px`;
      if (shiftY < -0.5) popup.style.top = `${box.top + shiftY}px`;
    };
    keepInside();
    const observer = new ResizeObserver(keepInside);
    observer.observe(popup);
    return () => observer.disconnect();
  }, [open]);

  const toggle = () => {
    if (disabled) return;
    if (open) {
      setAnchor(null);
      return;
    }
    const rect = rootRef.current?.getBoundingClientRect();
    setAnchor(rect ? { left: rect.left, top: rect.bottom } : { left: 0, top: 0 });
    onOpen?.();
  };

  const pick = (onPick: () => void) => {
    setAnchor(null);
    onPick();
  };

  // 调用处的 triggerProps 已按 `trigger` 的入参校验过；这里按公共入参渲染，额外入参原样透传
  const Trigger = (trigger ?? ButtonTrigger) as ComponentType<RibbonMenuTriggerProps>;
  return (
    <div ref={rootRef} className="relative">
      <Trigger
        label={label}
        disabled={disabled}
        open={open}
        toggle={toggle}
        icon={icon}
        iconOnly={iconOnly}
        {...(triggerProps as object)}
      />
      {anchor && (
        <div
          ref={popupRef}
          role="menu"
          aria-label={label}
          style={{ position: "fixed", left: anchor.left, top: anchor.top }}
          className="z-20 mt-0.5 min-w-32 rounded-md border border-border bg-background p-1 text-xs text-foreground shadow-lg"
        >
          {items?.map((item) => (
            <button
              key={item.label}
              type="button"
              role="menuitem"
              aria-current={item.active ? "true" : undefined}
              onClick={() => pick(item.onPick)}
              className={cn(
                "flex w-full items-center rounded-sm px-2 py-1 text-left hover:bg-accent hover:text-primary",
                item.active && "bg-accent text-primary",
              )}
            >
              {item.label}
            </button>
          ))}
          <CloseMenu.Provider value={() => setAnchor(null)}>{children}</CloseMenu.Provider>
        </div>
      )}
    </div>
  );
}

/** 下拉框触发器的额外入参：当前值与宽度档。 */
interface ComboTriggerExtra {
  value: string;
  wide?: boolean;
}

/** 中按钮触发器（工具分组里的「形状」下拉）。 */
export function MediumButtonTrigger({
  label,
  disabled,
  open,
  toggle,
  icon = "shapes",
}: RibbonMenuTriggerProps) {
  return (
    <MediumButton
      icon={icon}
      label={label}
      menu
      disabled={disabled}
      active={open}
      onClick={toggle}
    />
  );
}

/** 下拉框样式的触发器：白底边框盒子 + 当前值 + 小箭头（字体、字号）。 */
function ComboTrigger({
  label,
  disabled,
  open,
  toggle,
  value,
  wide = false,
}: RibbonMenuTriggerProps & ComboTriggerExtra) {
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
        "flex h-6 items-center justify-between gap-2 rounded-sm border border-border bg-background px-2 text-xs text-foreground hover:border-muted-foreground/40",
        wide ? "w-combo-wide" : "w-14",
        disabled && "text-disabled",
        open && "border-primary",
      )}
    >
      <span className="truncate">{value}</span>
      <Icon name="caretDown" size={10} className="shrink-0 text-tertiary" />
    </button>
  );
}

/** 下拉框（字体、字号）：点开是列表浮层。 */
export function RibbonCombo({
  label,
  value,
  wide = false,
  disabled,
  onOpen,
  children,
}: {
  label: string;
  value: string;
  wide?: boolean;
  disabled?: boolean;
  onOpen?: () => void;
  children?: ReactNode;
}) {
  return (
    <RibbonMenu
      label={label}
      disabled={disabled}
      onOpen={onOpen}
      trigger={ComboTrigger}
      triggerProps={{ value, wide }}
    >
      {children}
    </RibbonMenu>
  );
}

/** 菜单里的一行小标题（把色板、线宽、线型分段）。 */
export function RibbonMenuHeading({ children }: { children: ReactNode }) {
  return <div className="px-2 pb-0.5 pt-1.5 text-tertiary">{children}</div>;
}

/** 菜单里的色板：圆角色块，点一下取色。 */
export function RibbonMenuSwatches({
  colors,
  onPick,
}: {
  colors: string[];
  onPick: (color: string) => void;
}) {
  const close = useContext(CloseMenu);
  return (
    <div role="group" className="grid grid-cols-10 gap-1 px-2 py-1">
      {colors.map((color) => (
        <button
          key={color}
          type="button"
          title={color}
          aria-label={color}
          onClick={() => {
            onPick(color);
            close();
          }}
          className="h-4 w-4 rounded-sm border border-border hover:ring-1 hover:ring-primary"
        >
          <span className="block h-full w-full rounded-sm" style={{ backgroundColor: color }} />
        </button>
      ))}
    </div>
  );
}

/** 菜单里的一排选项（线宽 / 线型 / 箭头）：当前值高亮。 */
export function RibbonMenuChoices<T extends string | number>({
  options,
  value,
  onPick,
}: {
  options: Array<{ value: T; label: string }>;
  value: T | undefined;
  onPick: (value: T) => void;
}) {
  const close = useContext(CloseMenu);
  return (
    <div role="group" className="flex flex-wrap gap-1 px-2 py-1">
      {options.map((option) => (
        <button
          key={String(option.value)}
          type="button"
          title={option.label}
          aria-label={option.label}
          aria-pressed={option.value === value}
          onClick={() => {
            onPick(option.value);
            close();
          }}
          className={cn(
            "rounded-sm border px-1.5 py-0.5",
            option.value === value
              ? "border-primary bg-accent text-primary"
              : "border-border hover:border-primary",
          )}
        >
          {option.label}
        </button>
      ))}
    </div>
  );
}

/** 菜单里的长列表（字体、字号）：可滚动，当前值高亮。 */
export function RibbonMenuList<T extends string | number>({
  options,
  value,
  onPick,
}: {
  options: Array<{ value: T; label: string; style?: CSSProperties }>;
  value: T | undefined;
  onPick: (value: T) => void;
}) {
  const close = useContext(CloseMenu);
  return (
    <div role="listbox" className="max-h-64 overflow-y-auto px-1 py-0.5">
      {options.map((option) => (
        <button
          key={String(option.value)}
          type="button"
          role="option"
          aria-selected={option.value === value}
          title={option.label}
          style={option.style}
          onClick={() => {
            onPick(option.value);
            close();
          }}
          className={cn(
            "block w-full truncate rounded-sm px-2 py-0.5 text-left hover:bg-accent hover:text-primary",
            option.value === value && "bg-accent text-primary",
          )}
        >
          {option.label}
        </button>
      ))}
    </div>
  );
}

/** 大按钮触发器的额外入参。 */
export interface BigButtonTriggerExtra {
  /**
   * 按下时不抢焦点：浮层里的东西要插进正在编辑的文字框时用（「字体符号」）——
   * 焦点留在编辑框里，字符才插得进光标处。
   */
  keepFocus?: boolean;
}

/** 大按钮触发器（插入·图部件的「容器 / 形状」、页面设置的方向 / 页面大小）：图标在上、标签在下。 */
export function BigButtonTrigger({
  label,
  disabled,
  open,
  toggle,
  icon = "shapes",
  keepFocus = false,
}: RibbonMenuTriggerProps & BigButtonTriggerExtra) {
  const button = (
    <BigButton icon={icon} label={label} menu disabled={disabled} active={open} onClick={toggle} />
  );
  return keepFocus ? (
    // 按下时的默认行为是把焦点挪到按钮上（编辑框随之失焦提交）：拦下它，点击照常
    <span className="flex" onMouseDown={(event) => event.preventDefault()}>
      {button}
    </span>
  ) : (
    button
  );
}

/** 菜单里的分隔线：把文件弹层这类菜单分段。 */
export function RibbonMenuSeparator() {
  return <div role="separator" className="mx-1 my-1 h-px bg-border" />;
}

/**
 * 菜单里的一行：图标 + 文案，右侧可带附加内容（子菜单箭头、快捷键）。
 * 禁用的行外面套一层带提示的 `span`——禁用按钮上的 `title` 在 WebKit 里不一定显示；
 * 提示默认是「即将推出」那条统一文案。
 */
export function RibbonMenuRow({
  icon,
  label,
  disabled = false,
  hint,
  trailing,
  onPick,
}: {
  /** 行首图标（16px）；不给就没有。 */
  icon?: ReactNode;
  label: string;
  disabled?: boolean;
  /** 禁用时的提示文案；不给就是「即将推出」。 */
  hint?: string;
  /** 文字右侧的附加内容（如子菜单箭头）。 */
  trailing?: ReactNode;
  /** 点一下执行；禁用的行不给。执行前菜单先收起。 */
  onPick?: () => void;
}) {
  const { t } = useTranslation();
  const close = useContext(CloseMenu);
  const row = (
    <button
      type="button"
      role="menuitem"
      disabled={disabled}
      onClick={() => {
        close();
        onPick?.();
      }}
      className={cn(
        "flex w-full items-center gap-2 rounded-sm px-2 py-1 text-left",
        disabled ? "text-disabled" : "text-foreground hover:bg-accent hover:text-primary",
      )}
    >
      {icon && <span className="flex w-4 shrink-0 items-center justify-center">{icon}</span>}
      <span className="flex-1 whitespace-nowrap">{label}</span>
      {trailing}
    </button>
  );
  return disabled ? (
    <span title={hint ?? t("ribbon.comingSoon")} className="block">
      {row}
    </span>
  ) : (
    row
  );
}

/**
 * 菜单里的色板，标出当前值：当前色用品牌蓝描边（色块本身只有 1px 边框，分不出高下）。
 * 取值后收起菜单。
 */
export function RibbonMenuSwatchGrid({
  colors,
  value,
  onPick,
}: {
  colors: string[];
  /** 当前色；`null` / `undefined` 表示还没设（没有哪个色块高亮）。 */
  value: string | null | undefined;
  onPick: (color: string) => void;
}) {
  const close = useContext(CloseMenu);
  return (
    <div role="group" className="grid grid-cols-10 gap-1 px-2 py-1">
      {colors.map((color) => (
        <button
          key={color}
          type="button"
          title={color}
          aria-label={color}
          aria-pressed={color === value}
          onClick={() => {
            onPick(color);
            close();
          }}
          className={cn(
            "h-4 w-4 rounded-sm border hover:ring-1 hover:ring-primary",
            color === value ? "border-primary" : "border-border",
          )}
        >
          <span className="block h-full w-full rounded-sm" style={{ backgroundColor: color }} />
        </button>
      ))}
    </div>
  );
}
