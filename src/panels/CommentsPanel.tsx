import { useState, useRef, useEffect } from "react";
import { useTranslation } from "react-i18next";
import { ModelessDialog } from "@/components/ui/Modal";
import { Button } from "@/components/ui/button";
import { docComments } from "@/lib/ipc";
import type { DocComment } from "@/lib/types/bindings/DocComment";
import type { CommentAction } from "@/lib/types/bindings/CommentAction";

type Target = { kind: "reply" | "edit" | "remove"; id: string };

export function CommentsPanel({ docId, close }: { docId: string; close: () => void }) {
  const { t, i18n } = useTranslation();
  const label = (k: string) => t(`comments.${k}`);
  const [rows, setRows] = useState<DocComment[]>([]);
  const [filter, setFilter] = useState("all");
  const [target, setTarget] = useState<Target>();
  const [draft, setDraft] = useState("");
  const [message, write] = useState("");
  const [error, setError] = useState(false);
  const [busy, setBusy] = useState(true);
  const input = useRef<HTMLTextAreaElement>(null);
  const feed = useRef<HTMLDivElement>(null);
  useEffect(() => {
    let active = true;
    void docComments({ document: docId, action: { kind: "list" } })
      .then(
        (items) => {
          if (active) setRows(items);
        },
        () => {
          if (active) setError(true);
        },
      )
      .finally(() => {
        if (active) {
          setBusy(false);
          input.current?.focus();
        }
      });
    return () => {
      active = false;
    };
  }, [docId]);
  async function run(action: CommentAction) {
    if (busy) return;
    setBusy(true);
    setError(false);
    try {
      const next = await docComments({ document: docId, action });
      setRows(next);
      setTarget(undefined);
      if (action.kind === "add") {
        if (!action.parent) {
          write("");
          setFilter("all");
        }
        requestAnimationFrame(() => {
          const box = feed.current;
          if (!box) return;
          if (!action.parent) {
            box.scrollTop = 0;
            input.current?.focus();
          } else
            box
              .querySelector('[data-thread="' + action.parent + '"]')
              ?.lastElementChild?.scrollIntoView({ block: "nearest" });
        });
      }
    } catch {
      setError(true);
    } finally {
      setBusy(false);
    }
  }
  const groups = new Map<string, DocComment[]>();
  for (const row of rows) {
    if (!row.parent) groups.set(row.id, [row]);
    else groups.get(row.parent)?.push(row);
  }
  const threads = [...groups.values()]
    .reverse()
    .filter(([root]) => filter === "all" || root.resolved === (filter === "done"));
  const composer = (mode: "input" | "edit" | "reply", row?: DocComment) => {
    const content = row ? draft : message;
    const send = () => {
      if (content.trim())
        void run(
          mode === "edit" && row
            ? { kind: "update", id: row.id, content }
            : { kind: "add", parent: row?.id ?? null, content },
        );
    };
    return (
      <div className="space-y-2">
        <textarea
          ref={row ? undefined : input}
          autoFocus={!!row}
          maxLength={2000}
          className="block w-full resize-none rounded-md border border-border bg-background p-2 outline-none focus:border-primary"
          rows={3}
          aria-label={label(mode)}
          placeholder={label(mode)}
          value={content}
          onChange={(e) => (row ? setDraft : write)(e.target.value)}
          onKeyDown={(e) => {
            if (e.nativeEvent.isComposing) {
              e.stopPropagation();
              return;
            }
            if (e.key === "Escape" && row) {
              e.stopPropagation();
              setTarget(undefined);
            }
            if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
              e.preventDefault();
              send();
            }
          }}
        />
        <div className="flex items-center justify-end gap-2">
          {row && (
            <Button variant="ghost" size="sm" onClick={() => setTarget(undefined)}>
              {label("cancel")}
            </Button>
          )}
          <Button size="sm" disabled={!content.trim()} onClick={send}>
            {label(mode === "edit" ? "save" : "submit")}
          </Button>
        </div>
      </div>
    );
  };
  const link = "hover:text-primary text-xs";
  return (
    <ModelessDialog
      title={t("ribbon.comment")}
      onClose={close}
      className="top-4 right-4 bottom-4 w-80"
    >
      <fieldset disabled={busy} className="flex flex-col min-h-0 h-full text-sm">
        <div className="flex px-3 py-2 gap-1">
          {["all", "active", "done"].map((k) => (
            <button
              key={k}
              className="px-3 py-1 rounded-md hover:bg-menu-hover aria-pressed:bg-accent aria-pressed:text-primary"
              aria-pressed={filter === k}
              onClick={() => {
                setFilter(k);
                setTarget(undefined);
              }}
            >
              {label(k)}
            </button>
          ))}
        </div>
        <div
          ref={feed}
          className="flex-1 min-h-0 overflow-auto overscroll-contain border-y border-border px-3"
        >
          {!threads.length && !busy && (
            <p className="text-center my-6 text-muted-foreground">{label("empty")}</p>
          )}
          {threads.map((thread) => (
            <article
              className="py-3 border-b border-border last:border-none"
              data-thread={thread[0].id}
              key={thread[0].id}
            >
              {thread.map((row) => (
                <div
                  key={row.id}
                  className={row.parent ? "ml-4 pl-2 border-l border-border mt-3" : ""}
                >
                  <div className="flex justify-between text-xs text-muted-foreground mb-1">
                    <time>{new Date(row.created_at).toLocaleString(i18n.language)}</time>
                    {row.resolved && <span className="text-primary">{label("done")}</span>}
                  </div>
                  <p className="whitespace-pre-wrap select-text break-words">{row.content}</p>
                  <div className="flex gap-3 py-1 text-muted-foreground">
                    {!row.parent && !row.resolved && (
                      <button
                        className={link}
                        onClick={() => {
                          setTarget({ id: row.id, kind: "reply" });
                          setDraft("");
                        }}
                      >
                        {label("reply")}
                      </button>
                    )}
                    {!row.parent && (
                      <button
                        className={link}
                        onClick={() =>
                          void run({ kind: "resolve", id: row.id, resolved: !row.resolved })
                        }
                      >
                        {label(row.resolved ? "reopen" : "resolve")}
                      </button>
                    )}
                    <button
                      className={link}
                      onClick={() => {
                        setTarget({ id: row.id, kind: "edit" });
                        setDraft(row.content);
                      }}
                    >
                      {label("edit")}
                    </button>
                    <button
                      className={link}
                      onClick={() => setTarget({ id: row.id, kind: "remove" })}
                    >
                      {label("remove")}
                    </button>
                  </div>
                  {target?.id === row.id &&
                    (target.kind === "remove" ? (
                      <div className="text-xs">
                        {!row.parent && <p>{label("removeThread")}</p>}
                        <Button variant="ghost" size="sm" onClick={() => setTarget(undefined)}>
                          {label("cancel")}
                        </Button>
                        <Button
                          variant="destructive"
                          size="sm"
                          onClick={() => void run({ kind: "delete", id: row.id })}
                        >
                          {label("confirm")}
                        </Button>
                      </div>
                    ) : (
                      composer(target.kind, row)
                    ))}
                </div>
              ))}
            </article>
          ))}
        </div>
        <div className="p-3">
          {error && (
            <button className="mb-1 text-destructive" onClick={() => void run({ kind: "list" })}>
              {label("error")}
            </button>
          )}
          <p className="text-xs text-muted-foreground mb-2">{label("local")}</p>
          {composer("input")}
        </div>
      </fieldset>
    </ModelessDialog>
  );
}
