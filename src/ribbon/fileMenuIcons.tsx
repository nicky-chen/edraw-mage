import type { ReactNode } from "react";

/**
 * 文件弹层用的线性图标：24×24 网格、1.75 描边，与 `components/icons` 的线性图标同一套规格；
 * 统一图标库里没有「打印」「PDF」这两个，又不在本次可改的范围里，所以在这里自绘。
 * 颜色走 `currentColor`（与 `Icon` 组件一致）。
 */
function LineIcon({ children }: { children: ReactNode }) {
  return (
    <svg
      viewBox="0 0 24 24"
      width={16}
      height={16}
      fill="none"
      stroke="currentColor"
      strokeWidth={1.75}
      strokeLinecap="round"
      strokeLinejoin="round"
      className="shrink-0"
      aria-hidden="true"
    >
      {children}
    </svg>
  );
}

/** 打印机。 */
export function PrintIcon() {
  return (
    <LineIcon>
      <path d="M6 9V3.5h12V9" />
      <rect x="3" y="9" width="18" height="8" rx="1.5" />
      <path d="M6 14h12v6.5H6z" />
    </LineIcon>
  );
}

/** 带折角的文档。 */
export function PdfIcon() {
  return (
    <LineIcon>
      <path d="M6 2.5h8l4 4.5v14.5H6z" />
      <path d="M14 2.5V7h4" />
      <path d="M9 13h6M9 16.5h6" />
    </LineIcon>
  );
}
