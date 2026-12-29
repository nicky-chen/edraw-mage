import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import { useTranslation } from "react-i18next";
import { ContextMenu, useContextMenuAnchor } from "@/components/ui/ContextMenu";
import { useEditorActions } from "@/lib/editorActions";
import { usePageReorder } from "./usePageReorder";
import { buildPageMenu } from "./contextMenus";
import { Icon } from "@/components/icons/Icon";
import { pagesRender } from "@/lib/ipc";
import type { PagePreview } from "@/lib/types/bindings/PagePreview";
import type { SceneDto } from "@/lib/types/bindings/SceneDto";
import { cn } from "@/lib/utils";
import { PreviewPaper } from "@/rendering/PreviewPaper";

/** 引擎按页只读取图，当前页沿用实时场景，不在每一帧手势里重取整本文档。 */
export function usePagePreviews(scene: SceneDto) {
  const [pages, setPages] = useState<Map<string, PagePreview> | null>(null);
  const [failed, setFailed] = useState(false);
  const manifest =
    scene.pages.length > 1
      ? JSON.stringify([scene.doc.theme, scene.page.id, scene.pages.map((p) => p.id)])
      : null;
  useEffect(() => {
    if (!manifest) return;
    let alive = true;
    pagesRender().then(
      (all) => {
        if (!alive) return;
        setPages(new Map(all.map((page) => [page.id, page])));
        setFailed(false);
      },
      () => {
        if (alive) setFailed(true);
      },
    );
    return () => {
      alive = false;
    };
  }, [manifest]);
  return {
    failed: !!manifest && failed,
    previews: scene.pages.map((page) => ({
      ...page,
      items: page.id === scene.page.id ? scene.items : (pages?.get(page.id)?.items ?? []),
    })),
  };
}

export function PagePreviewStrip({
  scene,
  choose,
  close,
}: {
  scene: SceneDto;
  choose: (index: number) => void;
  close: () => void;
}) {
  const { t } = useTranslation();
  const { previews, failed } = usePagePreviews(scene);
  const active = useRef<HTMLButtonElement>(null);
  const origin = useRef<HTMLButtonElement | null>(null);
  const { page: act, transferPage, savePage, openExport } = useEditorActions();
  const { drop, markBefore, swallowClickRef, handlers } = usePageReorder(scene.pages, (index, to) =>
    act({ kind: "move", index, to }),
  );
  const menu = useContextMenuAnchor();
  const [context, setContext] = useState<string>();
  const [renaming, rename] = useState<string>();
  const current = scene.pages.find((p) => p.id === context);
  useEffect(() => {
    const card = active.current;
    if (card?.dataset.previewPage === scene.page.id) {
      card.scrollIntoView?.({ inline: "nearest", block: "nearest" });
    }
  }, [scene.page.id]);
  const move = (e: KeyboardEvent<HTMLElement>) => {
    e.stopPropagation();
    if (e.key === "Escape") {
      e.preventDefault();
      close();
      document.querySelector<HTMLElement>("[data-canvas-viewport]")?.focus({ preventScroll: true });
      return;
    }
    const rows = Array.from(
      e.currentTarget.querySelectorAll<HTMLButtonElement>("[data-preview-page]"),
    );
    const at = rows.indexOf(e.target as HTMLButtonElement);
    if (at < 0) return;
    const target = (
      { Home: 0, End: rows.length - 1, ArrowLeft: at - 1, ArrowRight: at + 1 } as Record<
        string,
        number
      >
    )[e.key];
    if (target === undefined) return;
    e.preventDefault();
    rows[target]?.focus();
  };
  return (
    <section
      aria-label={t("ribbon.pagePreview")}
      className="flex h-preview-strip shrink-0 bg-secondary text-menu"
      onKeyDown={move}
    >
      <div
        {...handlers}
        className="flex min-w-0 flex-1 items-center gap-2 overflow-x-auto overscroll-contain px-2.5"
      >
        {previews.map((page) => {
          const selected = page.id === scene.page.id;
          if (renaming === page.id)
            return (
              <input
                key={page.id}
                autoFocus
                className="w-preview-strip rounded border px-1 py-2 text-xs"
                aria-label={t("menu.page.rename")}
                defaultValue={page.name}
                onFocus={(e) => e.target.select()}
                onBlur={(e) => {
                  if (
                    e.target.dataset.cancel !== "yes" &&
                    e.target.value.trim() &&
                    e.target.value.trim() !== page.name
                  )
                    act({ kind: "rename", index: page.index, name: e.target.value.trim() });
                  rename(undefined);
                }}
                onKeyDown={(e) => {
                  e.stopPropagation();
                  if (e.nativeEvent.isComposing) return;
                  if (e.key === "Escape") e.currentTarget.dataset.cancel = "yes";
                  if (e.key === "Escape" || e.key === "Enter") {
                    e.preventDefault();
                    e.currentTarget.blur();
                  }
                }}
              />
            );
          return (
            <button
              key={page.id}
              type="button"
              data-preview-page={page.id}
              data-page-order={page.index}
              ref={selected ? active : null}
              className={cn(
                "relative flex h-preview-cell w-preview-strip select-none shrink-0 flex-col items-center gap-2 pt-1.5 hover:bg-border/60 focus-visible:ring-2 focus-visible:ring-primary",
                selected && "bg-border",
                drop?.index === page.index && "opacity-50",
              )}
              aria-current={selected ? "page" : undefined}
              title={page.name}
              onContextMenu={(e) => {
                e.preventDefault();
                origin.current = e.currentTarget;
                setContext(page.id);
                menu.openAt({ x: e.clientX, y: e.clientY });
              }}
              onClick={(event) => {
                if (swallowClickRef.current && event.detail > 0) {
                  swallowClickRef.current = false;
                  return;
                }
                // WebKit 点击按钮后默认不聚焦，后续方向键和 Esc 仍应由预览处理。
                event.currentTarget.focus({ preventScroll: true });
                if (!selected) choose(page.index);
              }}
            >
              {(markBefore === page.index ||
                (markBefore === previews.length && page.index === previews.length - 1)) && (
                <span
                  aria-hidden
                  data-preview-drop=""
                  className={cn(
                    "absolute inset-y-0 w-0.5 bg-primary",
                    markBefore === page.index ? "-left-1" : "-right-1",
                  )}
                />
              )}
              <span className="flex h-preview-paper w-preview-cell items-center justify-center">
                <PreviewPaper page={page} />
              </span>
              <span className="max-w-full truncate px-1">{page.name}</span>
            </button>
          );
        })}
        {menu.anchor && current && (
          <ContextMenu
            label={t("menu.pageTab")}
            anchor={menu.anchor}
            items={buildPageMenu({
              index: current.index,
              pageCount: scene.pages.length,
              t,
              actions: {
                page: act,
                rename: () => rename(current.id),
                save: () => savePage(current.id),
                exportCurrent: current.id === scene.page.id ? () => openExport("image") : undefined,
                transfer: () => transferPage(current.id),
              },
            })}
            onClose={menu.close}
            returnFocusTo={origin}
          />
        )}
        {failed && <span role="alert">{t("ribbon.previewError")}</span>}
      </div>
      <button
        type="button"
        aria-label={t("common.close")}
        onClick={close}
        className="m-1 flex h-7 w-7 items-center justify-center rounded-sm hover:bg-border"
      >
        <Icon name="close" size={16} />
      </button>
    </section>
  );
}
