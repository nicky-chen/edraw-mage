import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { isTauri } from "@tauri-apps/api/core";
import { isMacPlatform } from "./shortcuts";
import { useTranslation } from "react-i18next";
import { loadImageAsset } from "@/lib/imageSources";
import { PageDecorations } from "@/rendering/Decorations";
import { createPortal } from "react-dom";

import type { PagePreview } from "@/lib/types/bindings/PagePreview";

import { ItemNode, ItemDefs } from "@/rendering/SvgScene";
import { PageBackground } from "@/rendering/PageBackground";

export type PrintPage = PagePreview & { crop?: string };

/** 预览和系统打印使用相同的渲染项、装饰和选区裁切范围。 */
export function PrintedPage({
  page,
  systemPaper = false,
}: {
  page: PrintPage;
  systemPaper?: boolean;
}) {
  return (
    <svg
      width="100%"
      height="100%"
      viewBox={page.crop ?? `0 0 ${page.width} ${page.height}`}
      style={{
        display: "block",
        backgroundColor: systemPaper ? undefined : (page.background ?? undefined),
      }}
    >
      <defs>
        {page.items.map((item) => (
          <ItemDefs key={item.id} item={item} />
        ))}
      </defs>
      {systemPaper && page.background && (
        <rect width={page.width} height={page.height} fill={page.background} />
      )}
      <PageBackground image={page.background_image} width={page.width} height={page.height} />
      <PageDecorations decorations={page.decorations ?? []} />
      {page.items.map((item) => (
        <ItemNode key={item.id} item={item} zoom={1} hideText={false} />
      ))}
    </svg>
  );
}

/** 系统打印期间在 body 下挂独立的打印树，屏幕媒体下保持隐藏。 */
export function PrintSheet({
  pages,
  onClose,
  onError,
}: {
  pages: PrintPage[];
  onClose: () => void;
  onError: (message: string) => void;
}) {
  const [ready, setReady] = useState(false);
  const { t } = useTranslation();
  // 编辑器重绘会传入新的内联回调。打印任务按本次挂载启动一次。
  const callbacks = useRef({ onClose, onError, t });
  useLayoutEffect(() => {
    callbacks.current = { onClose, onError, t };
  }, [onClose, onError, t]);

  useEffect(() => {
    let alive = true;
    async function prepare() {
      if (!pages.length) throw new Error(callbacks.current.t("export.choosePages"));
      const images = new Map<string, string>();
      for (const page of pages) {
        if (page.background_image?.href) images.set(page.background_image.href, page.name);
        for (const item of page.items) if (item.href) images.set(item.href, page.name);
      }
      for (const [href, name] of images) {
        if (!alive) return;
        const asset = await loadImageAsset(href);
        if (!alive) return;
        const failed = () => new Error(name + " · " + callbacks.current.t("image.loadFailed"));
        if (!asset?.data_url) throw failed();
        const image = new Image();
        image.src = asset.data_url;
        try {
          await image.decode();
        } catch {
          throw failed();
        }
      }
      if (alive) setReady(true);
    }
    void prepare().catch((error: unknown) => {
      if (!alive) return;
      callbacks.current.onError(error instanceof Error ? error.message : String(error));
    });
    return () => {
      alive = false;
    };
  }, [pages]);

  useEffect(() => {
    if (!ready) return;
    let closed = false;
    const finish = () => {
      if (closed) return;
      closed = true;
      callbacks.current.onClose();
    };
    window.addEventListener("afterprint", finish, { once: true });
    void Promise.resolve(document.fonts?.ready)
      .then(async () => {
        if (closed) return;
        // Tauri 在 macOS 注入的实现与 DOM 的 void 类型不同。拒绝时也必须收起并显示错误。
        // 有的浏览器异步打开打印窗但返回 void，不能在固定时间后移除纸面。
        await Promise.resolve(window.print());
        if (closed) return;
        window.addEventListener("pointerdown", finish, true);
        window.addEventListener("keydown", finish, true);
      })
      .catch((error: unknown) => {
        if (closed) return;
        callbacks.current.onError(error instanceof Error ? error.message : String(error));
        closed = true;
      });
    return () => {
      closed = true;
      window.removeEventListener("afterprint", finish);
      window.removeEventListener("pointerdown", finish, true);
      window.removeEventListener("keydown", finish, true);
    };
  }, [ready]);

  if (!ready) return null;

  // WKWebView 的系统面板只提供一种纸张。按纸面等比居中，减去一个 CSS 像素，
  // 否则 A4 的 842pt 在换算到整数像素时会溢出，在每一页后面插入空白页。
  const systemPaper = isTauri() && isMacPlatform();
  // 命名 @page：第 i 页用第 i 个纸张尺寸；margin: 0 让页面自己撑满纸面
  const pageRules = systemPaper
    ? `@media print {
      html, body, [data-print-root] { height: 100% !important; }
      [data-print-page] { position: relative; overflow: hidden; }
      [data-print-page] > svg { position: absolute; inset: 0; }
    }`
    : pages
        .map(
          (page, index) =>
            `@page printpg${index} { size: ${page.width}pt ${page.height}pt; margin: 0; }\n` +
            `[data-print-index="${index}"] { page: printpg${index}; }`,
        )
        .join("\n");

  return createPortal(
    <div data-print-root>
      {/* 打印专用的样式：屏幕上藏掉自己，打印时只留自己 */}
      <style>{`
@media screen {
  [data-print-root] { display: none; }
}
@media print {
  body > *:not([data-print-root]) { display: none !important; }
  [data-print-root] { display: block !important; }
  html, body { height: auto !important; overflow: visible !important; }
  [data-print-page] { break-after: page; page-break-after: always; }
  [data-print-page]:last-child { break-after: auto; page-break-after: auto; }
  * { -webkit-print-color-adjust: exact !important; print-color-adjust: exact !important; }
}
${pageRules}
`}</style>
      {pages.map((page, index) => (
        <section
          key={page.id}
          data-print-page
          data-print-index={index}
          style={
            systemPaper
              ? { width: "100%", height: "calc(100% - 1px)" }
              : { width: `${page.width}pt`, height: `${page.height}pt` }
          }
        >
          <PrintedPage page={page} systemPaper={systemPaper} />
        </section>
      ))}
    </div>,
    document.body,
  );
}
