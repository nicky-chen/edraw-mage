import { RecoveryDialog } from "./RecoveryDialog";
import { ProjectContext } from "@/components/Projects";
import {
  useContext,
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type ChangeEvent,
  type ReactNode,
} from "react";
import { useTranslation } from "react-i18next";

import { Icon } from "@/components/icons/Icon";
import { Button } from "@/components/ui/button";
import { Modal } from "@/components/ui/Modal";
import { docList, docThumbnail } from "@/lib/ipc";
import type { DocumentMeta } from "@/lib/types/bindings/DocumentMeta";
import type { PagePreview } from "@/lib/types/bindings/PagePreview";
import { PreviewPaper } from "@/rendering/PreviewPaper";
import { cn } from "@/lib/utils";

export interface OpenDialogProps {
  open: boolean;
  recovery?: boolean;
  onClose: () => void;
  /**
   * 打开 / 切到一份文档（点一行）：成了返回 true，对话框随手关掉；打不开返回 false，
   * 对话框留着并提示（原因由编辑器的错误横幅给出）。
   */
  onOpen: (id: string) => Promise<boolean>;
  /** 一份文档都没有时的「新建空白绘图」。 */
  onNew: () => void;
}

function describeError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** 修改时间（引擎给的是 Unix 毫秒）：按界面语言与系统区域设置显示到分钟，不写死格式。 */
function formatTime(millis: number, locale: string): string {
  return new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeStyle: "short" }).format(
    millis,
  );
}

/**
 * 「打开」对话框：列出库里的全部文档，点一行就打开或切过去。
 * 收起的排前面（最近修改的在前），开着的跟在后面并带「已打开」标记；顶上的搜索框按标题过滤。
 * 一份文档都没有时是一句空态提示加「新建空白绘图」。
 */
export function OpenDialog({ open, onClose, onOpen, onNew, recovery }: OpenDialogProps) {
  // 关着就不渲染：每次打开都重新挂载下面的主体，重新取列表，过滤词从头来
  if (!open) return null;
  if (recovery) return <RecoveryDialog onClose={onClose} formatTime={formatTime} />;
  return <OpenDialogBody onClose={onClose} onOpen={onOpen} onNew={onNew} />;
}

/** 对话框开着的这段时间里取到的缩略图：按文档记，修改时间没变就不重取（过滤把行卸掉再挂回来不重取）。 */
type ThumbCache = Map<string, { stamp: bigint; preview: PagePreview }>;

/** 一行左侧的首页缩略图：滚到看得见（外扩一屏预取）才向引擎要（只读命令 doc_thumbnail），取不到就留一块
 *  空框。没有 IntersectionObserver 的环境（jsdom）直接取。 */
function DocThumb({ id, stamp, cache }: { id: string; stamp: bigint; cache: ThumbCache }) {
  // 本次挂载里取到的那张（连它的修改时间）；画哪张在渲染时按修改时间挑，不在副作用里回写
  const [fetched, setFetched] = useState<{ stamp: bigint; preview: PagePreview } | null>(() => {
    const cached = cache.get(id);
    return cached?.stamp === stamp ? cached : null;
  });
  const [wanted, setWanted] = useState(() => typeof IntersectionObserver === "undefined");
  const ref = useRef<HTMLSpanElement>(null);
  const current = fetched?.stamp === stamp ? fetched : undefined;
  const cached = cache.get(id);
  const hit = cached?.stamp === stamp ? cached : undefined;
  // 缓存里有的直接画（不用等滚到看得见），没有的等看得见再取
  const preview = current?.preview ?? hit?.preview ?? null;
  useEffect(() => {
    if (wanted || typeof IntersectionObserver === "undefined") return;
    const node = ref.current;
    if (!node) return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) setWanted(true);
      },
      { rootMargin: "200px" },
    );
    observer.observe(node);
    return () => observer.disconnect();
  }, [wanted]);
  useEffect(() => {
    if (!wanted || current || hit) return;
    let alive = true;
    docThumbnail({ id }).then(
      (page) => {
        if (!alive) return;
        cache.set(id, { stamp, preview: page });
        setFetched({ stamp, preview: page });
      },
      () => undefined,
    );
    return () => {
      alive = false;
    };
  }, [id, stamp, wanted, cache, current, hit]);
  return (
    <span
      ref={ref}
      data-doc-thumb={id}
      className="flex h-10 w-14 shrink-0 items-center justify-center overflow-hidden rounded-sm border border-border bg-canvas-paper"
    >
      {preview && (
        <span className="flex h-full w-full items-center justify-center">
          <PreviewPaper page={preview} />
        </span>
      )}
    </span>
  );
}

