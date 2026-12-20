import { useCallback, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";

import { SettingsDialog } from "@/app-shell/SettingsDialog";
import { TitleBar } from "@/app-shell/TitleBar";
import { useAppVersionTip } from "@/app-shell/useAppVersionTip";
import { EditorView } from "@/editor/EditorView";
import { StartPage } from "@/start/StartPage";
import { useEditorSession } from "@/editor/useEditorSession";

type View = "start" | "editor";

/**
 * 应用外壳：标题栏常驻，下方在「首页」与「编辑器」之间切换。
 * 文档打开后一直保留（返回首页不关闭），直到点文档标签上的关闭。
 * 启动时恢复上次自动保存的文档：有草稿就以「已打开、停在首页」的状态出现，点文档标签即可接着画。
 * 首页的模板卡片也在这里接线：新文档来自引擎的内置模板，场景同样交给编辑会话。
 */
export default function App() {
  const { t } = useTranslation();
  const [docOpen, setDocOpen] = useState(false);
  const [view, setView] = useState<View>("start");
  const [settingsOpen, setSettingsOpen] = useState(false);
  const versionTip = useAppVersionTip();
  const session = useEditorSession();
  const restore = session.restore;

  useEffect(() => {
    let cancelled = false;
    void restore().then((scene) => {
      if (!cancelled && scene) setDocOpen(true);
    });
    return () => {
      cancelled = true;
    };
  }, [restore]);

  const createDoc = session.createDoc;
  const openDoc = useCallback(() => {
    void createDoc();
    setDocOpen(true);
    setView("editor");
  }, [createDoc]);
  const closeDoc = useCallback(() => {
    session.close();
    setDocOpen(false);
    setView("start");
  }, [session]);
  const openSettings = useCallback(() => setSettingsOpen(true), []);
  const closeSettings = useCallback(() => setSettingsOpen(false), []);
  const createFromTemplate = session.createFromTemplate;
  /** 从首页的模板卡片新建文档：场景到位后才切到编辑器；打不开就抛回首页就地提示（人还停在首页）。 */
  const openFromTemplate = useCallback(
    async (template: string) => {
      // 文档标题按当前界面语言取模板名（引擎只存建文档时给它的那一份）
      await createFromTemplate({ template, zoom: 1, title: t(`template.${template}`, { defaultValue: template }) });
      setDocOpen(true);
      setView("editor");
    },
    [createFromTemplate, t],
  );
  /** 要编辑器打开的右侧面板：每次请求换一个 `nonce`，停在编辑器里再点也能切过去。 */
  const [panelRequest, setPanelRequest] = useState<{ panel: "guide"; nonce: number } | null>(null);
  /** 帮助中心：操作指南在编辑器右侧的面板里；没有打开的文档就先新建一份空白文档。 */
  const openHelpCenter = useCallback(() => {
    if (docOpen) setView("editor");
    else openDoc();
    setPanelRequest((last) => ({ panel: "guide", nonce: (last?.nonce ?? 0) + 1 }));
  }, [docOpen, openDoc]);

  return (
    <div className="relative flex h-full flex-col overflow-hidden bg-background">
      <TitleBar
        editorActive={view === "editor"}
        docOpen={docOpen}
        docTitle={session.scene?.doc.title ?? t("doc.untitled")}
        onShowDoc={() => setView("editor")}
        onCloseDoc={closeDoc}
        onNewDoc={openDoc}
        versionTip={versionTip}
      />
      {docOpen && view === "editor" ? (
        <EditorView
          session={session}
          onBack={() => setView("start")}
          onOpenSettings={openSettings}
          showPanel={panelRequest}
        />
      ) : (
        <StartPage
          onNew={openDoc}
          onOpenSettings={openSettings}
          onOpenTemplate={openFromTemplate}
          onHelpCenter={openHelpCenter}
        />
      )}
      <SettingsDialog open={settingsOpen} onClose={closeSettings} />
    </div>
  );
}
