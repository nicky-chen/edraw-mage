import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { loadImageAsset } from "@/lib/imageSources";
import { PageDecorations } from "./Decorations";
import { createPortal } from "react-dom";

import { pagesRender } from "@/lib/ipc";
import type { PagePreview } from "@/lib/types/bindings/PagePreview";

import { ItemNode, ItemDefs } from "@/rendering/SvgScene";
import { PageBackground } from "./PageBackground";

/**
 * 打印视图：调用系统打印前临时挂到 `document.body` 底下的一个独立层。
 *
 * - 每一页用引擎的只读渲染（`pages_render`，与幻灯片演示同一份）画成一个 `<svg>`，
 *   复用画布的渲染节点（`ItemNode` / `ItemDefs`）：阴影滤镜的 id 按元素 id 生成，
 *   元素 id 在整份文档里唯一，与（打印时已藏起来的）画布同名滤镜也是同一份定义，不会串。
 * - 纸张尺寸跟随页面尺寸：每一页注册一个命名 `@page`（`size: 宽pt 高pt; margin: 0`），
 *   对应的页容器挂 `page: <名字>`，一页一张纸；页与页之间再强制分页一次。
 * - 屏幕上这一层不显示（`@media screen` 藏掉），只在打印时出现；打印时把 `body` 下
 *   其余的全部藏掉（应用壳的 `overflow: hidden` / `height: 100%` 也放开），纸上只有页面内容。
 * - 页面就绪（渲染项到手、字体加载完）才调 `window.print()`；`afterprint` 或 `print()`
 *   返回后收掉这一层。Safari 的 WKWebView 里 `print()` 可能立刻返回、`afterprint` 不一定
 *   触发，两者取先到者（这条行为要靠真机确认，jsdom 验不了）。
 */
export function PrintSheet({
  onClose,
  onError,
}: {
  /** 打印结束（或失败）后收掉打印视图。 */
  onClose: () => void;
  /** 取页面失败时把消息报给界面（出错误横幅）。 */
  onError?: (message: string) => void;
}) {
  const [pages, setPages] = useState<PagePreview[] | null>(null);

  const { t } = useTranslation();
  // 编辑器重绘会传入新的内联回调。打印任务按本次挂载启动一次。
  const callbacks = useRef({ onClose, onError, t });
  useLayoutEffect(() => {
    callbacks.current = { onClose, onError, t };
  }, [onClose, onError, t]);

  useEffect(() => {
    let alive = true;
    async function prepare() {
      const all = await pagesRender();
      if (!alive) return;
      const images = new Set<string>();
      for (const page of all) {
        if (page.background_image?.href) images.add(page.background_image.href);
        for (const item of page.items) if (item.href) images.add(item.href);
      }
      // 打印树在屏幕媒体下不可见，不能借用 DOM 中图片的加载时机。
      for (const href of images) {
        if (!alive) return;
        const asset = await loadImageAsset(href);
        if (!asset?.data_url) throw new Error(callbacks.current.t("image.loadFailed"));
        const image = new Image();
        image.src = asset.data_url;
        try {
          await image.decode();
        } catch {
          throw new Error(callbacks.current.t("image.loadFailed"));
        }
      }
      if (alive) setPages(all);
    }
    void prepare().catch((error: unknown) => {
      if (!alive) return;
      callbacks.current.onError?.(error instanceof Error ? error.message : String(error));
      callbacks.current.onClose();
    });
    return () => {
      alive = false;
    };
  }, []);

  useEffect(() => {
    if (!pages) return;
    let closed = false;
    let timer: number | undefined;
    const finish = () => {
      if (closed) return;
      closed = true;
      callbacks.current.onClose();
    };
    window.addEventListener("afterprint", finish, { once: true });
    void Promise.resolve(document.fonts?.ready)
      .then(() => {
        if (closed) return;
        window.print();
        if (!closed) timer = window.setTimeout(finish, 100);
      })
      .catch((error: unknown) => {
        if (closed) return;
        callbacks.current.onError?.(error instanceof Error ? error.message : String(error));
        finish();
      });
    return () => {
      closed = true;
      window.clearTimeout(timer);
      window.removeEventListener("afterprint", finish);
    };
  }, [pages]);

  if (!pages) return null;

  // 命名 @page：第 i 页用第 i 个纸张尺寸；margin: 0 让页面自己撑满纸面
  const pageRules = pages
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
          style={{ width: `${page.width}pt`, height: `${page.height}pt` }}
        >
          <svg
            width="100%"
            height="100%"
            viewBox={`0 0 ${page.width} ${page.height}`}
            style={{
              display: "block",
              backgroundColor: page.background ?? undefined,
            }}
          >
            <defs>
              {page.items.map((item) => (
                <ItemDefs key={item.id} item={item} />
              ))}
            </defs>
            <PageBackground image={page.background_image} width={page.width} height={page.height} />
            <PageDecorations decorations={page.decorations ?? []} />
            {page.items.map((item) => (
              <ItemNode key={item.id} item={item} zoom={1} hideText={false} />
            ))}
          </svg>
        </section>
      ))}
    </div>,
    document.body,
  );
}
