import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import { useTranslation } from "react-i18next";

import { Button } from "@/components/ui/button";
import { Modal } from "@/components/ui/Modal";
import type { ReplaceScope } from "@/lib/types/bindings/ReplaceScope";
import type { TextFindRequest } from "@/lib/types/bindings/TextFindRequest";
import type { TextHit } from "@/lib/types/bindings/TextHit";
import type { TextReplaceRequest } from "@/lib/types/bindings/TextReplaceRequest";

/** 替换请求去掉缩放：缩放是编辑器的状态，由它在转发时补上。 */
export type ReplaceRequest = Omit<TextReplaceRequest, "zoom">;

export interface FindReplaceDialogProps {
  open: boolean;
  activePage?: number;
  onClose: () => void;
  /** 查找：引擎在全部页面的原文里搜，返回按页序、元素顺序排好的命中。 */
  find: (req: TextFindRequest) => Promise<TextHit[]>;
  /** 替换：一次替换是一步撤销。失败时抛出的消息可以直接展示。 */
  replace: (req: ReplaceRequest) => Promise<void>;
  /** 跳到一处命中：切到它所在的页、选中元素、把它滚进视口。 */
  goTo: (hit: TextHit) => void | Promise<void>;
}

/**
 * 「查找和替换」对话框：查找 / 替换输入、区分大小写、全字匹配、上一个 / 下一个 / 替换 /
 * 本页全部替换 / 全部替换，以及结果计数（「第 i / n 个」）。
 * 搜索与替换都在引擎里做（`RenderItem.text` 是排版后的行，不能拿它搜）；这里只管输入、
 * 发请求和展示。`open` 为假时不渲染，但输入与选项留着——关掉再打开还是刚才的内容。
 */
