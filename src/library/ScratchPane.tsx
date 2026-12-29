import { useCallback, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";

import { Icon } from "@/components/icons/Icon";
import { Button } from "@/components/ui/button";
import { useEditorActions } from "@/lib/editorActions";
import { scratchAdd, scratchList, scratchRemove } from "@/lib/ipc";
import type { Point } from "@/lib/types/bindings/Point";
import type { ScratchItem } from "@/lib/types/bindings/ScratchItem";

import { pressLibraryItem } from "./libraryPointer";

/**
 * 便签簿页（符号库面板里的第二个页签）：存下来的图形片段（`clipboard_export` 的格式）。
 * 「存入便签簿」把画布上选中的图形存一条；条目拖到画布上落图（指针拖动走与符号库拖放同一条路，
 * 松开处交给 `onPut`）；点一下落到页面正中。删除只删便签，不动文档。
 */
export function ScratchPane({ onPut }: { onPut?: (id: string, at: Point) => void }) {
  const { t, i18n } = useTranslation();
  const { scene } = useEditorActions();
  const [items, setItems] = useState<ScratchItem[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const describe = useCallback(
    (reason: unknown) =>
      t("scratch.failed", { reason: reason instanceof Error ? reason.message : String(reason) }),
    [t],
  );

  useEffect(() => {
    let alive = true;
    scratchList().then(
      (list) => {
        if (alive) setItems(list);
      },
      (reason: unknown) => {
        if (!alive) return;
        setItems([]);
        setError(describe(reason));
      },
    );
    return () => {
      alive = false;
    };
  }, [describe]);

  const selected = scene?.selection?.ids.length ?? 0;
  const add = async () => {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      setItems(await scratchAdd({}));
    } catch (reason) {
      setError(describe(reason));
    } finally {
      setBusy(false);
    }
  };
  const remove = async (id: string) => {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      setItems(await scratchRemove({ id }));
    } catch (reason) {
      setError(describe(reason));
    } finally {
      setBusy(false);
    }
  };
  const time = (millis: number | bigint) =>
    new Intl.DateTimeFormat(i18n.language, { dateStyle: "short", timeStyle: "short" }).format(
      Number(millis),
    );
  const center: Point | undefined = scene
    ? { x: scene.page.width / 2, y: scene.page.height / 2 }
    : undefined;
  return (
    <div data-pane="scratch" className="flex min-h-0 flex-1 flex-col">
      <div className="px-4 pt-2">
        <Button
          className="w-full"
          disabled={busy || selected === 0 || !scene}
          title={selected === 0 ? t("scratch.addHint") : undefined}
          onClick={() => void add()}
        >
          <Icon name="plus" size={14} />
          {t("scratch.add")}
        </Button>
        {error && (
          <p role="alert" className="mt-2 text-xs text-destructive">
            {error}
          </p>
        )}
      </div>
      <div className="mt-2 min-h-0 flex-1 overflow-y-auto px-4 pb-3">
        {items === null ? (
          <p className="py-4 text-center text-xs text-tertiary">{t("scratch.loading")}</p>
        ) : items.length === 0 ? (
          <p className="py-4 text-center text-xs text-tertiary">{t("scratch.empty")}</p>
        ) : (
          <ul className="flex flex-col gap-1">
            {items.map((item) => (
              <li
                key={item.id}
                data-scratch-item={item.id}
                className="flex items-center gap-1 rounded-sm border border-border bg-background"
              >
                <button
                  type="button"
                  title={t("scratch.dragHint")}
                  aria-label={`${t("scratch.count", { count: item.count })} · ${time(item.created_at)}`}
                  onPointerDown={(event) =>
                    pressLibraryItem(event, { insert: (at) => onPut?.(item.id, at) })
                  }
                  onClick={() => {
                    if (center) onPut?.(item.id, center);
                  }}
                  className="flex min-w-0 flex-1 items-center gap-2 px-2 py-1.5 text-left text-xs text-foreground hover:bg-secondary"
                >
                  <Icon name="doc" size={14} className="shrink-0 text-tertiary" />
                  <span className="min-w-0 flex-1 truncate">
                    {t("scratch.count", { count: item.count })}
                  </span>
                  <span className="shrink-0 text-tertiary">{time(item.created_at)}</span>
                </button>
                <button
                  type="button"
                  aria-label={t("scratch.remove")}
                  title={t("scratch.remove")}
                  onClick={() => void remove(item.id)}
                  className="flex h-6 w-6 shrink-0 items-center justify-center rounded-sm text-tertiary hover:bg-secondary hover:text-foreground"
                >
                  <Icon name="trash" size={14} />
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}
