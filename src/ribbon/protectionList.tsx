import { useTranslation } from "react-i18next";

import { useRef } from "react";
import { moveInPicker } from "./pickerGrid";
import { protectionState, someProtection, type CheckState } from "@/lib/selectionCaps";
import type { ProtectionAspect } from "@/lib/types/bindings/ProtectionAspect";
import type { RenderItem } from "@/lib/types/bindings/RenderItem";
import { cn } from "@/lib/utils";

import { MenuCheckMark, useCloseRibbonMenu } from "./RibbonMenu";

/**
 * 「锁定」下拉里的保护清单：按 18 项（不含「取消所有保护」这个动作）分组列出复选框，勾选即调
 * `set_protection`（浮层不收，可以连续勾），底部「取消所有保护」。当前选区的状态回显，混合态
 * 用半选（横线）。连接线专属的「锁定起点 / 终点」只在选了连接线时出现；「阻止编辑文本」只在
 * 选了带文字的元素时出现。清单作用于选区里的全部元素（锁定的也算——全部锁定时照样可看可改）。
 */

/** 一段：小标题 + 一组复选项。 */
function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <div role="group" aria-label={title} data-picker-group className="grid grid-cols-2 gap-x-1">
      <div className="col-span-2 px-2 py-0.5 text-xs text-tertiary">{title}</div>
      {children}
    </div>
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
      className="flex h-tool-row w-full items-center gap-1.5 rounded-sm px-2 text-left hover:bg-menu-hover focus-visible:bg-menu-hover"
    >
      <MenuCheckMark checked={state} />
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
  const clear = useRef<HTMLButtonElement>(null);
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
    <div>
      <div
        className="flex flex-col gap-1"
        onKeyDown={(event) => {
          const commands = event.currentTarget
            .closest('[role="menu"]')
            ?.querySelectorAll<HTMLButtonElement>('button[role="menuitem"]:enabled');
          moveInPicker(event, 2, clear.current, commands?.[0]);
        }}
      >
        <Section title={p("sizeSection")}>
          {(["width", "height", "aspect", "x", "y", "rotation"] as const).map(row)}
        </Section>
        {hasConnector && (
          <Section title={p("connectorSection")}>{(["start", "end"] as const).map(row)}</Section>
        )}
        <Section title={p("editSection")}>
          {[...(hasText ? (["text"] as const) : []), "ungroup" as const].map(row)}
        </Section>
        <Section title={p("pickSection")}>
          {(["select", "delete", "edge_pick", "connect"] as const).map(row)}
        </Section>
        <Section title={p("styleSection")}>
          {(["style", "group_style", "group_fill", "theme"] as const).map(row)}
        </Section>
      </div>
      <div role="separator" className="my-1 h-px bg-border" />
      <button
        ref={clear}
        type="button"
        role="menuitem"
        title={p("clearAll")}
        disabled={!someProtection(items)}
        onClick={() => {
          close();
          onClear();
        }}
        className={cn(
          "flex h-tool-row w-full items-center rounded-sm px-2 text-left hover:bg-menu-hover focus-visible:bg-menu-hover",
          "disabled:text-disabled disabled:hover:bg-transparent disabled:hover:text-disabled",
        )}
      >
        {p("clearAll")}
      </button>
    </div>
  );
}
