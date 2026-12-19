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
        />
      ) : (
        <StartPage onNew={openDoc} onOpenSettings={openSettings} />
      )}
      <SettingsDialog open={settingsOpen} onClose={closeSettings} />
    </div>
  );
}
