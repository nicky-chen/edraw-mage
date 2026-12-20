import { useId, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import { Icon } from "@/components/icons/Icon";
import { Button } from "@/components/ui/button";
import { Modal } from "@/components/ui/Modal";
import type { PageSummary } from "@/lib/types/bindings/PageSummary";
import type { SlideshowSummary } from "@/lib/types/bindings/SlideshowSummary";
import { cn } from "@/lib/utils";

/** 方案名字最多这么多个字符（与引擎的上限是同一个数）。 */
const NAME_MAX = 60;

/** 交给后端保存的一套方案：`id` 为 null 是还没保存过的新方案。 */
interface SlideshowDraft {
  id: string | null;
  name: string;
  /** 要播放的页面下标，按播放顺序。 */
  pages: number[];
}

/**
 * 编辑区里的内容：`order` 是页面在列表里从上到下的顺序（文档的全部页面），`picked` 是其中勾选的。
 * `id` 指向正在改的那套保存过的方案；null 表示这是一套还没保存的新方案。
 */
interface Editor {
  id: string | null;
  name: string;
  order: number[];
  picked: number[];
}

/** 播放顺序：列表里勾选的页面，从上到下。 */
const deckOf = (editor: Editor) => editor.order.filter((index) => editor.picked.includes(index));

/** 一套保存过的方案装进编辑区：方案里的页面在前（按播放顺序），没进方案的页面排在后面、不勾。 */
function editorOf(plan: SlideshowSummary, pages: readonly PageSummary[]): Editor {
  const rest = pages.map((page) => page.index).filter((index) => !plan.pages.includes(index));
  return { id: plan.id, name: plan.name, order: [...plan.pages, ...rest], picked: [...plan.pages] };
}

/** 一套新方案装进编辑区：按页面顺序全选。 */
function freshEditor(name: string, pages: readonly PageSummary[]): Editor {
  const all = pages.map((page) => page.index);
  return { id: null, name, order: all, picked: [...all] };
}

/** 「有没有没保存的改动」比的是这份快照：改的是哪一套、整理后的名字、播放顺序。 */
const snapshotOf = (editor: Editor) =>
  JSON.stringify([editor.id, editor.name.trim(), deckOf(editor)]);

/**
 * 新方案的默认名「自定义放映 1」「自定义放映 2」……：取第一个没被占用的编号
 * （已有的方案里有同名的就往后数，最多数到「已有的套数 + 1」，总有一个是空的）。
 */
function defaultName(existing: readonly string[], format: (n: number) => string): string {
  for (let n = 1; n <= existing.length + 1; n++) {
    const name = format(n);
    if (!existing.includes(name)) return name;
  }
  return format(existing.length + 1);
}

/** 方案列表一行右侧的小图标按钮（放映 / 重命名 / 删除）。 */
const ROW_BUTTON =
  "flex h-5 w-5 shrink-0 items-center justify-center rounded-sm text-foreground hover:bg-secondary disabled:opacity-40";

/** 方案列表里能点的图标按钮的名字：动作 + 方案名（「放映 汇报」）。 */
const rowName = (action: string, plan: string) => `${action} ${plan}`;

/**
 * 自定义幻灯片：管理当前文档的放映方案，也可以不保存、临时勾选页面直接放映。
 *
 * - 顶部是保存过的方案：点名字装进下面的编辑区，行尾是 放映 / 重命名 / 删除；
 * - 编辑区是名称与页面列表——列表从上到下就是播放顺序（上移 / 下移调整），播放的是勾选的页面；
 * - 「新建」给一套默认名（自定义放映 N）并全选页面；「保存」写库（新方案追加到列表末尾）；
 * - 「开始演示」按编辑区此刻的内容放映，不替用户保存；行尾的「放映」放的是那一套存下来的样子。
 *
 * 改动过还没保存时切到别的方案（或点「新建」）：先把改动存起来再走；存不了（名字是空白、
 * 一页都没选、后端拒收）就把原因摆出来、留在原地，改动不会悄悄丢。
 * 保存与删除失败的原因也留在对话框里，不关。
 */
export function CustomSlideshow({
  pages,
  plans,
  onSave,
  onRemove,
  onStart,
  onClose,
}: {
  pages: PageSummary[];
  /** 当前文档保存过的方案（随场景下发），按保存先后。 */
  plans: SlideshowSummary[];
  /** 保存一套方案，返回保存后的方案列表；失败时抛出，消息可直接展示。 */
  onSave: (plan: SlideshowDraft) => Promise<SlideshowSummary[]>;
  /** 删除一套方案，返回删除后的方案列表；失败时抛出。 */
  onRemove: (id: string) => Promise<SlideshowSummary[]>;
  /** 按这些页面（下标，按顺序）开始演示。 */
  onStart: (pages: number[]) => void;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const listId = useId();
  const nameId = useId();
  const nameRef = useRef<HTMLInputElement>(null);
  const defaultNameOf = (existing: readonly string[]) =>
    defaultName(existing, (n) => t("editor.slideshow.plans.defaultName", { n }));
  // 打开时：有保存过的方案就装进第一套；一套都没有就是新的空白方案（默认名、全选页面）
  const [editor, setEditor] = useState<Editor>(() =>
    plans.length > 0 ? editorOf(plans[0], pages) : freshEditor(defaultNameOf([]), pages),
  );
  /** 上次保存（或装进来）时的样子；与编辑区此刻的样子不同就是有没保存的改动。 */
  const [savedSnapshot, setSavedSnapshot] = useState(() => snapshotOf(editor));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const deck = deckOf(editor);
  const dirty = snapshotOf(editor) !== savedSnapshot;
  const nameOf = new Map(pages.map((page) => [page.index, page.name]));
  const text = (id: string) => t(`editor.slideshow.plans.${id}`);

  /** 跑一件要等后端的事：期间按钮都不可点，出的错留在对话框里。 */
  const run = async (work: () => Promise<void>) => {
    setBusy(true);
    try {
      await work();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  /** 把编辑区的内容存成方案，返回最新的方案列表。名字与页面先在本地验一遍，省一次往返。 */
  const persist = async (): Promise<SlideshowSummary[]> => {
    const name = editor.name.trim();
    if (name === "") throw new Error(text("nameRequired"));
    if (deck.length === 0) throw new Error(text("noPages"));
    return onSave({ id: editor.id, name, pages: deck });
  };

  /** 换成另一套内容，并把它记成「已保存」的样子。 */
  const adopt = (next: Editor) => {
    setEditor(next);
    setSavedSnapshot(snapshotOf(next));
    setError(null);
  };

  /** 离开当前内容之前：有没保存的改动先存起来；存不了就抛出来（调用方留在原地）。 */
  const leave = async () => {
    if (dirty) await persist();
  };

  const save = () =>
    run(async () => {
      const next = await persist();
      // 新方案保存后有了标识：就是列表末尾那一个（后端把新方案追加在末尾）
      adopt({ ...editor, id: editor.id ?? next[next.length - 1]?.id ?? null });
    });

  const load = (plan: SlideshowSummary) =>
    run(async () => {
      if (plan.id === editor.id) return;
      await leave();
      adopt(editorOf(plan, pages));
    });

  const create = () =>
    run(async () => {
      await leave();
      adopt(freshEditor(defaultNameOf(plans.map((plan) => plan.name)), pages));
      nameRef.current?.focus();
      nameRef.current?.select();
    });

  /** 重命名：把这一套装进编辑区（已经在里面就不动），焦点落到名称输入框、文字全选，直接改。 */
  const rename = (plan: SlideshowSummary) =>
    run(async () => {
      if (plan.id !== editor.id) {
        await leave();
        adopt(editorOf(plan, pages));
      }
      setError(null);
      nameRef.current?.focus();
      nameRef.current?.select();
    });

  const removePlan = (plan: SlideshowSummary) =>
    run(async () => {
      const rest = await onRemove(plan.id);
      // 删的正是编辑区里那一套：换成剩下的第一套；一套不剩就是新的空白方案
      if (plan.id === editor.id) {
        adopt(
          rest.length > 0
            ? editorOf(rest[0], pages)
            : freshEditor(defaultNameOf(rest.map((item) => item.name)), pages),
        );
      }
    });

  const toggle = (index: number) => {
    setError(null);
    setEditor((current) => ({
      ...current,
      picked: current.picked.includes(index)
        ? current.picked.filter((value) => value !== index)
        : [...current.picked, index],
    }));
  };
  const move = (index: number, offset: -1 | 1) => {
    setError(null);
    setEditor((current) => {
      const from = current.order.indexOf(index);
      const to = from + offset;
      if (from < 0 || to < 0 || to >= current.order.length) return current;
      const order = [...current.order];
      order.splice(from, 1);
      order.splice(to, 0, index);
      return { ...current, order };
    });
  };
  const pick = (indices: number[]) => {
    setError(null);
    setEditor((current) => ({ ...current, picked: indices }));
  };
  const rowClass =
    "h-5 w-5 rounded-sm border border-border text-xs text-foreground hover:border-primary disabled:opacity-40";

  return (
    <Modal title={t("editor.slideshow.customTitle")} onClose={onClose} className="w-96">
      <div className="flex flex-col">
        {/* 保存过的方案：点名字装进编辑区；行尾 放映 / 重命名 / 删除 */}
        <div className="flex items-center justify-between gap-2 px-4 pt-3">
          <span id={listId} className="text-xs text-muted-foreground">
            {text("listLabel")}
          </span>
          <Button size="sm" variant="outline" disabled={busy} onClick={create}>
            <Icon name="plus" size={14} />
            {text("new")}
          </Button>
        </div>
        <ul
          aria-labelledby={listId}
          className="mx-4 mt-1.5 max-h-28 overflow-y-auto rounded-sm border border-border"
        >
          {plans.length === 0 && (
            <li className="px-2 py-1.5 text-xs text-tertiary">{text("emptyList")}</li>
          )}
          {plans.map((plan) => {
            const current = plan.id === editor.id;
            return (
              <li
                key={plan.id}
                className={cn("flex items-center gap-0.5 pr-1 text-sm", current && "bg-accent")}
              >
                <button
                  type="button"
                  title={plan.name}
                  aria-current={current ? "true" : undefined}
                  disabled={busy}
                  onClick={() => void load(plan)}
                  className="min-w-0 flex-1 truncate rounded-sm px-2 py-1 text-left text-foreground hover:bg-secondary"
                >
                  {plan.name}
                </button>
                <button
                  type="button"
                  aria-label={rowName(text("play"), plan.name)}
                  title={text("play")}
                  disabled={plan.pages.length === 0 || busy}
                  onClick={() => onStart(plan.pages)}
                  className={ROW_BUTTON}
                >
                  <Icon name="slideshow" size={14} />
                </button>
                <button
                  type="button"
                  aria-label={rowName(text("rename"), plan.name)}
                  title={text("rename")}
                  disabled={busy}
                  onClick={() => void rename(plan)}
                  className={ROW_BUTTON}
                >
                  <Icon name="pencil" size={14} />
                </button>
                <button
                  type="button"
                  aria-label={rowName(text("delete"), plan.name)}
                  title={text("delete")}
                  disabled={busy}
                  onClick={() => void removePlan(plan)}
                  className={ROW_BUTTON}
                >
                  <Icon name="trash" size={14} />
                </button>
              </li>
            );
          })}
        </ul>
        {/* 编辑区：名称 + 页面（列表从上到下就是播放顺序，播放的是勾选的页面） */}
        <div className="flex items-center gap-2 px-4 pt-3">
          <label htmlFor={nameId} className="shrink-0 text-xs text-muted-foreground">
            {text("name")}
          </label>
          <input
            ref={nameRef}
            id={nameId}
            value={editor.name}
            maxLength={NAME_MAX}
            aria-invalid={error !== null}
            onChange={(event) => {
              setError(null);
              setEditor((current) => ({ ...current, name: event.target.value }));
            }}
            onKeyDown={(event) => {
              // 名称框里按回车 = 保存
              if (event.key !== "Enter" || !dirty || busy) return;
              event.preventDefault();
              void save();
            }}
            className="h-7 min-w-0 flex-1 rounded-sm border border-border bg-background px-2 text-sm text-foreground outline-none focus:border-primary"
          />
        </div>
        <p className="px-4 pt-2 text-xs text-tertiary">{t("editor.slideshow.customHint")}</p>
        <div className="flex items-center justify-end gap-3 px-4 pt-1 text-xs">
          <button
            type="button"
            className="text-primary hover:underline"
            onClick={() => pick(pages.map((page) => page.index))}
          >
            {t("editor.slideshow.selectAll")}
          </button>
          <button type="button" className="text-primary hover:underline" onClick={() => pick([])}>
            {t("editor.slideshow.selectNone")}
          </button>
        </div>
        <ul className="flex max-h-56 flex-col gap-1 overflow-y-auto px-4 py-2">
          {editor.order.map((index, position) => {
            const name = nameOf.get(index) ?? String(index);
            return (
              <li key={index} className="flex items-center gap-2 text-sm text-foreground">
                <label className="flex min-w-0 flex-1 cursor-pointer items-center gap-2">
                  <input
                    type="checkbox"
                    checked={editor.picked.includes(index)}
                    onChange={() => toggle(index)}
                  />
                  <span className="truncate">{name}</span>
                </label>
                <button
                  type="button"
                  aria-label={`${t("editor.slideshow.moveUp")} ${name}`}
                  title={t("editor.slideshow.moveUp")}
                  disabled={position === 0}
                  onClick={() => move(index, -1)}
                  className={rowClass}
                >
                  <Icon name="caretUp" size={12} />
                </button>
                <button
                  type="button"
                  aria-label={`${t("editor.slideshow.moveDown")} ${name}`}
                  title={t("editor.slideshow.moveDown")}
                  disabled={position === editor.order.length - 1}
                  onClick={() => move(index, 1)}
                  className={rowClass}
                >
                  <Icon name="caretDown" size={12} />
                </button>
              </li>
            );
          })}
        </ul>
        {error && (
          <p role="alert" className="px-4 pb-1 text-xs text-destructive">
            {error}
          </p>
        )}
        <div className="flex justify-end gap-2 border-t border-border px-4 py-3">
          <Button size="lg" variant="outline" onClick={onClose}>
            {t("editor.slideshow.cancel")}
          </Button>
          <Button size="lg" variant="outline" disabled={!dirty || busy} onClick={save}>
            {text("save")}
          </Button>
          <Button size="lg" disabled={deck.length === 0 || busy} onClick={() => onStart(deck)}>
            {t("editor.slideshow.start")}
          </Button>
        </div>
      </div>
    </Modal>
  );
}
