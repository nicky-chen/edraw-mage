import { moveInPicker } from "./pickerGrid";
import { useRef, useState, type ChangeEvent } from "react";
import { createPortal } from "react-dom";
import { useTranslation } from "react-i18next";

import { Button } from "@/components/ui/button";
import { Modal } from "@/components/ui/Modal";
import { TABLE_MAX_SIZE, TABLE_MIN_SIZE } from "@/lib/tableSizes";
import { cn } from "@/lib/utils";

import { useCloseRibbonMenu } from "./RibbonMenu";

/** 网格选择器的边长（格数）：8×8 足够常用的小表，更大的走「插入表格选项…」。 */
const GRID_MAX = 8;

/** 尺寸是否在 1–20 的合法范围内（且是整数）。 */
function isValidTableSize(value: number): boolean {
  return Number.isInteger(value) && value >= TABLE_MIN_SIZE && value <= TABLE_MAX_SIZE;
}

/** 输入框里的文本解析成行列数：不是整数或越界返回 null（插入按钮据此禁用）。 */
function parseSize(text: string): number | null {
  if (!/^\d+$/.test(text.trim())) return null;
  const value = Number(text.trim());
  return isValidTableSize(value) ? value : null;
}

/** 网格选择器里的一个状态：悬停到的行列数。 */
interface GridSize {
  rows: number;
  cols: number;
}

/**
 * 「插入 → 表格」的下拉内容：8×8 网格选择器（悬停高亮到指针所在的格、状态行显示 `M × N`，
 * 点一格直接插入不带表头的表）与底部的「插入表格选项…」（打完整对话框）。
 */
export function TablePicker({
  onInsert,
  onOpenOptions,
}: {
  /** 点一格网格：直接按这个行列数插入（不带表头）。 */
  onInsert: (rows: number, cols: number, header: boolean) => void;
  /** 打开完整对话框（菜单会先收起）。 */
  onOpenOptions: () => void;
}) {
  const { t } = useTranslation();
  const close = useCloseRibbonMenu();
  // 默认停在 1×1：一打开就有一格亮着，状态行也有个数
  const [hover, setHover] = useState<GridSize>({ rows: 1, cols: 1 });
  const options = useRef<HTMLButtonElement>(null);
  const lastCell = useRef<HTMLButtonElement | null>(null);
  const cells = Array.from({ length: GRID_MAX * GRID_MAX }, (_, index) => ({
    rows: Math.floor(index / GRID_MAX) + 1,
    cols: (index % GRID_MAX) + 1,
  }));
  return (
    <div className="flex flex-col">
      <div
        role="group"
        aria-label={t("table.grid")}
        onKeyDown={(event) => moveInPicker(event, GRID_MAX, options.current)}
        className="grid grid-cols-8 gap-1 px-1 pb-1 pt-0.5"
      >
        {cells.map(({ rows, cols }) => {
          const active = rows <= hover.rows && cols <= hover.cols;
          return (
            <button
              key={`${rows}-${cols}`}
              type="button"
              aria-label={`${rows} × ${cols}`}
              title={`${rows} × ${cols}`}
              onMouseEnter={(event) => event.currentTarget.focus({ preventScroll: true })}
              onFocus={(event) => {
                lastCell.current = event.currentTarget;
                setHover({ rows, cols });
              }}
              onClick={() => {
                onInsert(rows, cols, false);
                close();
              }}
              className={cn(
                "h-4 w-4 rounded-sm border",
                active
                  ? "border-primary bg-accent"
                  : "border-border bg-background hover:border-primary",
              )}
            />
          );
        })}
      </div>
      <div aria-live="polite" className="px-1 pb-1 text-center text-xs text-muted-foreground">
        {hover.rows} × {hover.cols}
      </div>
      <div className="border-t border-border pt-1">
        <button
          type="button"
          ref={options}
          onKeyDown={(event) => {
            if (event.key !== "ArrowUp" || !lastCell.current) return;
            event.preventDefault();
            event.stopPropagation();
            lastCell.current.focus();
          }}
          onClick={() => {
            close();
            onOpenOptions();
          }}
          className="w-full rounded-sm px-2 py-1 text-left text-xs text-foreground hover:bg-accent hover:text-primary"
        >
          {t("table.options")}
        </button>
      </div>
    </div>
  );
}

/** 对话框里的一个数字输入：行列数（1–20）。 */
function SizeField({
  label,
  value,
  onChange,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
}) {
  return (
    <label className="flex flex-1 items-center gap-2 text-xs text-foreground">
      <span className="w-8 shrink-0">{label}</span>
      <input
        type="number"
        inputMode="numeric"
        min={TABLE_MIN_SIZE}
        max={TABLE_MAX_SIZE}
        step={1}
        aria-label={label}
        value={value}
        onChange={(event: ChangeEvent<HTMLInputElement>) => onChange(event.target.value)}
        className="h-7 w-full rounded-md border border-border bg-background px-2 text-xs text-foreground focus:border-primary focus:outline-none"
      />
    </label>
  );
}

/**
 * 「插入表格」对话框：行列数（1–20）、表头开关、插入按钮。行列数不是 1–20 的整数时插入按钮禁用。
 * 通过 portal 挂到 `document.body`：它可能从功能区的下拉浮层里打开，浮层的定位上下文装不下
 * 整窗的模态遮罩。
 */
export function TableInsertDialog({
  open,
  onClose,
  onInsert,
}: {
  open: boolean;
  onClose: () => void;
  /** 点「插入」：行列数已经校验过，范围 1–20。 */
  onInsert: (rows: number, cols: number, header: boolean) => void;
}) {
  const { t } = useTranslation();
  const [rows, setRows] = useState("3");
  const [cols, setCols] = useState("3");
  const [header, setHeader] = useState(false);
  const rowCount = parseSize(rows);
  const colCount = parseSize(cols);
  const valid = rowCount !== null && colCount !== null;
  const submit = () => {
    if (rowCount === null || colCount === null) return;
    onInsert(rowCount, colCount, header);
  };
  if (!open) return null;
  return createPortal(
    <Modal title={t("table.title")} onClose={onClose} className="w-80">
      <div className="flex flex-col gap-3 px-4 py-3">
        <div className="flex gap-3">
          <SizeField label={t("table.rows")} value={rows} onChange={(value) => setRows(value)} />
          <SizeField label={t("table.cols")} value={cols} onChange={(value) => setCols(value)} />
        </div>
        <label className="flex items-center gap-2 text-xs text-foreground">
          <input
            type="checkbox"
            checked={header}
            onChange={(event) => setHeader(event.target.checked)}
            className="h-3.5 w-3.5 accent-primary"
          />
          {t("table.header")}
        </label>
        <div className="flex justify-end gap-2 pt-1">
          <Button size="sm" variant="ghost" onClick={onClose}>
            {t("common.cancel")}
          </Button>
          <Button size="sm" disabled={!valid} onClick={submit}>
            {t("table.insert")}
          </Button>
        </div>
      </div>
    </Modal>,
    document.body,
  );
}
