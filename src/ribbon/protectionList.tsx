import { useTranslation } from "react-i18next";

import { Icon } from "@/components/icons/Icon";
import { protectionState, someProtection, type CheckState } from "@/lib/selectionCaps";
import type { ProtectionAspect } from "@/lib/types/bindings/ProtectionAspect";
import type { RenderItem } from "@/lib/types/bindings/RenderItem";
import { cn } from "@/lib/utils";

import { useCloseRibbonMenu } from "./RibbonMenu";

/**
 * 「锁定」下拉里的保护清单：按 19 项（不含「取消所有保护」这个动作）分组列出复选框，勾选即调
 * `set_protection`（浮层不收，可以连续勾），底部「取消所有保护」。当前选区的状态回显，混合态
 * 用半选（横线）。连接线专属的「锁定起点 / 终点」只在选了连接线时出现；「阻止编辑文本」只在
 * 选了带文字的元素时出现。清单作用于选区里的全部元素（锁定的也算——全部锁定时照样可看可改）。
 */

/** 一段：小标题 + 一组复选项。 */
function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <div role="group" aria-label={title} className="flex flex-col gap-0.5">
      <div className="px-2 py-0.5 text-tertiary">{title}</div>
      {children}
    </div>
  );
}

/** 复选框的勾位：勾 / 半选（横线）/ 空。 */
function CheckMark({ state }: { state: CheckState }) {
  return (
    <span className="flex h-4 w-4 shrink-0 items-center justify-center rounded-sm border border-border">
      {state === true && <Icon name="check" size={12} strokeWidth={3} className="text-primary" />}
      {state === "mixed" && <span className="h-0.5 w-2 bg-primary" />}
    </span>
  );
}

/** 一行复选项：点一下按「全开才关，否则开」切换这一项（引擎侧的口径）。 */
function CheckRow({
  label,
  state,
  onToggle,
}: {
  label: string;
  state: CheckState;
  onToggle: () => void;
}) {
  return (
    <button
      type="button"
      role="menuitemcheckbox"
      title={label}
      aria-label={label}
      aria-checked={state === "mixed" ? "mixed" : state}
      onClick={onToggle}
      className="flex w-full items-center gap-1.5 rounded-sm px-2 py-1 text-left hover:bg-accent hover:text-primary"
    >
      <CheckMark state={state} />
      <span className="whitespace-nowrap">{label}</span>
    </button>
  );
}

/** 保护清单浮层（「锁定」下拉的自定义内容）。 */
export function ProtectionList({
  items,
  onToggle,
  onClear,
}: {
  /** 当前选中的元素（场景给的选择集顺序）。 */
  items: RenderItem[];
  /** 勾选一项：目标值（true = 开）由调用方算好。 */
  onToggle: (aspect: ProtectionAspect, on: boolean) => void;
  /** 取消所有保护。 */
  onClear: () => void;
}) {
  const { t } = useTranslation();
  const close = useCloseRibbonMenu();
  const p = (id: string) => t(`ribbon.protection.${id}`);
  const state = protectionState(items);
  // 全开才关：这一项在选区里全部元素都开着时，点一下是关
  const row = (aspect: ProtectionAspect) => (
    <CheckRow
      key={aspect}
      label={p(aspect)}
      state={state[aspect]}
      onToggle={() => onToggle(aspect, state[aspect] !== true)}
    />
  );
  // 连接线专属的项只在选了连接线时出现；「阻止编辑文本」只在选了带文字的元素时出现
  const hasConnector = items.some((item) => item.kind === "connector");
  const hasText = items.some((item) => item.raw_text != null);
  return (
    <div className="flex flex-col gap-1">
      <div className="px-2 text-tertiary">{p("title")}</div>
      <Section title={p("sizeSection")}>
        {(["width", "height", "aspect", "x", "y", "rotation"] as const).map(row)}
      </Section>
      {hasConnector && (
        <Section title={p("connectorSection")}>{(["start", "end"] as const).map(row)}</Section>
      )}
      <Section title={p("editSection")}>
        {[
          ...(hasText ? (["text"] as const) : []),
          ("ungroup" as const),
        ].map(row)}
      </Section>
      <Section title={p("pickSection")}>
        {(["select", "delete", "edge_pick", "connect"] as const).map(row)}
      </Section>
      <Section title={p("styleSection")}>
        {(["style", "group_style", "group_fill", "theme"] as const).map(row)}
      </Section>
      <div role="separator" className="my-1 h-px bg-border" />
      <button
        type="button"
        role="menuitem"
        title={p("clearAll")}
        disabled={!someProtection(items)}
        onClick={() => {
          close();
          onClear();
        }}
        className={cn(
          "flex w-full items-center rounded-sm px-2 py-1 text-left hover:bg-accent hover:text-primary",
          "disabled:text-disabled disabled:hover:bg-transparent disabled:hover:text-disabled",
        )}
      >
        {p("clearAll")}
      </button>
    </div>
  );
}
