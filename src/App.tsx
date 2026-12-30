import { chartRenderer } from "@/library/chartRenderer";
import { preferences } from "@/preferences";
import { templateChart } from "@/lib/chartSpec";
import { ProjectContext, useProjectFiles } from "@/components/Projects";
import { AiContext } from "@/components/LocalAi";
import type { AiTask } from "@/lib/types/bindings/AiTask";
import { MermaidPreview } from "@/editor/MermaidDialog";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import { SettingsDialog } from "@/app-shell/SettingsDialog";
import { AboutDialog } from "@/app-shell/AboutDialog";
import { project } from "@/lib/ipc";
import { copyPlainText } from "@/lib/systemClipboard";
import type { TabCommands } from "@/app-shell/docMenu";
import { TitleBar } from "@/app-shell/TitleBar";
import { useCompositionKeys } from "@/app-shell/useCompositionKeys";
import { useAppVersionTip } from "@/app-shell/useAppVersionTip";
import { useUpdater } from "@/app-shell/useUpdater";
import { EditorLoader } from "@/editor/EditorLoader";
import { StartPage } from "@/start/StartPage";
import { useEditorSession } from "@/editor/useEditorSession";
import { OpenDialog } from "@/app-shell/OpenDialog";
import { TagsDialog } from "@/app-shell/TagsDialog";
import type { DocumentMeta } from "@/lib/types/bindings/DocumentMeta";
import type { DocView } from "@/editor/layout";

type View = "start" | "editor";

/**
 * 应用外壳：标题栏常驻，下方在「首页」与「编辑器」之间切换。
 * 文档打开后一直保留（返回首页不关闭），直到点文档标签上的关闭。
 * 启动时恢复上次自动保存的文档：有草稿就以「已打开、停在首页」的状态出现，点文档标签即可接着画。
 * 首页的模板卡片也在这里接线：新文档来自引擎的内置模板，场景同样交给编辑会话。
 * 多文档：开着的文档都在标题栏的标签条上——点标签切过去、点标签上的关闭收起它（关完最后一个回首页）；
 * 当前在哪一份、每份文档记住的视口记在这里，场景与文档列表在会话里。
 */
