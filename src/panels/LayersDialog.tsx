import { Circle, CircleDot, Pin, Printer } from "lucide-react";
import {
  useEffect,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactNode,
} from "react";
import { createPortal } from "react-dom";
import { useTranslation } from "react-i18next";

import { Icon } from "@/components/icons/Icon";
import { Button } from "@/components/ui/button";
import { Modal, ModelessDialog } from "@/components/ui/Modal";
import { useEditorActions, type LayerAction } from "@/lib/editorActions";
import type { LayerSummary } from "@/lib/types/bindings/LayerSummary";
import { canMoveToLayer } from "@/lib/selectionCaps";
import { cn } from "@/lib/utils";

/** 图层名字最长这么多字符。 */
const NAME_MAX = 60;
/** 名字的第一次鼠标点击留出双击改名时间。独立的当前层按钮与键盘激活仍即时响应。 */
const NAME_CLICK_MS = 320;

/** 场景里一个图层都没有时的默认层行（引擎总会先下发默认层，这里只是兜底）。 */
const DEFAULT_LAYER: LayerSummary = {
  id: null,
  name: "",
  visible: true,
  locked: false,
  active: true,
  view_hidden: false,
};

/** 行里的小图标按钮（显示 / 锁定 / 移到这一层 / 上移 / 下移）。 */
const ICON_BUTTON =
  "flex h-6 w-6 shrink-0 items-center justify-center rounded-sm text-foreground hover:bg-secondary hover:text-primary disabled:text-disabled disabled:hover:bg-transparent";

/** 禁用的按钮把提示挂在外层（禁用按钮自己的 `title` 在 WebKit 里不一定显示）。 */
function Hinted({ hint, children }: { hint: string | undefined; children: ReactNode }) {
  return (
    <span title={hint} className="flex shrink-0">
      {children}
    </span>
  );
}

export interface LayersDialogProps {
  /** 关掉对话框（关闭按钮，或焦点在对话框里时按 Esc）。 */
  onClose: () => void;
  /** 位置与尺寸（相对于最近的定位祖先）。 */
  className?: string;
  popup?: boolean;
  /** 只读查看：图层的写操作（新建 / 删除 / 改名 / 显隐 / 锁定 / 当前层 / 排序 / 打印 / 移到这一层）
   *  全部禁用；「仅本视图」是会话状态，照常可用。 */
  readOnly?: boolean;
}

/**
 * 「图层」对话框（非模态，视图选项卡的「图层」打开）：开着的时候画布照常可用，选元素、拖动、
 * 撤销都不受影响。列表自上而下是从前到后——最上面的一层盖住其余的，默认层永远在最下面。
 * 每行：显示 / 锁定两个开关、名字（单击设为当前层，双击改名）、「把选中的元素移到这一层」、
 * 上移 / 下移；顶部是新建 / 删除（删的是当前层）。默认层删不掉、改不了名、挪不动。
 * 图层本身全在引擎里：这里只发 `LayerAction`，成功后场景由编辑器换新；失败的原因留在对话框里。
 */
