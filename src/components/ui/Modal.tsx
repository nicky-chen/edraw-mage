import { useEffect, type ReactNode } from "react";
import { useTranslation } from "react-i18next";

import { Icon } from "@/components/icons/Icon";
import { cn } from "@/lib/utils";

interface DialogProps {
  title: string;
  onClose: () => void;
  children: ReactNode;
  className?: string;
}

/** 对话框的标题栏：标题 + 关闭按钮（模态与非模态的框共用）。 */
function DialogTitleBar({ title, onClose }: Pick<DialogProps, "title" | "onClose">) {
  const { t } = useTranslation();
  return (
    <div className="flex h-12 shrink-0 items-center justify-between border-b border-border px-4">
      <h2 className="text-base font-medium text-foreground">{title}</h2>
      <button
        type="button"
        aria-label={t("common.close")}
        onClick={onClose}
        className="flex h-6 w-6 items-center justify-center rounded-sm text-muted-foreground hover:bg-secondary hover:text-foreground"
      >
        <Icon name="close" size={16} />
      </button>
    </div>
  );
}

/**
 * 带遮罩的模态对话框：Esc 或点遮罩关闭，打开时焦点落到对话框上。
 * 相对于最近的定位祖先铺满（App 根节点是 relative，所以默认覆盖整个窗口）。
 */
export function Modal({ title, onClose, children, className }: DialogProps) {
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  return (
    <div
      className="absolute inset-0 z-50 flex items-center justify-center bg-foreground/30"
      onClick={onClose}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label={title}
        tabIndex={-1}
        ref={(node) => node?.focus()}
        onClick={(event) => event.stopPropagation()}
        className={cn("flex flex-col rounded-xl bg-background shadow-lg outline-none", className)}
      >
        <DialogTitleBar title={title} onClose={onClose} />
        {children}
      </div>
    </div>
  );
}

/**
 * 不带遮罩的浮动对话框（非模态）：开着的时候画布照常可用，打开时也不抢焦点。
 * 框与模态对话框是同一套（标题栏 + 正文 + `shadow-lg`），位置由调用处的 `className` 定
 * （相对于最近的定位祖先，默认压在画布内容之上、功能区的下拉浮层与模态对话框之下）。
 * Esc 落在对话框里时关掉它，并且不往外传——编辑器把 Esc 当「取消选择」；输入框里自己处理掉的
 * Esc（比如取消改名）同样到此为止，对话框不关。
 */
export function ModelessDialog({ title, onClose, children, className }: DialogProps) {
  return (
    <div
      role="dialog"
      aria-label={title}
      onKeyDown={(event) => {
        if (event.key !== "Escape" || event.defaultPrevented) return;
        event.stopPropagation();
        onClose();
      }}
      className={cn(
        "absolute z-10 flex flex-col rounded-xl bg-background shadow-lg outline-none",
        className,
      )}
    >
      <DialogTitleBar title={title} onClose={onClose} />
      {children}
    </div>
  );
}
