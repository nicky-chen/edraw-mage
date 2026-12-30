import { useLayoutEffect, useRef, useState, type KeyboardEvent } from "react";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { isTauri } from "@tauri-apps/api/core";
import { isWindowsDesktop } from "@/lib/desktop";
import { WindowControls } from "./WindowControls";
import { project } from "@/lib/ipc";
import { ContextMenu } from "@/components/ui/ContextMenu";
import { buildDocMenu, type TabCommands } from "./docMenu";
import { useTranslation } from "react-i18next";

import { Icon } from "@/components/icons/Icon";
import type { DocumentMeta } from "@/lib/types/bindings/DocumentMeta";
import { cn } from "@/lib/utils";
import mark from "@/mark.png";

export interface TitleBarProps {
  /** 标签条上的文档：开着的那几个，按打开先后（只要标识与标题）。 */
  docs: Array<Pick<DocumentMeta, "id" | "title">>;
  /** 当前所在的文档（它的标签高亮）；停在首页、或新建文档的场景还没到时为 null。 */
  currentId: string | null;
  /** 当前停在首页（首页标签高亮）。 */
  homeActive: boolean;
  /** 点首页标签：回首页（文档都还开着）。 */
  onShowHome: () => void;
  /** 点一个文档标签：切到它（引擎里它已经是当前文档时直接回编辑器）。 */
  onShowDoc: (id: string) => void;
  /** 点标签上的关闭：收起这个标签。 */
  onCloseDoc: (id: string) => void;
  onNewDoc: () => void;
  /** 把一个文档标签拖到另一个的位置（标签顺序只在本次运行有效，不碰库里的文档顺序）。 */
  onMoveDoc?: (fromId: string, toId: string) => void;
  /** 应用版本提示（来自后端），拿不到时为 undefined。 */
  versionTip?: string;
  /** 有新版本已下载待安装：标题栏亮一个标记（点开「关于」）；没有或已点「稍后」时为空。 */
  updateVersion?: string | null;
  /** 点应用标识或新版本标记：打开「关于」对话框。 */
  onAbout?: () => void;
  commands?: TabCommands;
}

/** 标签的外形（DESIGN.md 第六节）：高 32、贴着标题栏底边、上圆角 8。 */
const TAB_SHAPE = "flex h-8 items-center gap-1.5 rounded-t-lg text-menu";

/** 当前所在的标签与快捷访问栏连为一体；其余透明，悬停加一层半透明白底。 */
const tabTone = (active: boolean) =>
  active
    ? "bg-secondary font-medium text-foreground"
    : "text-foreground hover:bg-background/60 hover:text-primary";

/** 标签上键盘看得见的那一圈（画在标签里面，不压到下方的快捷访问栏）。 */
const TAB_FOCUS =
  "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring";

/**
 * 标签本身是可聚焦的 div（里面还要放关闭按钮，不能整体做成按钮）：回车 / 空格等于点一下。
 * 按键落在里面的关闭按钮上时归按钮自己。
 */
function activateTab(event: KeyboardEvent<HTMLDivElement>) {
  if (event.target !== event.currentTarget) return;
  if (event.key !== "Enter" && event.key !== " ") return;
  event.preventDefault();
  event.currentTarget.click();
}

/**
 * 标题栏（36pt）：左侧给系统窗口按钮留位，其后是应用标识与文档标签条。
 * 标签条 = 首页标签 + 开着的文档标签（图标 + 标题 + 关闭）+「+」。标签多到放不下时一起收缩
 * （标题先让位），「+」永远可见；标签后面的空白处仍是窗口拖拽区。
 * macOS 上用 Tauri 的 Overlay 标题栏把系统按钮叠在这一条上。
 */
