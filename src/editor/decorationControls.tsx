import { useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";

import { ColorPickerDialog } from "@/components/ColorPickerDialog";
import { Button } from "@/components/ui/button";
import documentColors from "@/lib/documentColors.json";
import { normalizeColor } from "@/lib/recentColors";
import { cn } from "@/lib/utils";

/**
 * 页面装饰两个对话框（边框和标题、自定义水印）共用的小控件：小节标题、颜色行、
 * 复选框行、单行文字输入。都只用令牌配色，色块是文档数据（内联 style）。
 */

/** 小节标题（边框 / 标题）。 */
export function SectionTitle({ children }: { children: ReactNode }) {
  return (
    <div className="mt-1 border-t border-border pt-2 text-xs font-medium text-foreground first:mt-0 first:border-t-0 first:pt-0">
      {children}
    </div>
  );
}

/** 复选框行：方框 + 文字。 */
export function CheckRow({
  label,
  checked,
  onChange,
}: {
  label: string;
  checked: boolean;
  onChange: (checked: boolean) => void;
}) {
  return (
    <label className="flex items-center gap-2 text-xs text-foreground">
      <input
        type="checkbox"
        aria-label={label}
        checked={checked}
        onChange={(event) => onChange(event.target.checked)}
      />
      {label}
    </label>
  );
}

/** 带标签的一行：左侧固定的名字，右侧控件。 */
export function FieldRow({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex items-center gap-2 text-xs text-foreground">
      <span className="w-14 shrink-0">{label}</span>
      <div className="flex min-w-0 flex-1 flex-wrap items-center gap-2">{children}</div>
    </div>
  );
}

/** 单行文字输入（标题文字、日期文字、作者、水印文字）。 */
export function TextField({
  label,
  value,
  placeholder,
  onChange,
}: {
  label: string;
  value: string;
  placeholder?: string;
  onChange: (value: string) => void;
}) {
  return (
    <input
      type="text"
      aria-label={label}
      placeholder={placeholder}
      value={value}
      onChange={(event) => onChange(event.target.value)}
      className="h-6 min-w-0 flex-1 rounded-sm border border-border bg-background px-1.5 text-xs text-foreground outline-none placeholder:text-tertiary focus:border-primary"
    />
  );
}

/**
 * 颜色行：文档色板的 20 个色块（当前值描品牌蓝）+「更多颜色…」（取色器对话框）。
 * 色板是文档数据，走内联 style；色块名称带上这一行的名字，读屏与按名查找分得开。
 */
export function ColorRow({
  label,
  value,
  onChange,
}: {
  label: string;
  value: string;
  onChange: (color: string) => void;
}) {
  const { t } = useTranslation();
  const [pickerOpen, setPickerOpen] = useState(false);
  const palette = documentColors.palette as readonly string[];
  const current = normalizeColor(value);
  return (
    <div className="flex items-start gap-2 text-xs text-foreground">
      <span className="w-14 shrink-0 pt-0.5">{label}</span>
      <div className="flex min-w-0 flex-1 flex-wrap items-center gap-1">
        {palette.map((color) => {
          const active = current === normalizeColor(color);
          return (
            <button
              key={color}
              type="button"
              title={color}
              aria-label={`${label} ${color}`}
              aria-pressed={active}
              onClick={() => onChange(color)}
              className={cn(
                "h-4 w-4 rounded-sm border",
                active
                  ? "border-primary ring-1 ring-primary"
                  : "border-border hover:ring-1 hover:ring-primary",
              )}
            >
              <span
                className="block h-full w-full rounded-sm"
                style={{ backgroundColor: color }}
              />
            </button>
          );
        })}
        <button
          type="button"
          onClick={() => setPickerOpen(true)}
          className="ml-1 text-primary hover:underline"
        >
          {t("color.more")}
        </button>
      </div>
      {pickerOpen && (
        <ColorPickerDialog
          title={label}
          value={value}
          onConfirm={(color) => {
            onChange(color);
            setPickerOpen(false);
          }}
          onClose={() => setPickerOpen(false)}
        />
      )}
    </div>
  );
}

/** 对话框底部的按钮行：取消 / 确定。 */
export function DialogFooter({ onCancel, onConfirm }: { onCancel: () => void; onConfirm: () => void }) {
  const { t } = useTranslation();
  return (
    <div className="flex justify-end gap-2 border-t border-border p-3">
      <Button variant="outline" onClick={onCancel}>
        {t("ribbon.dialog.cancel")}
      </Button>
      <Button onClick={onConfirm}>{t("ribbon.dialog.ok")}</Button>
    </div>
  );
}