export function LayersDialog({ onClose, className, popup = false, readOnly = false }: LayersDialogProps) {
  const [pinned, setPinned] = useState(false);
  const [removing, setRemoving] = useState<LayerSummary | null>(null);
  const toolbar = useRef<HTMLDivElement>(null);
  const renameInput = useRef<HTMLInputElement>(null);
  const composing = useRef(false);
  useEffect(() => {
    if (!popup || removing) return;
    const host = toolbar.current?.closest("[data-layer-popup]");
    const trigger = host?.querySelector<HTMLButtonElement>("button[aria-haspopup]");
    const outside = (event: PointerEvent) => {
      if (!pinned && event.target instanceof Node && !host?.contains(event.target)) {
        // 捕获阶段直接卸载浮窗会跳过失焦提交。先让输入框按正常路径收尾。
        renameInput.current?.blur();
        onClose();
      }
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.isComposing || event.defaultPrevented) return;
      if (
        event.target instanceof Element &&
        event.target.closest('input,textarea,[role="menu"],[aria-modal="true"]')
      )
        return;
      if (pinned && event.target instanceof Node && !host?.contains(event.target)) return;
      event.stopPropagation();
      event.preventDefault();
      onClose();
      trigger?.focus({ preventScroll: true });
    };
    document.addEventListener("pointerdown", outside, true);
    document.addEventListener("keydown", escape, true);
    return () => {
      document.removeEventListener("pointerdown", outside, true);
      document.removeEventListener("keydown", escape, true);
    };
  }, [popup, pinned, onClose, removing]);
  const { t } = useTranslation();
  const { scene, layers, currentLayer, layerAction } = useEditorActions();
  /** 对话框里的一句话提示：操作被引擎拒收的原因（红色），或点了一下点不动的东西的说明。 */
  const [message, setMessage] = useState<{ text: string; error: boolean } | null>(null);
  /** 正在改名的图层；null 表示没有在改名。 */
  const [editing, setEditing] = useState<string | null>(null);
  const [draft, setDraft] = useState("");
  /** 这一轮改名已经收尾（提交或取消）：输入框被替掉时再来的失焦不算数。 */
  const renameDone = useRef(true);

  const selected = scene?.selection?.ids ?? [];
  const hasSelection = selected.length > 0;
  const lockedLayers = scene?.selection?.locked_layers;
  const lockButton = useRef<HTMLButtonElement>(null);
  // 只在打开面板时定位，随后用户改选或滚动时不抢焦点。
  useEffect(() => {
    if (popup) return;
    lockButton.current?.scrollIntoView?.({ block: "nearest" });
    lockButton.current?.focus({ preventScroll: true });
  }, [popup]);
  /** 自上而下 = 从前到后：引擎给的顺序是自下而上（默认层在前）。 */
  const rows = layers.length > 0 ? [...layers].reverse() : [DEFAULT_LAYER];
  const nameOf = (layer: LayerSummary) => (layer.id === null ? t("layer.defaultName") : layer.name);
  const activeRow = rows.find((layer) => layer.active);
  const activeName = activeRow ? nameOf(activeRow) : t("layer.defaultName");

  const act = async (action: LayerAction) => {
    // 只读查看：只有「仅本视图」是会话状态照常发，其余写操作一律不发（控件已经禁用，这里是最后一道）
    if (readOnly && !(action.kind === "set" && "view_only" in action)) return;
    setMessage(null);
    try {
      await layerAction(action);
    } catch (err) {
      setMessage({ text: err instanceof Error ? err.message : String(err), error: true });
    }
  };

  /** 点名字：把这一层设为当前层。已经是当前层、或这一层藏着 / 锁着时不出请求。只读查看不改当前层。 */
  const activate = (layer: LayerSummary) => {
    if (readOnly || layer.active) return;
    if (!layer.visible || layer.locked) {
      setMessage({ text: t("layer.notUsable"), error: false });
      return;
    }
    void act({ kind: "set", id: layer.id, active: true });
  };
  const pageId = scene?.page?.id;
  const focusName = useRef<string | null>(null);
  const pendingName = useRef<{
    button: HTMLButtonElement;
    finish: (apply: boolean) => void;
  } | null>(null);
  useEffect(() => {
    if (!pageId) return;
    // 单击后直接去画布落图，必须先切层。第二次按在同一名字上则等待双击事件。
    const flush = (event: PointerEvent) => {
      const pending = pendingName.current;
      if (pending) pending.finish(event.target !== pending.button);
    };
    const beforeKey = (event: KeyboardEvent) => {
      if (event.key !== "F2" && event.key !== "Escape") pendingName.current?.finish(true);
    };
    window.addEventListener("keydown", beforeKey, true);
    window.addEventListener("pointerdown", flush, true);
    return () => {
      window.removeEventListener("keydown", beforeKey, true);
      window.removeEventListener("pointerdown", flush, true);
      pendingName.current?.finish(false);
    };
  }, [pageId]);
  const clickName = (layer: LayerSummary, button: HTMLButtonElement, detail: number) => {
    pendingName.current?.finish(false);
    if (readOnly || !pageId || detail === 0 || layer.id === null || layer.active) {
      activate(layer);
      return;
    }
    if (detail > 1) return;
    const finish = (apply: boolean) => {
      window.clearTimeout(timer);
      pendingName.current = null;
      if (apply) activate(layer);
    };
    const timer = window.setTimeout(() => finish(true), NAME_CLICK_MS);
    pendingName.current = { button, finish };
  };
  const startRename = (layer: LayerSummary) => {
    pendingName.current?.finish(false);
    if (readOnly || layer.id === null) return;
    renameDone.current = false;
    composing.current = false;
    setDraft(layer.name);
    setEditing(layer.id);
    setMessage(null);
  };
  const cancelRename = () => {
    renameDone.current = true;
    setEditing(null);
  };
  const commitRename = async () => {
    if (editing === null || renameDone.current) return;
    renameDone.current = true;
    const id = editing;
    const name = draft.trim();
    setEditing(null);
    // 没改、或清空了：保持原名
    if (name === "" || layers.find((layer) => layer.id === id)?.name === name) return;
    await act({ kind: "rename", id, name });
  };
  const onRenameKeyDown = (event: ReactKeyboardEvent<HTMLInputElement>) => {
    // 回车提交、Esc 取消：都不往外传（编辑器有自己的回车 / Esc）
    if (event.key !== "Enter" && event.key !== "Escape") return;
    event.preventDefault();
    event.stopPropagation();
    focusName.current = editing;
    if (event.key === "Enter") void commitRename();
    else cancelRename();
  };

  const panel = (
    <ModelessDialog title={t("layer.title")} onClose={onClose} className={className}>
      <div ref={toolbar} className="flex items-center gap-1 border-b border-border px-3 py-2">
        <Button size="sm" variant="outline" disabled={readOnly} onClick={() => void act({ kind: "add" })}>
          <Icon name="plus" size={16} />
          {t("layer.add")}
        </Button>
        {/* 非空层先选择内容的去向，默认层不可删除 */}
        <Hinted
          hint={currentLayer === null ? t("layer.cannotRemoveDefault") : t("layer.removeHint")}
        >
          <Button
            size="sm"
            variant="outline"
            disabled={currentLayer === null || readOnly}
            onClick={(event) => {
              const source = layers.find((layer) => layer.id === currentLayer);
              if (!source || source.id === null) return;
              if (source.count) {
                event.currentTarget.focus({ preventScroll: true });
                setMessage(null);
                setRemoving(source);
              } else void act({ kind: "remove", id: currentLayer });
            }}
          >
            <Icon name="trash" size={16} />
            {t("layer.remove")}
          </Button>
        </Hinted>
        {popup && (
          <Button
            size="icon"
            variant="ghost"
            className="ml-auto shrink-0 aria-pressed:bg-accent aria-pressed:text-primary"
            title={t("layer.pinPanel")}
            aria-label={t("layer.pinPanel")}
            aria-pressed={pinned}
            onClick={() => setPinned((value) => !value)}
          >
            <Pin aria-hidden size={16} fill={pinned ? "currentColor" : "none"} />
          </Button>
        )}
      </div>
      <ul aria-label={t("layer.listLabel")} className="flex max-h-72 flex-col overflow-y-auto p-1">
        {rows.map((layer, row) => {
          const name = nameOf(layer);
          const isDefault = layer.id === null;
          const usable = layer.visible && !layer.locked;
          // 只读查看：选择集还在也不给移（`canMoveToLayer` 同样看场景的只读标志，这里再按 prop 拦一道）
          const canMove = !readOnly && canMoveToLayer(scene, layer);
          const blocksSelection = layer.locked && lockedLayers?.includes(layer.id);
          // 最前面的一层不能再上移；紧挨默认层的一层不能再下移
          const top = row === 0;
          const bottom = row === rows.length - 2;
          return (
            <li
              key={layer.id ?? "default"}
              aria-label={name}
              data-locked-selection={blocksSelection || undefined}
              className={cn(
                "flex shrink-0 flex-col gap-1 rounded-md p-1",
                layer.active && "bg-accent",
                blocksSelection && "bg-accent ring-1 ring-inset ring-primary",
              )}
            >
              <div className="flex items-center gap-1">
                {/* 默认层永远不进改名态：`editing` 初值与它的 `id` 同为 null，必须一并挡住，
                  不然打开对话框时默认层那行露出来的是一个空输入框 */}
                {layer.id !== null && editing === layer.id ? (
                  <input
                    autoFocus
                    ref={renameInput}
                    aria-label={t("layer.renameLabel")}
                    value={draft}
                    maxLength={NAME_MAX}
                    onChange={(event) => setDraft(event.target.value)}
                    onFocus={(event) => event.currentTarget.select()}
                    onCompositionStart={() => {
                      composing.current = true;
                    }}
                    onCompositionEnd={() => {
                      composing.current = false;
                    }}
                    onBlur={() => {
                      if (composing.current) cancelRename();
                      else void commitRename();
                    }}
                    onKeyDown={onRenameKeyDown}
                    className="h-6 min-w-0 flex-1 rounded-sm border border-primary bg-background px-1 text-xs text-foreground outline-none"
                  />
                ) : (
                  <button
                    type="button"
                    title={t("layer.nameHint")}
                    aria-current={layer.active ? "true" : undefined}
                    ref={(button) => {
                      if (button && layer.id !== null && focusName.current === layer.id) {
                        focusName.current = null;
                        button.focus({ preventScroll: true });
                      }
                    }}
                    onClick={(event) => clickName(layer, event.currentTarget, event.detail)}
                    onDoubleClick={() => startRename(layer)}
                    onKeyDown={(event) => {
                      // 键盘也能改名：焦点在名字上按 F2
                      if (event.key === "F2" && !isDefault) {
                        event.preventDefault();
                        event.stopPropagation();
                        startRename(layer);
                      }
                    }}
                    disabled={readOnly}
                    className={cn(
                      "h-6 w-full truncate rounded-sm px-1 text-left text-xs select-none hover:bg-secondary",
                      layer.active ? "font-medium text-primary" : "text-foreground",
                    )}
                  >
                    {name}
                  </button>
                )}
                <Hinted
                  hint={
                    !hasSelection
                      ? t("layer.noSelection")
                      : !usable
                        ? t("layer.moveBlocked")
                        : !canMove
                          ? t("layer.noMove")
                          : undefined
                  }
                >
                  <button
                    type="button"
                    title={t("layer.moveHere", { name })}
                    aria-label={t("layer.moveHere", { name })}
                    disabled={!canMove}
                    onClick={() => void act({ kind: "move_elements", layer: layer.id })}
                    className={ICON_BUTTON}
                  >
                    <Icon name="intoLayer" size={16} />
                  </button>
                </Hinted>
                <Hinted hint={isDefault ? t("layer.defaultFixed") : undefined}>
                  <button
                    type="button"
                    title={t("layer.moveUp", { name })}
                    aria-label={t("layer.moveUp", { name })}
                    disabled={readOnly || isDefault || top}
                    onClick={() => {
                      if (layer.id !== null)
                        void act({ kind: "reorder", id: layer.id, order: "up" });
                    }}
                    className={ICON_BUTTON}
                  >
                    <Icon name="caretUp" size={16} />
                  </button>
                </Hinted>
                <Hinted hint={isDefault ? t("layer.defaultFixed") : undefined}>
                  <button
                    type="button"
                    title={t("layer.moveDown", { name })}
                    aria-label={t("layer.moveDown", { name })}
                    disabled={readOnly || isDefault || bottom}
                    onClick={() => {
                      if (layer.id !== null)
                        void act({ kind: "reorder", id: layer.id, order: "down" });
                    }}
                    className={ICON_BUTTON}
                  >
                    <Icon name="caretDown" size={16} />
                  </button>
                </Hinted>
              </div>
              <div className="flex items-center gap-2 px-1">
                <span className="mr-auto truncate text-xs text-muted-foreground">
                  {layer.count !== undefined && t("layer.count", { count: layer.count })}
                </span>
                <button
                  type="button"
                  title={layer.visible ? t("layer.hide", { name }) : t("layer.show", { name })}
                  aria-label={layer.visible ? t("layer.hide", { name }) : t("layer.show", { name })}
                  aria-pressed={layer.visible}
                  disabled={readOnly}
                  onClick={() => void act({ kind: "set", id: layer.id, visible: !layer.visible })}
                  className={ICON_BUTTON}
                >
                  <Icon name={layer.visible ? "eye" : "eyeOff"} size={16} />
                </button>
                <button
                  type="button"
                  title={t("layer.viewOnlyHint")}
                  aria-label={t("layer.viewOnly")}
                  aria-pressed={layer.view_hidden}
                  onClick={() =>
                    void act({ kind: "set", id: layer.id, view_only: !layer.view_hidden })
                  }
                  className={cn(ICON_BUTTON, layer.view_hidden && "text-primary")}
                >
                  <Icon name="viewOnly" size={16} />
                </button>
                <button
                  type="button"
                  ref={
                    blocksSelection && lockedLayers?.at(-1) === layer.id ? lockButton : undefined
                  }
                  title={layer.locked ? t("layer.unlock", { name }) : t("layer.lock", { name })}
                  aria-label={
                    layer.locked ? t("layer.unlock", { name }) : t("layer.lock", { name })
                  }
                  aria-pressed={layer.locked}
                  disabled={readOnly}
                  onClick={() => void act({ kind: "set", id: layer.id, locked: !layer.locked })}
                  className={ICON_BUTTON}
                >
                  <Icon name={layer.locked ? "lock" : "unlock"} size={16} />
                </button>
                <button
                  type="button"
                  aria-label={t("layer.activate", { name })}
                  title={t("layer.activate", { name })}
                  aria-pressed={layer.active}
                  disabled={readOnly || !layer.visible || layer.locked}
                  className={cn(ICON_BUTTON, layer.active && "text-primary")}
                  onClick={() => activate(layer)}
                >
                  {layer.active ? <CircleDot size={16} /> : <Circle size={16} />}
                </button>
                <button
                  type="button"
                  title={t("layer.printLayer", { name })}
                  aria-label={t("layer.printLayer", { name })}
                  aria-pressed={layer.printable !== false}
                  disabled={readOnly}
                  className={cn(
                    ICON_BUTTON,
                    "relative",
                    layer.printable === false && "text-tertiary",
                  )}
                  onClick={() =>
                    void act({ kind: "set", id: layer.id, printable: layer.printable === false })
                  }
                >
                  <Printer aria-hidden size={16} />
                  {layer.printable === false && (
                    <span aria-hidden className="absolute h-0.5 w-5 -rotate-45 bg-current" />
                  )}
                </button>
              </div>
            </li>
          );
        })}
      </ul>
      {message && (
        <p
          role={message.error ? "alert" : "status"}
          className={cn(
            "border-t border-border px-3 py-1.5 text-xs",
            message.error ? "text-destructive" : "text-muted-foreground",
          )}
        >
          {message.text}
        </p>
      )}
      <p className="border-t border-border px-3 py-1.5 text-xs text-muted-foreground">
        {t("layer.current", { name: activeName })}
      </p>
    </ModelessDialog>
  );
  return (
    <>
      {panel}
      {removing &&
        currentLayer === removing.id &&
        createPortal(
          <RemoveLayerDialog source={removing} layers={layers} onClose={() => setRemoving(null)} />,
          document.body,
        )}
    </>
  );
}