export default function App() {
  useCompositionKeys();
  const { t } = useTranslation();
  /**
   * 当前文档（标签条上高亮、编辑器里画着的那一份）；新建文档、场景还没到的那一小段里是 null。
   * 停在首页时文档也还开着，点它的标签就回来。
   */
  const [currentId, setCurrentId] = useState<string | null>(null);
  const [view, setView] = useState<View>("start");
  const [aiRequest, setAiRequest] = useState<{
    owner: string;
    task: Exclude<AiTask, "probe">;
    initial?: string;
  } | null>(null);
  const owner = view === "start" ? "start" : (currentId ?? "");
  const setAiTask = (task: Exclude<AiTask, "probe"> | null, initial?: string) =>
    setAiRequest(task ? { task, owner, initial } : null);
  const aiTask = aiRequest?.owner === owner ? aiRequest.task : null;
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [aboutOpen, setAboutOpen] = useState(false);
  /** 应用内更新：桌面端启动后在后台检查并下载，有新版本时标题栏亮标记（见 useUpdater）。 */
  const updater = useUpdater();
  /**
   * 编辑器的 key：文档之间切换时换成文档 id——整份重挂，界面状态与视口都从头来。
   * 新建的文档在场景到之前就占住编辑器，这时用一次性的 key；场景到了不换，编辑器不白白重挂一遍。
   */
  const [editorKey, setEditorKey] = useState("editor");
  const [openDialogOpen, setOpenDialogOpen] = useState<boolean | "recover">(false);
  /** 正在编辑标签的文档（标题栏文档标签右键「标签…」）。 */
  const [tagTarget, setTagTarget] = useState<DocumentMeta | null>(null);
  /**
   * 每份文档自己的视口（缩放、平移）：切走再切回来照旧。只在事件回调里读写，变了不用重渲染。
   * 编辑器要带哪一份进来由 `mountedView` 给（切换的那一刻从这里取出来放进状态，不在渲染里读 ref）。
   */
  const docViews = useRef<Record<string, DocView>>({});
  /** 这次挂载的编辑器带的视口：某份文档上次的视图；没有记录过（或新建的文档）为 undefined，进来整页适配。 */
  const [mountedView, setMountedView] = useState<DocView | undefined>(undefined);
  /** 新建计数：给等场景的编辑器一个一次性的 key。 */
  const newCount = useRef(0);
  /** 导航序号：回首页 / 切文档 / 新建 / 关文档各加一。切文档的结果回来时序号已经变了
   *  （用户去了别处），就只换会话里的场景，不再把界面拽过去。 */
  const navSeq = useRef(0);
  const versionTip = useAppVersionTip();
  const session = useEditorSession();
  const restore = session.restore;
  const refreshDocs = session.refreshDocs;
  const restoring = useRef<ReturnType<typeof restore> | null>(null);
  const scene = session.scene;

  useEffect(() => {
    let cancelled = false;
    // 把上次开着的那一份恢复出来（有就当当前文档，界面照旧先停在首页），文档列表一起取
    const pending = restore();
    restoring.current = pending;
    void refreshDocs();
    void pending.then((restored) => {
      if (restoring.current === pending) restoring.current = null;
      if (!cancelled && restored && navSeq.current === 0) {
        setCurrentId(restored.doc.id);
        // 隔离桌面冒烟直接进入内存中的订单模板，正常启动仍停留在首页。
        if (import.meta.env.DEV && import.meta.env.EDRAW_DESKTOP_SMOKE) setView("editor");
      }
    });
    return () => {
      cancelled = true;
    };
  }, [restore, refreshDocs]);

  /** 标签条上的文档：列表里开着的那几个（按打开先后）。当前文档以场景为准——标题跟着场景走，
   *  列表还没刷新到它时先补在最后，新文档的标签不会晚一拍才出现。 */
  const tabs = useMemo(() => {
    const open = session.docs.filter((doc) => doc.open).map(({ id, title }) => ({ id, title }));
    const current = scene?.doc;
    if (!current) return open;
    const index = open.findIndex((doc) => doc.id === current.id);
    if (index === -1) return [...open, { id: current.id, title: current.title }];
    return open.map((doc) => (doc.id === current.id ? { ...doc, title: current.title } : doc));
  }, [session.docs, scene]);

  /**
   * 标签顺序：默认按引擎给的开着顺序；把标签拖到别处就按拖出来的顺序记着（记在本地，不碰库里的顺序）。
   * 顺序随 SQLite 偏好跨重启恢复，文档列表仍按打开先后排，「打开」对话框也照它。
   */
  const [tabOrder, setTabOrder] = useState<string[]>(() => {
    try {
      const raw = preferences.getItem("editor.tabOrder");
      const parsed: unknown = raw ? JSON.parse(raw) : [];
      return Array.isArray(parsed)
        ? parsed.filter((id): id is string => typeof id === "string")
        : [];
    } catch {
      return [];
    }
  });
  useEffect(() => {
    preferences.setItem("editor.tabOrder", JSON.stringify(tabOrder));
  }, [tabOrder]);
  const orderedTabs = useMemo(() => {
    if (tabOrder.length === 0) return tabs;
    const rank = new Map(tabOrder.map((id, index) => [id, index]));
    const after = (id: string) => rank.get(id) ?? Number.MAX_SAFE_INTEGER;
    return [...tabs].sort((left, right) => after(left.id) - after(right.id));
  }, [tabs, tabOrder]);
  const moveTab = useCallback(
    (fromId: string, toId: string) => {
      if (fromId === toId) return;
      const ids = orderedTabs.map((doc) => doc.id);
      const from = ids.indexOf(fromId);
      const to = ids.indexOf(toId);
      if (from === -1 || to === -1) return;
      ids.splice(to, 0, ...ids.splice(from, 1));
      setTabOrder(ids);
    },
    [orderedTabs],
  );

  /** 回首页：文档都还开着，停在标签条上。 */
  const goHome = useCallback(() => {
    navSeq.current += 1;
    setView("start");
  }, []);

  const createDoc = session.createDoc;
  /** 新建空白文档：编辑器立刻切过去等着，场景到了把它记成当前文档。原来那份还开着、留在标签条上。 */
  const newDoc = useCallback(() => {
    navSeq.current += 1;
    newCount.current += 1;
    setCurrentId(null);
    setEditorKey(`new-${newCount.current}`);
    setMountedView(undefined);
    setView("editor");
    void createDoc().then((next) => {
      if (next) setCurrentId(next.doc.id);
    });
  }, [createDoc]);

  /**
   * 切到一份文档（点标签、「打开」对话框）：引擎里它已经是当前文档时不用往返，直接回编辑器；
   * 否则装进来再切。成了返回 true；引擎拒收时错误进会话的横幅，返回 false、界面不动。
   */
  const showDoc = useCallback(
    async (id: string): Promise<boolean> => {
      const seq = ++navSeq.current;
      // 文档列表可能先于大场景到达。复用启动中的读取，避免同一页连续建树和传输两次。
      const opening = scene ? null : restoring.current;
      const current = opening ? await opening : scene;
      if (seq !== navSeq.current) return false;
      // 有其他标签正在切入时，引擎可能已切走。即使点回当前标签，也要显式打开它。
      if (current?.doc.id === id && !session.openingId()) {
        setCurrentId(id);
        setMountedView(docViews.current[id]);
        // 停在首页时编辑器没挂着，记下 key 只是为了统一；已经在编辑器里看的就是它，换了会白白重挂
        if (view !== "editor") setEditorKey(id);
        setView("editor");
        return true;
      }
      const next = await session.openDoc(id, docViews.current[id]?.zoom ?? 1);
      // 场景已经换上了（引擎里它就是当前文档）；只是用户在这期间去了别处，界面就不跟着动
      if (!next) return false;
      const opened = next.doc.id;
      if (seq === navSeq.current) {
        setCurrentId(opened);
        setEditorKey(opened);
        setMountedView(docViews.current[opened]);
        setView("editor");
      }
      return opened === id;
    },
    [scene, view, session],
  );

  /**
   * 收起一个标签。关的是当前文档时引擎切到相邻的那一份：有接棒的，编辑器里就地换过去；
   * 一个都不剩就回首页。关的不是当前文档时现场不动。
   */
  const { files, beforeClose, dialogs, saveTab, report } = useProjectFiles(
    scene,
    (next) => {
      navSeq.current++;
      session.adoptScene(next);
      void session.refreshDocs();
      setOpenDialogOpen(false);
      setAiTask(null);
      setCurrentId(next.doc.id);
      setMountedView(undefined);
      setEditorKey(next.doc.id);
      setView("editor");
    },
    () => setOpenDialogOpen("recover"),
  );
  const finishClose = useCallback(
    async (id: string, closed?: ReadonlySet<string>) => {
      navSeq.current += 1;
      const inEditor = view === "editor" && currentId === id;
      // 批量关闭先处理后台文档，最后选接棒标签时跳过已收起的项。
      const visible = closed ? orderedTabs.filter((doc) => !closed.has(doc.id)) : orderedTabs;
      const index = currentId === id ? visible.findIndex((doc) => doc.id === id) : -1;
      const successor = index < 0 ? undefined : visible[index === 0 ? 1 : index - 1]?.id;
      const zoom = docViews.current[successor ?? id]?.zoom ?? 1;
      const result = await session.closeDoc(id, zoom, successor);
      // 引擎拒收（找不到这份文档等）：错误进会话的横幅，界面不动
      if (!result) return false;
      // 标签收起了，这份文档的视口不再记着：再打开它时重新整页适配
      delete docViews.current[id];
      if (result.scene) {
        const successor = result.scene.doc.id;
        setCurrentId(successor);
        if (inEditor) {
          setEditorKey(successor);
          setMountedView(docViews.current[successor]);
        }
      } else {
        setCurrentId((current) => (current === id ? null : current));
        if (inEditor) setView("start");
      }
      return true;
    },
    [view, currentId, orderedTabs, session],
  );

  const closeTab = useCallback(
    (id: string) =>
      beforeClose(
        id,
        orderedTabs.find((doc) => doc.id === id)?.title ?? "",
        () => void finishClose(id),
      ),
    [orderedTabs, beforeClose, finishClose],
  );

  // 先关后台标签，最后才切换编辑器。每一份关联工程都走原来的保存确认，取消即停止。
  const closeTabs = (ids: string[]) => {
    const closed = new Set<string>();
    const queue = ids.filter((id) => id !== currentId);
    if (currentId && ids.includes(currentId)) queue.push(currentId);
    const next = () => {
      const id = queue.shift();
      if (!id) return;
      void beforeClose(id, orderedTabs.find((d) => d.id === id)?.title ?? "", () => {
        void finishClose(id, closed).then((ok) => {
          if (!ok) return;
          closed.add(id);
          next();
        });
      });
    };
    next();
  };
  const tabCommands: TabCommands = {
    close: closeTabs,
    run: (action, doc, path) => {
      const id = doc.id;
      const apply = async () => {
        switch (action) {
          case "rename":
            await project({ kind: "rename_document", id, name: doc.title });
            if (id === scene?.doc.id) await session.loadScene(docViews.current[id]?.zoom ?? 1);
            await session.refreshDocs();
            break;
          case "tags": {
            const target = session.docs.find((entry) => entry.id === id);
            if (target) setTagTarget(target);
            break;
          }
          case "saveAs":
            await saveTab(id);
            break;
          case "duplicate":
            files.adopt(
              await project({
                kind: "recover",
                id,
                name: Array.from(t("tabMenu.copyTitle", { title: doc.title }))
                  .slice(0, 100)
                  .join(""),
              }),
            );
            break;
          case "name":
          case "path":
            if (!(await copyPlainText(action === "name" ? doc.title : (path ?? ""))))
              report(t("tabMenu.clipboardError"));
            break;
          case "folder":
            await project({ kind: "reveal", id });
            break;
        }
      };
      void apply().catch(report);
    },
  };
  const saveProject = files.save;
  /** 编辑器回报视口：记在当前文档名下（只写 ref，不重渲染）。 */
  const rememberView = useCallback(
    (next: DocView) => {
      if (currentId) docViews.current[currentId] = next;
    },
    [currentId],
  );

  const openingId = session.openingId;
  const stepDocument = useCallback(
    (delta: -1 | 1) => {
      const from = openingId() ?? currentId;
      const at = orderedTabs.findIndex((doc) => doc.id === from);
      const count = orderedTabs.length;
      if (!count) return;
      const index = at < 0 ? (delta === 1 ? 0 : count - 1) : (at + delta + count) % count;
      void showDoc(orderedTabs[index].id);
    },
    [currentId, openingId, orderedTabs, showDoc],
  );

  /**
   * 标签快捷键：Ctrl / Cmd + W 关当前标签，Ctrl + Tab / Ctrl + Shift + Tab 在标签之间切换。
   * 焦点在输入框、可编辑区里时让给它们（打字时不抢键）。
   */
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (
        !(event.metaKey || event.ctrlKey) ||
        event.altKey ||
        event.defaultPrevented ||
        event.isComposing
      )
        return;
      if (document.querySelector('[aria-modal="true"]')) return;
      const target = event.target;
      if (
        target instanceof HTMLElement &&
        (target.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(target.tagName))
      ) {
        return;
      }
      if (event.key.toLowerCase() === "s" && view === "editor" && currentId) {
        event.preventDefault();
        saveProject(event.shiftKey);
        return;
      }
      if (event.key === "w" || event.key === "W") {
        if (!currentId) return;
        event.preventDefault();
        void closeTab(currentId);
        return;
      }
      if (event.key !== "Tab" || orderedTabs.length === 0) return;
      event.preventDefault();
      stepDocument(event.shiftKey ? -1 : 1);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [currentId, orderedTabs, closeTab, stepDocument, view, saveProject]);

  const openSettings = useCallback(() => setSettingsOpen(true), []);
  const closeSettings = useCallback(() => setSettingsOpen(false), []);
  const openAbout = useCallback(() => setAboutOpen(true), []);
  const closeAbout = useCallback(() => setAboutOpen(false), []);
  /** 首页左栏的「检查更新」：打开「关于」顺手发起检查；浏览器联调桥里 check 是空操作，对话框照常打开。 */
  const { check: checkForUpdate } = updater;
  const checkUpdate = useCallback(() => {
    setAboutOpen(true);
    void checkForUpdate();
  }, [checkForUpdate]);
  const createFromTemplate = session.createFromTemplate;
  /** 从首页的模板卡片新建文档：场景到位后才切到编辑器；打不开就抛回首页就地提示（人还停在首页）。 */
  const openFromTemplate = useCallback(
    async (template: string) => {
      // 文档标题按当前界面语言取模板名（引擎只存建文档时给它的那一份）
      const spec = templateChart(template, t);
      const chart =
        spec &&
        (await chartRenderer()).renderChart(spec, (index) => t("chartEdit.name", { index }));
      const next = await createFromTemplate({
        ...(chart ? { chart_svg: chart.data_url } : {}),
        template,
        zoom: 1,
        title: t(`template.${template}`, { defaultValue: template }),
      });
      navSeq.current += 1;
      // 新模板等画布实际尺寸就绪后再适配。已有文档回切仍使用各自的视口。
      setCurrentId(next.doc.id);
      setEditorKey(next.doc.id);
      setMountedView(undefined);
      setView("editor");
    },
    [createFromTemplate, t],
  );
  /** 要编辑器打开的右侧面板：每次请求换一个 `nonce`，停在编辑器里再点也能切过去。 */
  const [panelRequest, setPanelRequest] = useState<{ panel: "guide"; nonce: number } | null>(null);
  /** 帮助中心：操作指南在编辑器右侧的面板里；引擎里已有当前文档就切回去，一份都没有才新建。 */
  const openHelpCenter = useCallback(() => {
    const id = scene?.doc.id;
    if (id) void showDoc(id);
    else newDoc();
    setPanelRequest((last) => ({ panel: "guide", nonce: (last?.nonce ?? 0) + 1 }));
  }, [scene, showDoc, newDoc]);
  const previewAi = useCallback(
    (page: import("@/lib/types/bindings/PagePreview").PagePreview) => (
      <MermaidPreview preview={page} label={t("ai.preview")} />
    ),
    [t],
  );
  const openOpenDialog = useCallback(() => setOpenDialogOpen(true), []);
  const closeOpenDialog = useCallback(() => setOpenDialogOpen(false), []);

  return (
    <ProjectContext.Provider value={files}>
      <AiContext.Provider
        value={{
          task: aiTask,
          open: setAiTask,
          initial: aiRequest?.initial,
          preview: previewAi,
          onApply: (next, created) => {
            session.adoptScene(next);
            void session.refreshDocs();
            if (created) {
              navSeq.current++;
              setCurrentId(next.doc.id);
              setMountedView(undefined);
              setEditorKey(next.doc.id);
              setView("editor");
              setAiTask(null);
            }
          },
        }}
      >
        <div className="relative flex h-full flex-col overflow-clip bg-background">
          <TitleBar
            docs={orderedTabs}
            commands={tabCommands}
            currentId={currentId}
            homeActive={view === "start"}
            onShowHome={goHome}
            onShowDoc={(id) => void showDoc(id)}
            onCloseDoc={(id) => void closeTab(id)}
            onNewDoc={newDoc}
            onMoveDoc={moveTab}
            versionTip={versionTip}
            updateVersion={updater.badge}
            onAbout={openAbout}
          />
          {view === "editor" ? (
            <EditorLoader
              key={editorKey}
              session={session}
              onBack={goHome}
              onOpenSettings={openSettings}
              showPanel={panelRequest}
              onNewDoc={newDoc}
              onCloseDoc={() => {
                if (currentId) void closeTab(currentId);
              }}
              onStepDocument={orderedTabs.length > 1 && currentId ? stepDocument : undefined}
              onCloseAllDocs={() => closeTabs(orderedTabs.map((doc) => doc.id))}
              onOpenDialog={openOpenDialog}
              rememberedView={mountedView}
              onViewChange={rememberView}
            />
          ) : (
            <StartPage
              onNew={(preset) => {
                if (!preset) return newDoc();
                const seq = ++navSeq.current;
                void createDoc({ template: "blank/" + preset, title: t("doc.untitled") }).then(
                  (next) => {
                    if (!next || seq !== navSeq.current) return;
                    setCurrentId(next.doc.id);
                    setEditorKey(next.doc.id);
                    setMountedView(undefined);
                    setView("editor");
                  },
                );
              }}
              onOpenSettings={openSettings}
              onCheckUpdate={checkUpdate}
              onOpenTemplate={openFromTemplate}
              onHelpCenter={openHelpCenter}
              onOpen={openOpenDialog}
            />
          )}
          <SettingsDialog
            open={settingsOpen}
            onClose={closeSettings}
            onSaved={() => {
              if (scene) void session.loadScene(docViews.current[scene.doc.id]?.zoom ?? 1);
            }}
          />
          <AboutDialog open={aboutOpen} onClose={closeAbout} updater={updater} />
          {tagTarget && (
            <TagsDialog
              doc={tagTarget}
              onClose={() => setTagTarget(null)}
              onSaved={() => void session.refreshDocs()}
            />
          )}
          <OpenDialog
            open={!!openDialogOpen}
            recovery={openDialogOpen === "recover"}
            onClose={closeOpenDialog}
            onOpen={showDoc}
            onNew={() => {
              setOpenDialogOpen(false);
              newDoc();
            }}
          />
          {dialogs}
        </div>
      </AiContext.Provider>
    </ProjectContext.Provider>
  );
}