function OpenDialogBody({
  onClose,
  onOpen,
  onNew,
}: Pick<OpenDialogProps, "onClose" | "onOpen" | "onNew">) {
  const { t, i18n } = useTranslation();
  const files = useContext(ProjectContext);
  const searchId = useId();
  /** 库里的全部文档；null 表示还没读回来。 */
  const [docs, setDocs] = useState<DocumentMeta[] | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  /** 这次打开期间取到的缩略图（按文档与修改时间记）。 */
  // 缩略图缓存只活在这份对话框里（关闭即清）；是一份稳定的可变对象，不参与渲染
  const [thumbs] = useState<ThumbCache>(() => new Map());
  /** 搜索框里的文字。 */
  const [query, setQuery] = useState("");
  /** 用来匹配的搜索词（输入法组字期间不跟着变，免得拼音把结果筛空）。 */
  const [needle, setNeedle] = useState("");
  /** 正在打开点下的那一份（防连点）。 */
  const [busy, setBusy] = useState(false);
  /** 点了之后没打开：对话框留着，提示一句。 */
  const [openFailed, setOpenFailed] = useState(false);
  /** 按标签筛选：点中某一枚标签只看带它的文档，再点一下取消。 */
  const [activeTag, setActiveTag] = useState<string | null>(null);

  // 取文档列表：卸载（或重试）之后才回来的上一次请求不再改状态
  const load = useCallback(() => {
    let alive = true;
    docList().then(
      (list) => {
        if (alive) setDocs(list);
      },
      (error: unknown) => {
        if (alive) setLoadError(describeError(error));
      },
    );
    return () => {
      alive = false;
    };
  }, []);
  useEffect(() => load(), [load]);
  const retry = () => {
    setLoadError(null);
    load();
  };

  // 收起的在前、开着的在后；两组各自保持引擎给的顺序（收起的按最近修改、开着的按打开先后）
  const rows = useMemo(
    () => [...(docs ?? []).filter((doc) => !doc.open), ...(docs ?? []).filter((doc) => doc.open)],
    [docs],
  );
  const allTags = useMemo(
    () => Array.from(new Set((docs ?? []).flatMap((doc) => doc.tags))),
    [docs],
  );
  const visible = rows.filter(
    (doc) =>
      (needle === "" || doc.title.toLowerCase().includes(needle)) &&
      (activeTag === null || doc.tags.includes(activeTag)),
  );

  const onInput = (event: ChangeEvent<HTMLInputElement>) => {
    const value = event.target.value;
    setQuery(value);
    if (!(event.nativeEvent as InputEvent).isComposing) setNeedle(value.trim().toLowerCase());
  };
  const pick = async (id: string) => {
    if (busy) return;
    setBusy(true);
    setOpenFailed(false);
    try {
      if (await onOpen(id)) onClose();
      else setOpenFailed(true);
    } catch {
      setOpenFailed(true);
    } finally {
      setBusy(false);
    }
  };
  const create = () => {
    onClose();
    onNew();
  };

  let content: ReactNode;
  if (loadError) {
    content = (
      <div className="mt-3 flex items-center gap-3 text-xs text-foreground">
        <span role="alert">{t("openDialog.loadFailed", { reason: loadError })}</span>
        <Button size="sm" variant="outline" onClick={retry}>
          {t("openDialog.retry")}
        </Button>
      </div>
    );
  } else if (docs === null) {
    content = (
      <p role="status" className="mt-3 text-xs text-tertiary">
        {t("openDialog.loading")}
      </p>
    );
  } else if (docs.length === 0) {
    content = (
      <div className="flex h-40 flex-col items-center justify-center gap-2 text-xs text-muted-foreground">
        <Icon name="open" size={28} className="text-tertiary" />
        <p>{t("openDialog.empty")}</p>
        <Button className="mt-2" onClick={create}>
          <Icon name="plus" size={16} />
          {t("start.blankDrawing")}
        </Button>
      </div>
    );
  } else if (visible.length === 0) {
    content = (
      <p role="status" className="mt-3 text-xs text-tertiary">
        {activeTag !== null
          ? t("openDialog.noMatchTag", { tag: activeTag })
          : t("openDialog.noMatch", { query: query.trim() })}
      </p>
    );
  } else {
    content = (
      <>
        <div className="flex items-center gap-3 px-2 py-1 text-xs text-tertiary">
          <span className="w-14 shrink-0" />
          <span className="min-w-0 flex-1">{t("openDialog.name")}</span>
          <span className="w-14 shrink-0 text-right">{t("openDialog.pages")}</span>
          <span className="w-40 shrink-0">{t("openDialog.modified")}</span>
        </div>
        <ul>
          {visible.map((doc) => (
            <li key={doc.id}>
              <button
                type="button"
                title={doc.title}
                disabled={busy}
                onClick={() => void pick(doc.id)}
                aria-busy={busy || undefined}
                className="flex w-full items-center gap-3 rounded-sm px-2 py-1.5 text-left text-xs text-foreground hover:bg-accent hover:text-primary disabled:pointer-events-none"
              >
                <DocThumb id={doc.id} stamp={doc.updated_at} cache={thumbs} />
                <span className="flex min-w-0 flex-1 items-center gap-2">
                  <span className="truncate">{doc.title}</span>
                  {doc.open && (
                    <span className="shrink-0 rounded-sm bg-secondary px-1.5 leading-4 text-tertiary">
                      {t("openDialog.openBadge")}
                    </span>
                  )}
                  {doc.tags.map((tag) => (
                    <span
                      key={tag}
                      className="shrink-0 rounded-sm bg-secondary px-1.5 leading-4 text-tertiary"
                    >
                      {tag}
                    </span>
                  ))}
                </span>
                <span className="w-14 shrink-0 text-right text-muted-foreground">
                  {doc.page_count}
                </span>
                <span className="w-40 shrink-0 text-muted-foreground">
                  {formatTime(Number(doc.updated_at), i18n.language)}
                </span>
              </button>
            </li>
          ))}
        </ul>
      </>
    );
  }

  return (
    <Modal
      title={t("openDialog.title")}
      onClose={() => {
        if (!busy) onClose();
      }}
      className="h-dialog-h w-dialog-w"
    >
      <div className="flex gap-3 shrink-0 border-b border-border px-4 py-3">
        <label
          htmlFor={searchId}
          className="flex flex-1 h-8 items-center gap-1.5 rounded-sm border border-border px-2 text-tertiary focus-within:border-primary"
        >
          <Icon name="search" size={14} />
          <input
            id={searchId}
            type="search"
            value={query}
            onChange={onInput}
            onCompositionEnd={(event) => setNeedle(event.currentTarget.value.trim().toLowerCase())}
            placeholder={t("openDialog.search")}
            aria-label={t("openDialog.search")}
            className="min-w-0 flex-1 bg-transparent text-xs text-foreground outline-none placeholder:text-tertiary"
          />
        </label>
        {files && (
          <Button variant="outline" onClick={() => files.pick(false)}>
            {t("project.open")}
          </Button>
        )}
      </div>
      {allTags.length > 0 && docs !== null && docs.length > 0 && (
        <div
          role="group"
          aria-label={t("openDialog.tagsFilter")}
          className="flex shrink-0 flex-wrap items-center gap-1 border-b border-border px-4 py-2"
        >
          {allTags.map((tag) => (
            <button
              key={tag}
              type="button"
              aria-pressed={activeTag === tag}
              onClick={() => setActiveTag((current) => (current === tag ? null : tag))}
              className={cn(
                "rounded-sm border px-1.5 py-0.5 text-xs",
                activeTag === tag
                  ? "border-primary bg-accent text-primary"
                  : "border-border text-foreground hover:bg-secondary",
              )}
            >
              {tag}
            </button>
          ))}
        </div>
      )}
      <div className="min-h-0 flex-1 overflow-y-auto px-2 py-2">
        {openFailed && (
          <p role="alert" className="px-2 py-1 text-xs text-destructive">
            {t("openDialog.openFailed")}
          </p>
        )}
        {content}
      </div>
    </Modal>
  );
}