/** 与图层浮窗同级，避免 Esc 关闭两层、底栏的定位和裁切影响遮罩。 */
function RemoveLayerDialog({
  source,
  layers,
  onClose,
}: {
  source: LayerSummary;
  layers: LayerSummary[];
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const { layerAction } = useEditorActions();
  const targets = layers.filter((l) => l.id !== source.id && l.visible && !l.locked);
  const [target, setTarget] = useState(targets[0]?.id ?? "");
  const [discard, setDiscard] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState(false);
  const count = source.count;
  const available = targets.some((l) => (l.id ?? "") === target);
  const disabled = pending || (discard ? !count : !available);
  const submit = async () => {
    if (disabled) return;
    setPending(true);
    setError(false);
    try {
      await layerAction({
        kind: "remove",
        id: source.id,
        ...(discard ? { delete_count: count } : target ? { destination: target } : {}),
      });
      onClose();
    } catch {
      setError(true);
      setPending(false);
    }
  };
  return (
    <Modal
      title={t("layer.remove")}
      onClose={() => {
        if (!pending) onClose();
      }}
      className="mx-4 w-96 min-w-0 text-sm text-foreground"
    >
      <div className="flex flex-col gap-3 px-5 py-4">
        <p className="break-words font-medium">
          {t("layer.removeSummary", { name: source.name, count })}
        </p>
        <label className="flex items-center gap-2">
          <input
            type="radio"
            name="layer-removal"
            checked={!discard}
            disabled={pending}
            onChange={() => setDiscard(false)}
            className="accent-primary"
          />
          {t("layer.transfer")}
        </label>
        {targets.length ? (
          <select
            aria-label={t("layer.destination")}
            value={target}
            disabled={discard || pending}
            onChange={(e) => setTarget(e.currentTarget.value)}
            className="ml-5 h-8 min-w-0 truncate rounded-md border border-border bg-background px-2 text-sm disabled:opacity-50"
          >
            {targets.map((l) => (
              <option key={l.id ?? ""} value={l.id ?? ""}>
                {l.id === null ? t("layer.defaultName") : l.name}
              </option>
            ))}
          </select>
        ) : (
          <p className="ml-5 text-xs text-muted-foreground">{t("layer.noTarget")}</p>
        )}
        <label className="flex items-center gap-2">
          <input
            type="radio"
            name="layer-removal"
            checked={discard}
            disabled={pending || !count}
            onChange={() => setDiscard(true)}
            className="accent-destructive"
          />
          {t("layer.discard")}
        </label>
        {error && (
          <p role="alert" className="text-xs text-destructive">
            {t("layer.removeFailed")}
          </p>
        )}
      </div>
      <div className="flex flex-wrap justify-end gap-2 border-t border-border px-5 py-3">
        <Button variant="outline" disabled={pending} onClick={onClose}>
          {t("common.cancel")}
        </Button>
        <Button
          variant={discard ? "destructive" : "default"}
          disabled={disabled}
          onClick={() => void submit()}
        >
          {discard ? t("layer.confirmDiscard", { count }) : t("layer.confirmTransfer")}
        </Button>
      </div>
    </Modal>
  );
}