export function TitleBar({
  docs,
  currentId,
  homeActive,
  onShowHome,
  onShowDoc,
  onCloseDoc,
  onNewDoc,
  onMoveDoc,
  versionTip,
  updateVersion,
  onAbout,
  commands,
}: TitleBarProps) {
  const { t } = useTranslation();
  const strip = useRef<HTMLDivElement>(null);
  const [scroll, setScroll] = useState({ left: false, right: false });
  const [menu, setMenu] = useState<{ id: string; x: number; y: number; path?: string }>();
  const [editing, setEditing] = useState<string>();
  const overflow = scroll.left || scroll.right;
  const tabCount = docs.length;
  const focusIndex = docs.findIndex((d) => d.id === (editing ?? (homeActive ? null : currentId)));
  useLayoutEffect(() => {
    const node = strip.current;
    if (!node) return;
    function measure() {
      if (!node) return;
      const remaining = node.scrollWidth - node.clientWidth;
      const available = tabCount > 1 && remaining > (overflow ? 48 : 0);
      const left = available && node.scrollLeft > 0;
      const right = available && remaining - node.scrollLeft > 0.5;
      setScroll((old) => (old.left === left && old.right === right ? old : { left, right }));
    }
    const reveal = () => {
      const target = node.children.item(focusIndex);
      if (target) {
        const box = target.getBoundingClientRect(),
          view = node.getBoundingClientRect();
        if (box.right > view.right) node.scrollLeft += box.right - view.right;
        else if (box.left < view.left) node.scrollLeft -= view.left - box.left;
      }
      measure();
    };
    reveal();
    const resize = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(reveal);
    resize?.observe(node);
    node.addEventListener("scroll", measure);
    return () => {
      resize?.disconnect();
      node.removeEventListener("scroll", measure);
    };
  }, [focusIndex, overflow, tabCount]);
  function showMenu(id: string, x: number, y: number) {
    const anchor = { id, x, y };
    setMenu(anchor);
    if (isTauri())
      void project({ kind: "location", id }).then(
        (reply) => {
          if (reply.kind === "local_path" && reply.path)
            setMenu((prev) =>
              prev === anchor ? { ...anchor, path: reply.path ?? undefined } : prev,
            );
        },
        () => {},
      );
  }
  return (
    <header
      data-window-title={isTauri() ? "desktop" : "web"}
      data-tauri-drag-region=""
      className="flex h-chrome-title shrink-0 items-end bg-chrome-title"
    >
      {isWindowsDesktop() ? (
        <WindowControls />
      ) : (
        <div data-tauri-drag-region="" className="w-traffic-lights shrink-0 self-stretch" />
      )}
      <div data-tauri-drag-region="" className="flex h-full shrink-0 items-center pr-4">
        {/* 标识本身不带拖拽属性：按下去就是点击（打开「关于」，里面有检查更新），拖窗口用它周围的空白。
            提示里带上「关于」：光有版本号看不出这里点得动。 */}
        <button
          type="button"
          data-title-brand=""
          title={versionTip ? `${t("about.title")} · ${versionTip}` : t("about.title")}
          aria-label={t("about.title")}
          onClick={onAbout}
          className="flex h-full items-center gap-1.5 rounded-md px-1 hover:bg-background/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          <img src={mark} width={24} height={24} alt="" draggable={false} />
          <span className="hidden text-sm font-semibold text-foreground sm:inline">
            {t("app.name")}
          </span>
        </button>
        {updateVersion ? (
          <button
            type="button"
            data-update-badge=""
            onClick={onAbout}
            title={t("about.badge", { version: updateVersion })}
            className="ml-1 flex h-5 shrink-0 items-center rounded-full bg-primary/15 px-2 text-xs font-medium text-primary hover:bg-primary/25 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            {t("about.badge", { version: updateVersion })}
          </button>
        ) : null}
      </div>

      <div
        data-document-tabs=""
        data-tauri-drag-region=""
        className="flex min-w-0 flex-1 items-end overflow-hidden"
      >
        <div role="tablist" aria-label={t("doc.tabs")} className="flex min-w-0 items-end">
          <div
            role="tab"
            aria-selected={homeActive}
            tabIndex={0}
            onClick={onShowHome}
            onKeyDown={activateTab}
            className={cn(TAB_SHAPE, "shrink-0 px-3", tabTone(homeActive), TAB_FOCUS)}
          >
            <Icon name="home" size={14} />
            {t("doc.home")}
          </div>
          {overflow && (
            <button
              type="button"
              className="mb-1 flex h-6 w-6 shrink-0 items-center justify-center rounded-sm hover:bg-background/60 disabled:text-disabled"
              aria-label={t("tabMenu.scrollLeft")}
              disabled={!scroll.left}
              onClick={() => strip.current?.scrollBy({ left: -160 })}
            >
              <ChevronLeft size={15} />
            </button>
          )}
          <div
            ref={strip}
            data-doc-strip=""
            className="flex min-w-0 items-end overflow-hidden"
            onWheel={(e) => {
              if (overflow && !e.ctrlKey && !e.metaKey)
                e.currentTarget.scrollLeft += e.deltaX || e.deltaY;
            }}
          >
            {docs.map((doc) => {
              // 停在首页时高亮的只有首页标签：引擎里的当前文档还开着，但没被选中
              const active = !homeActive && doc.id === currentId;
              return (
                <div
                  key={doc.id}
                  role="tab"
                  aria-selected={active}
                  // 名称就取标题：里面的关闭按钮带着自己的可读名称，不要拼进标签的名字
                  aria-label={doc.title}
                  data-doc-id={doc.id}
                  tabIndex={0}
                  title={doc.title}
                  draggable={editing !== doc.id}
                  onDragStart={(event) => {
                    event.dataTransfer.setData("text/x-edraw-doc", doc.id);
                    event.dataTransfer.effectAllowed = "move";
                  }}
                  onDragOver={(event) => {
                    if (event.dataTransfer.types.includes("text/x-edraw-doc")) {
                      event.preventDefault();
                      event.dataTransfer.dropEffect = "move";
                    }
                  }}
                  onDrop={(event) => {
                    const from = event.dataTransfer.getData("text/x-edraw-doc");
                    if (!from || from === doc.id) return;
                    event.preventDefault();
                    onMoveDoc?.(from, doc.id);
                  }}
                  onContextMenu={(event) => {
                    if (!commands || editing === doc.id) return;
                    event.preventDefault();
                    showMenu(doc.id, event.clientX, event.clientY);
                  }}
                  onClick={() => onShowDoc(doc.id)}
                  onKeyDown={activateTab}
                  className={cn(
                    TAB_SHAPE,
                    "group min-w-28 max-w-64 pl-3 pr-1.5",
                    tabTone(active),
                    TAB_FOCUS,
                  )}
                >
                  <Icon name="doc" size={18} />
                  {editing === doc.id ? (
                    <input
                      autoFocus
                      aria-label={t("project.rename")}
                      defaultValue={doc.title}
                      maxLength={100}
                      className="min-w-0 flex-1 rounded-sm border border-primary bg-background px-1 text-xs text-foreground outline-none"
                      onFocus={(e) => e.target.select()}
                      onClick={(e) => e.stopPropagation()}
                      onBlur={(e) => {
                        setEditing(undefined);
                        const title = e.target.value.trim();
                        if (title && title !== doc.title && e.target.dataset.cancel !== "1")
                          commands?.run("rename", { ...doc, title });
                      }}
                      onKeyDown={(e) => {
                        e.stopPropagation();
                        if (e.nativeEvent.isComposing) return;
                        if (e.key === "Escape") e.currentTarget.dataset.cancel = "1";
                        if (e.key === "Enter" || e.key === "Escape") {
                          e.preventDefault();
                          e.currentTarget.blur();
                        }
                      }}
                    />
                  ) : (
                    <span className="min-w-0 truncate" aria-hidden="true">
                      {doc.title}
                    </span>
                  )}
                  {/* 关闭：悬停、键盘聚焦到这个标签或它自己、当前标签时出现 */}
                  <button
                    type="button"
                    aria-label={t("doc.closeTab", { title: doc.title })}
                    title={t("doc.closeTab", { title: doc.title })}
                    onClick={(event) => {
                      // 只关这一个标签，不要连带触发外面标签的「切过去」
                      event.stopPropagation();
                      onCloseDoc(doc.id);
                    }}
                    className={cn(
                      "ml-auto flex h-4 w-4 shrink-0 items-center justify-center rounded-sm text-ribbon-ink hover:bg-border hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                      active
                        ? "opacity-100"
                        : "opacity-0 group-hover:opacity-100 group-focus-within:opacity-100",
                    )}
                  >
                    <Icon name="close" size={14} className="text-current" />
                  </button>
                </div>
              );
            })}
          </div>
          {overflow && (
            <button
              type="button"
              className="mb-1 flex h-6 w-6 shrink-0 items-center justify-center rounded-sm hover:bg-background/60 disabled:text-disabled"
              aria-label={t("tabMenu.scrollRight")}
              disabled={!scroll.right}
              onClick={() => strip.current?.scrollBy({ left: 160 })}
            >
              <ChevronRight size={15} />
            </button>
          )}
        </div>
        <button
          type="button"
          aria-label={t("doc.newTab")}
          title={t("doc.newTab")}
          onClick={onNewDoc}
          className="mb-1 ml-2 mr-2 flex h-6 w-6 shrink-0 items-center justify-center rounded-sm text-foreground hover:bg-background/60"
        >
          <Icon name="plus" size={18} className="text-current" />
        </button>
      </div>
      {menu && commands && (
        <ContextMenu
          label={t("doc.tabs")}
          anchor={menu}
          onClose={() => setMenu(undefined)}
          items={buildDocMenu(
            t,
            docs,
            menu.id,
            {
              close: commands.close,
              run: (action, doc, path) => {
                if (action === "rename") setEditing(doc.id);
                else commands.run(action, doc, path);
              },
            },
            menu.path,
          )}
        />
      )}
    </header>
  );
}
