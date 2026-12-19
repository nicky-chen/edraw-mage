import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from "react";

import type { IconName } from "@/components/icons/Icon";

import { SmallButton } from "./RibbonControls";

export interface RibbonMenuItem {
  label: string;
  onPick: () => void;
}

/** 浮层内容的收起回调：色板、选项这类自定义内容取值后经它收起（与列表项一致）。 */
const CloseMenu = createContext<() => void>(() => {});

/**
 * 功能区下拉菜单：小按钮做触发器，点开是浮层。浮层用 fixed 定位——功能区选项卡面板
 * 为了横向滚动开了 overflow，绝对定位的浮层会被裁掉。点外面 / Esc / 选中一项后收起。
 */
export function RibbonMenu({
  label,
  icon,
  disabled,
  items,
  children,
}: {
  label: string;
  icon: IconName;
  disabled?: boolean;
  /** 菜单项：点一下执行并收起。 */
  items?: RibbonMenuItem[];
  /** 自定义浮层内容（色板、线宽这类非列表内容）。 */
  children?: ReactNode;
}) {
  const [anchor, setAnchor] = useState<{ left: number; top: number } | null>(null);
  const rootRef = useRef<HTMLDivElement>(null);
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

  const pick = (onPick: () => void) => {
    setAnchor(null);
    onPick();
  };

  return (
    <div ref={rootRef} className="relative">
      <SmallButton
        icon={icon}
        label={label}
        menu
        disabled={disabled}
        active={open}
        onClick={() => {
          if (open) {
            setAnchor(null);
            return;
          }
          const rect = rootRef.current?.getBoundingClientRect();
          setAnchor(rect ? { left: rect.left, top: rect.bottom } : { left: 0, top: 0 });
        }}
      />
      {anchor && (
        <div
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
              onClick={() => pick(item.onPick)}
              className="flex w-full items-center rounded-sm px-2 py-1 text-left hover:bg-accent hover:text-primary"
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
          className={`rounded-sm border px-1.5 py-0.5 ${
            option.value === value
              ? "border-primary bg-accent text-primary"
              : "border-border hover:border-primary"
          }`}
        >
          {option.label}
        </button>
      ))}
    </div>
  );
}
