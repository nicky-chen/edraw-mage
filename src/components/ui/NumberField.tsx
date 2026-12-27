import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import { Icon } from "@/components/icons/Icon";
import { cn } from "@/lib/utils";

function round(value: number, precision: number) {
  const base = 10 ** precision;
  return Math.round(value * base) / base;
}

/**
 * 带前缀标签的数字输入：回车或失焦时提交，超出范围的值收到范围内，不是数字就退回原值。
 * 右侧的上下按钮与键盘的方向键按 `step` 增减（按住 Shift 一次走十步）。
 * 被卸载时（比如所在的弹层因为点了外面被收起）草稿里有没提交的值也照样提交，输入不会丢。
 * 功能区「大小」菜单与面板共用。没在输入时显示的是外部值（选中别的元素会跟着变）。
 */
export function NumberField({
  label,
  value,
  min = -Infinity,
  max = Infinity,
  step = 1,
  onCommit,
  className,
  disabled = false,
  suffix,
  autoFocus = false,
  hideLabel = false,
  focusMark = false,
  mixed = false,
  precision = 2,
  percent = false,
  inlineUnit = false,
  compactUnit = false,
  fixed = false,
}: {
  /** 字段名（宽度 / 高度），显示在输入框前，也是无障碍名称。 */
  label: string;
  value: number;
  min?: number;
  max?: number;
  /** 一步走多少（上下按钮、方向键）。 */
  step?: number;
  /** 回车、失焦、步进或卸载时提交；值没变不提交。 */
  onCommit: (value: number) => void;
  className?: string;
  disabled?: boolean;
  /** 输入框后面的单位（pt、°）。 */
  suffix?: string;
  /** 挂载后把焦点放进输入框。 */
  autoFocus?: boolean;
  /** 不显示输入框前的文字（外面的行已经有名字了）；无障碍名称照旧。 */
  hideLabel?: boolean;
  /** 给输入框打上 `data-autofocus`：所在的下拉浮层打开时焦点落到这里。 */
  focusMark?: boolean;
  mixed?: boolean;
  precision?: number;
  percent?: boolean;
  /** 单位与数字在同一边框内，段落缩进可保留末尾的零。 */
  inlineUnit?: boolean;
  /** 组标题已显示单位时，长数字优先使用整个输入区。 */
  compactUnit?: boolean;
  fixed?: boolean;
}) {
  const { t } = useTranslation();
  // 正在输入的草稿；null 表示没在输入，显示外部值
  const [draft, setDraft] = useState<string | null>(null);
  // 步进按钮提交过的那个草稿：它已经下发过了，卸载时不再提交一次
  const [sent, setSent] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const format = (n: number) => (fixed ? n.toFixed(precision) : String(round(n, precision)));
  const display = mixed ? "" : format(value);
  const suppressBlur = useRef(false);
  const clamp = (next: number) => Math.min(max, Math.max(min, round(next, precision)));
  /** 草稿里的数：不是数字返回 null。 */
  const parse = (text: string) => {
    const parsed = Number.parseFloat(text);
    return Number.isFinite(parsed) ? clamp(parsed) : null;
  };
  // 把草稿提交掉（回车、失焦都走这里）；没在输入就什么都不做
  const commit = () => {
    if (draft !== null && draft !== sent && draft !== display) {
      const next = parse(draft);
      if (next !== null && (mixed || next !== value)) onCommit(next);
    }
    setDraft(null);
    setSent(null);
  };
  // 卸载时提交草稿：焦点元素被移出文档时浏览器不派发失焦事件，靠失焦提交的值会丢。
  // 卸载发生在渲染之外，取不到这次的入参，所以把最近一次渲染的入参记在 ref 里
  const latest = useRef({ draft, sent, value, onCommit, min, max, precision, mixed, display });
  useEffect(() => {
    latest.current = { draft, sent, value, onCommit, min, max, precision, mixed, display };
  });
  useEffect(
    () => () => {
      const { draft, sent, value, onCommit, min, max, precision, mixed, display } = latest.current;
      if (draft === null || draft === sent || draft === display) return;
      const parsed = Number.parseFloat(draft);
      if (!Number.isFinite(parsed)) return;
      const next = Math.min(max, Math.max(min, round(parsed, precision)));
      if (mixed || next !== value) onCommit(next);
    },
    [],
  );

  useEffect(() => {
    if (autoFocus) inputRef.current?.focus();
  }, [autoFocus]);

  // 在键入中的值上步进，按下自己的按钮时保留输入焦点，避免先失焦提交一次。
  const stepBase = draft !== null && draft !== sent ? (parse(draft) ?? value) : value;
  const nudge = (direction: 1 | -1, big: boolean) => {
    const next = clamp(stepBase + direction * step * (big ? 10 : 1));
    const text = format(next);
    setDraft(percent || inlineUnit ? null : text);
    setSent(percent || inlineUnit ? null : text);
    if (mixed || next !== value) onCommit(next);
  };

  return (
    <label
      className={cn(
        "flex items-center gap-1 text-xs text-foreground",
        inlineUnit && "text-menu",
        className,
      )}
    >
      {!hideLabel && <span className="shrink-0">{label}</span>}
      <span
        className={cn(
          "flex items-stretch",
          inlineUnit &&
            "h-6 w-typeset-number rounded-md border border-border focus-within:border-primary",
          percent && "h-6 w-16 rounded-sm border border-border focus-within:border-primary",
        )}
      >
        <input
          ref={inputRef}
          type="text"
          inputMode="decimal"
          aria-label={label}
          data-autofocus={focusMark ? "" : undefined}
          disabled={disabled}
          value={draft ?? display}
          placeholder={mixed ? "—" : undefined}
          // 仅在实际输入后保存草稿，避免聚焦时锁住旧单位的显示值。
          onFocus={() => setSent(null)}
          onChange={(event) => {
            setDraft(event.target.value);
            setSent(null);
          }}
          onBlur={() => {
            if (!suppressBlur.current) commit();
          }}
          onKeyDown={(event) => {
            if (event.key === "Enter") {
              commit();
              suppressBlur.current = true;
              event.currentTarget.blur();
              suppressBlur.current = false;
            } else if (event.key === "Escape") {
              // 放弃输入：草稿清掉再失焦（失焦不会提交）
              setDraft(null);
              suppressBlur.current = true;
              event.currentTarget.blur();
              suppressBlur.current = false;
            } else if (event.key === "ArrowUp" || event.key === "ArrowDown") {
              // 方向键是步进，不让光标在输入框里移动
              event.preventDefault();
              nudge(event.key === "ArrowUp" ? 1 : -1, event.shiftKey);
            }
          }}
          className={
            inlineUnit
              ? "min-w-0 flex-1 bg-transparent pl-1.5 text-menu tabular-nums outline-none"
              : percent
                ? "min-w-0 flex-1 pl-1 text-right tabular-nums outline-none"
                : "h-6 w-16 rounded-l-sm border border-border bg-background px-1.5 text-xs text-foreground outline-none focus:border-primary disabled:text-disabled"
          }
        />
        {inlineUnit && (!compactUnit || (draft ?? display).length <= 6) && (
          <span className="self-center px-0.5">{suffix}</span>
        )}
        {percent && <span className="self-center px-1">%</span>}
        <span
          className={cn(
            "flex flex-col justify-center px-0.5",
            !percent && !inlineUnit && "rounded-r-sm border border-l-0 border-border",
          )}
        >
          <button
            type="button"
            aria-label={t("common.increment", { field: label })}
            title={t("common.increment", { field: label })}
            disabled={disabled || stepBase >= max}
            onMouseDown={(event) => {
              if (document.activeElement === inputRef.current) event.preventDefault();
            }}
            onClick={() => nudge(1, false)}
            className="flex h-3 w-3.5 items-center justify-center text-tertiary hover:text-foreground disabled:text-disabled"
          >
            <Icon name="caretUp" size={8} />
          </button>
          <button
            type="button"
            aria-label={t("common.decrement", { field: label })}
            title={t("common.decrement", { field: label })}
            disabled={disabled || stepBase <= min}
            onMouseDown={(event) => {
              if (document.activeElement === inputRef.current) event.preventDefault();
            }}
            onClick={() => nudge(-1, false)}
            className="flex h-3 w-3.5 items-center justify-center text-tertiary hover:text-foreground disabled:text-disabled"
          >
            <Icon name="caretDown" size={8} />
          </button>
        </span>
      </span>
      {suffix && !inlineUnit && <span className="shrink-0 text-tertiary">{suffix}</span>}
    </label>
  );
}