export function FindReplaceDialog({
  open,
  activePage = 0,
  onClose,
  find,
  replace,
  goTo,
}: FindReplaceDialogProps) {
  const { t } = useTranslation();
  const [query, setQuery] = useState("");
  const [replacement, setReplacement] = useState("");
  const [caseSensitive, setCaseSensitive] = useState(false);
  const [wholeWord, setWholeWord] = useState(false);
  const [allPages, setAllPages] = useState(true);
  const [results, setHits] = useState<TextHit[]>([]);
  const [busy, setBusy] = useState(false);
  const forScope = (found: TextHit[]) =>
    allPages ? found : found.filter((h) => h.page_index === activePage);
  const hits = forScope(results);
  /** 当前命中在 `hits` 里的下标。 */
  const [index, setIndex] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  // 先发的请求后到时不能盖掉新结果：只认最后一次
  const request = useRef(0);

  /** 重新查找（`override` 是还没进状态的输入值）。返回新的命中列表。 */
  const refetch = async (override: Partial<TextFindRequest> = {}) => {
    const req = {
      query: override.query ?? query,
      case_sensitive: override.case_sensitive ?? caseSensitive,
      whole_word: override.whole_word ?? wholeWord,
    };
    request.current += 1;
    const seq = request.current;
    setHits([]);
    setIndex(0);
    if (!req.query) return [];
    try {
      const found = await find(req);
      if (seq !== request.current) return null;
      setHits(found);
      return forScope(found);
    } catch (err) {
      if (seq !== request.current) return null;
      throw err;
    }
  };

  // 关闭后内容可能已在画布上变更。下次打开沿用输入，但重新获取命中。
  const [wasOpen, setWasOpen] = useState(open);
  if (wasOpen !== open) {
    setWasOpen(open);
    setNotice(null);
    setError(null);
    setHits([]);
    setIndex(0);
  }
  const lastOpen = useRef(open);
  useEffect(() => {
    if (lastOpen.current === open) return;
    lastOpen.current = open;
    const seq = ++request.current;
    if (!open || !query) return;
    void find({ query, case_sensitive: caseSensitive, whole_word: wholeWord }).then(
      (found) => {
        if (request.current === seq) setHits(found);
      },
      (err: unknown) => {
        if (request.current === seq) setError(err instanceof Error ? err.message : String(err));
      },
    );
  }, [open, query, find, caseSensitive, wholeWord]);

  const onQueryChange = (value: string) => {
    setQuery(value);
    setError(null);
    setNotice(null);
    // 输入即查、只更新计数；跳转留给回车 / 上一个 / 下一个，免得打到一半就被带走
    void refetch({ query: value }).catch((err: unknown) =>
      setError(err instanceof Error ? err.message : String(err)),
    );
  };
  const onOptionsChange = (patch: Partial<TextFindRequest>) => {
    if (patch.case_sensitive !== undefined) setCaseSensitive(patch.case_sensitive);
    if (patch.whole_word !== undefined) setWholeWord(patch.whole_word);
    setError(null);
    setNotice(null);
    void refetch(patch).catch((err: unknown) =>
      setError(err instanceof Error ? err.message : String(err)),
    );
  };
  const step = (direction: 1 | -1) => {
    if (hits.length === 0) return;
    const next = (index + direction + hits.length) % hits.length;
    setIndex(next);
    void goTo(hits[next]);
  };
  /** 替换之后：重查，视口落到剩下命中的第一个，并报一声还剩多少处。 */
  const afterReplace = async (scope: ReplaceScope, target: TextHit | undefined) => {
    if (busy) return;
    let seq = ++request.current;
    setBusy(true);
    setError(null);
    try {
      await replace({
        query,
        replacement,
        case_sensitive: caseSensitive,
        whole_word: wholeWord,
        scope,
        ...(target ? { element_id: target.element_id, start: target.start } : {}),
      });
      if (seq !== request.current) return;
      const pending = refetch();
      seq = request.current;
      const found = await pending;
      if (!found) return;
      setNotice(
        found.length === 0 ? t("find.replacedAll") : t("find.remaining", { count: found.length }),
      );
      const next = Math.min(index, Math.max(found.length - 1, 0));
      setIndex(found.length === 0 ? 0 : next);
      if (found[next]) void goTo(found[next]);
    } catch (err) {
      if (seq !== request.current) return;
      // 最常见的是「这一处文字已经变了」：重查一遍，计数回到现状
      setError(err instanceof Error ? err.message : String(err));
      void refetch().catch(() => undefined);
    } finally {
      setBusy(false);
    }
  };
  const onFindKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === "Enter" && !event.nativeEvent.isComposing) {
      event.preventDefault();
      step(event.shiftKey ? -1 : 1);
    }
  };

  if (!open) return null;
  const hit = hits[index];
  const status = !query
    ? t("find.noQuery")
    : hits.length === 0
      ? t("find.noMatch", { query })
      : t("find.count", { current: index + 1, total: hits.length });

  return (
    <Modal title={t("find.title")} onClose={onClose} className="w-96">
      <fieldset
        disabled={busy}
        className="flex min-w-0 flex-col gap-2 px-4 py-3 text-xs text-foreground"
      >
        <label className="flex items-center gap-2">
          <span className="w-14 shrink-0">{t("find.find")}</span>
          <input
            type="search"
            autoFocus
            value={query}
            onChange={(event) => onQueryChange(event.currentTarget.value)}
            onKeyDown={onFindKeyDown}
            className="h-6 min-w-0 flex-1 rounded-sm border border-border bg-background px-2 text-xs text-foreground outline-none focus:border-primary"
          />
        </label>
        <label className="flex items-center gap-2">
          <span className="w-14 shrink-0">{t("find.replace")}</span>
          <input
            type="text"
            value={replacement}
            onKeyDown={(event) => {
              if (event.key === "Enter" && !event.nativeEvent.isComposing && hit) {
                event.preventDefault();
                void afterReplace("current", hit);
              }
            }}
            onChange={(event) => setReplacement(event.currentTarget.value)}
            className="h-6 min-w-0 flex-1 rounded-sm border border-border bg-background px-2 text-xs text-foreground outline-none focus:border-primary"
          />
        </label>
        <div className="flex flex-wrap items-center justify-between gap-1">
          <div className="flex flex-wrap items-center gap-3">
            <label className="flex items-center gap-1">
              <input
                type="checkbox"
                checked={allPages}
                onChange={(e) => {
                  setAllPages(e.currentTarget.checked);
                  setIndex(0);
                  setNotice(null);
                }}
              />
              {t("sheet.all")}
            </label>
            <label className="flex items-center gap-1">
              <input
                type="checkbox"
                checked={caseSensitive}
                onChange={(event) =>
                  onOptionsChange({ case_sensitive: event.currentTarget.checked })
                }
              />
              {t("find.caseSensitive")}
            </label>
            <label className="flex items-center gap-1">
              <input
                type="checkbox"
                checked={wholeWord}
                onChange={(event) => onOptionsChange({ whole_word: event.currentTarget.checked })}
              />
              {t("find.wholeWord")}
            </label>
          </div>
          <span role="status" className="text-tertiary">
            {status}
          </span>
        </div>
        <div className="flex flex-wrap justify-end gap-1">
          <Button size="sm" variant="outline" disabled={hits.length === 0} onClick={() => step(-1)}>
            {t("find.previous")}
          </Button>
          <Button size="sm" variant="outline" disabled={hits.length === 0} onClick={() => step(1)}>
            {t("find.next")}
          </Button>
          <Button
            size="sm"
            variant="outline"
            disabled={!hit}
            onClick={() => void afterReplace("current", hit)}
          >
            {t("find.replaceOne")}
          </Button>
          <Button
            size="sm"
            variant="outline"
            disabled={!hits.some((h) => h.page_index === activePage)}
            onClick={() => void afterReplace("page", undefined)}
          >
            {t("find.replacePage")}
          </Button>
          {allPages && (
            <Button
              size="sm"
              disabled={hits.length === 0}
              onClick={() => void afterReplace("all", undefined)}
            >
              {t("find.replaceAll")}
            </Button>
          )}
        </div>
        {(error || notice) && (
          <div className={error ? "text-destructive" : "text-muted-foreground"}>
            {error ?? notice}
          </div>
        )}
      </fieldset>
    </Modal>
  );
}
