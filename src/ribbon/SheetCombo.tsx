import { useId, useLayoutEffect, useRef, useState } from "react";
import { Icon } from "@/components/icons/Icon";
import { cn } from "@/lib/utils";

/** 保持焦点在触发器上，方向键只移动高亮，确定才改草稿。 */
export function SheetCombo<T extends string>({
  name,
  options,
  value,
  onPick,
  disabled,
  className,
}: {
  name: string;
  options: readonly { id: T; label: string }[];
  value: T;
  onPick: (id: T) => void;
  disabled?: boolean;
  className?: string;
}) {
  const trigger = useRef<HTMLButtonElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const id = useId();
  const selected = Math.max(
    0,
    options.findIndex((o) => o.id === value),
  );
  const [active, setActive] = useState<number | null>(null);
  const open = active !== null;
  useLayoutEffect(() => {
    if (!open) return;
    const place = () => {
      const box = trigger.current?.getBoundingClientRect();
      const popup = list.current;
      if (!box || !popup) return;
      popup.style.width = box.width + "px";
      popup.style.left = box.left + "px";
      const below = window.innerHeight - box.bottom;
      popup.style.top =
        (below < popup.offsetHeight + 2 && box.top > below
          ? Math.max(0, box.top - popup.offsetHeight - 2)
          : box.bottom + 2) + "px";
    };
    place();
    window.addEventListener("resize", place);
    window.addEventListener("scroll", place, true);
    return () => {
      window.removeEventListener("resize", place);
      window.removeEventListener("scroll", place, true);
    };
  }, [open]);
  useLayoutEffect(() => {
    if (active !== null)
      (list.current?.children[active] as HTMLElement | undefined)?.scrollIntoView?.({
        block: "nearest",
      });
  }, [active]);
  const pick = (index: number) => {
    setActive(null);
    const option = options[index];
    if (option) onPick(option.id);
  };
  return (
    <div className={cn("min-w-0", className)}>
      <button
        ref={trigger}
        type="button"
        role="combobox"
        aria-label={name}
        aria-expanded={open}
        aria-controls={open ? id : undefined}
        aria-activedescendant={open ? id + "-" + active : undefined}
        disabled={disabled}
        onBlur={() => setActive(null)}
        onClick={(e) => {
          e.currentTarget.focus();
          setActive(open ? null : selected);
        }}
        onKeyDown={(e) => {
          if (e.key === "Tab") {
            setActive(null);
            return;
          }
          if (e.key === "Escape" && !open) return;
          const row = active ?? selected;
          const last = options.length - 1;
          switch (e.key) {
            case "ArrowDown":
              setActive(open ? Math.min(last, row + 1) : selected);
              break;
            case "ArrowUp":
              setActive(open ? Math.max(0, row - 1) : selected);
              break;
            case "PageDown":
              setActive(Math.min(last, row + 5));
              break;
            case "PageUp":
              setActive(Math.max(0, row - 5));
              break;
            case "Home":
              setActive(0);
              break;
            case "End":
              setActive(last);
              break;
            case "Enter":
            case " ":
              if (open) pick(row);
              else setActive(selected);
              break;
            case "Escape":
              setActive(null);
              break;
            default:
              return;
          }
          e.stopPropagation();
          e.preventDefault();
        }}
        className={cn(
          "flex h-6 w-full items-center justify-between rounded-md border border-border bg-background px-1.5 text-left hover:border-primary focus-visible:border-primary focus-visible:outline-none disabled:border-border disabled:bg-muted disabled:text-tertiary",
          open && "border-primary",
        )}
      >
        <span className="truncate">{options[selected]?.label}</span>
        <Icon name="menuTriangle" size={10} className="shrink-0 text-tertiary" />
      </button>
      {open && (
        <div
          id={id}
          ref={list}
          role="listbox"
          aria-label={name}
          onMouseDown={(e) => e.preventDefault()}
          className="fixed z-50 max-h-36 overflow-y-auto overscroll-contain rounded-md border border-border bg-background shadow-md"
        >
          {options.map((option, index) => (
            <div
              role="option"
              id={id + "-" + index}
              key={option.id}
              aria-selected={selected === index}
              onMouseMove={() => setActive(index)}
              onClick={() => pick(index)}
              className={cn(
                "flex h-6 cursor-default items-center whitespace-nowrap px-1.5",
                index === active && "bg-menu-hover",
                index === selected && "text-primary",
              )}
            >
              {option.label}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
