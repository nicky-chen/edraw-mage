import { useCallback, useLayoutEffect, useRef, type ReactNode } from "react";
import { useTranslation } from "react-i18next";

import { Icon } from "@/components/icons/Icon";
import { cn } from "@/lib/utils";

const modalSelector = '[role="dialog"][aria-modal="true"]';

function topModal() {
  const dialogs = document.querySelectorAll<HTMLElement>(modalSelector);
  return dialogs.item(dialogs.length - 1);
}

function returnFocus(opener: Element | null) {
  // 让本次提交中的新弹窗、自动聚焦输入框先接管焦点。
  if (document.activeElement !== document.body) return;
  const parent = topModal();
  if (opener instanceof HTMLElement && opener.isConnected && (!parent || parent.contains(opener))) {
    opener.focus({ preventScroll: true });
  }
  if (document.activeElement === document.body) {
    (parent ?? document.querySelector<HTMLElement>("[data-focus-fallback]"))?.focus({
      preventScroll: true,
    });
  }
}

function loopTab(event: KeyboardEvent, dialog: HTMLElement) {
  const current = document.activeElement;
  // 浮层可能通过 portal 挂在外部，交给浮层自己的键盘处理。
  if (!dialog.contains(current)) return;
  const controls = Array.from(
    dialog.querySelectorAll<HTMLElement>(
      'button,input,select,textarea,a[href],[tabindex],[contenteditable="true"]',
    ),
  ).filter(
    (el) =>
      el.tabIndex >= 0 &&
      !el.matches(":disabled") &&
      !el.closest("[inert]") &&
      el.getClientRects().length &&
      getComputedStyle(el).visibility === "visible",
  );
  if (
    !controls.length ||
    current === dialog ||
    current === (event.shiftKey ? controls[0] : controls.at(-1))
  ) {
    event.preventDefault();
    (event.shiftKey ? controls.at(-1) : controls[0])?.focus();
  }
}

interface DialogProps {
  title: string;
  onClose: () => void;
  children: ReactNode;
  className?: string;
  centeredTitle?: boolean;
}

/** 对话框的标题栏：标题 + 关闭按钮（模态与非模态的框共用）。 */
function DialogTitleBar({
  title,
  onClose,
  centeredTitle,
}: Pick<DialogProps, "title" | "onClose" | "centeredTitle">) {
  const { t } = useTranslation();
  return (
    <div
      className={cn(
        "flex h-12 shrink-0 items-center justify-between px-4",
        centeredTitle ? "pb-2" : "border-b border-border",
      )}
    >
      <h2
        className={cn(
          "font-medium text-foreground",
          centeredTitle ? "flex-1 pl-6 text-center text-menu" : "text-base",
        )}
      >
        {title}
      </h2>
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
export function Modal({ title, onClose, children, className, centeredTitle }: DialogProps) {
  // 稳定的回调 ref：只在挂载那一刻把焦点落到对话框上。内联函数 ref 每次渲染都会被拆掉重挂，
  // 对话框一重渲染就把焦点从里面的输入框抢回来（自定义幻灯片的「重命名」要聚焦名称框）。
  const dialog = useRef<HTMLElement | null>(null);
  const opener = useRef<Element | null>(null);
  const focusOnMount = useCallback((node: HTMLElement | null) => {
    dialog.current = node;
    if (node) {
      if (!node.contains(document.activeElement)) {
        opener.current = document.activeElement;
        node.focus();
      }
    } else {
      const previous = opener.current;
      queueMicrotask(() => returnFocus(previous));
    }
  }, []);

  // 弹窗首次绘制前就接收 Esc，避免导入警告已出现但窗口监听器尚未生效。
  useLayoutEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing || event.keyCode === 229) return;
      if (event.key !== "Escape" && event.key !== "Tab") return;
      if (!dialog.current || topModal() !== dialog.current) return;
      if (event.key === "Tab") return loopTab(event, dialog.current);
      // onClose 可能同步卸载对话框，同一轮 window 监听器再查 DOM 就看不到它了。
      event.preventDefault();
      event.stopImmediatePropagation();
      onClose();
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
        ref={focusOnMount}
        onClick={(event) => event.stopPropagation()}
        className={cn("flex flex-col rounded-xl bg-background shadow-lg outline-none", className)}
      >
        <DialogTitleBar title={title} onClose={onClose} centeredTitle={centeredTitle} />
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
