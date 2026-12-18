import { useCallback, useState } from "react";
import { useTranslation } from "react-i18next";

import { SettingsDialog } from "@/app-shell/SettingsDialog";
import { TitleBar } from "@/app-shell/TitleBar";
import { useAppVersionTip } from "@/app-shell/useAppVersionTip";
import { EditorView } from "@/editor/EditorView";
import { StartPage } from "@/start/StartPage";

type View = "start" | "editor";

/**
 * 应用外壳：标题栏常驻，下方在「首页」与「编辑器」之间切换。
 * 文档打开后一直保留（返回首页不关闭），直到点文档标签上的关闭。
 */
export default function App() {
  const { t } = useTranslation();
  const [docOpen, setDocOpen] = useState(false);
  const [view, setView] = useState<View>("start");
  const [settingsOpen, setSettingsOpen] = useState(false);
  const versionTip = useAppVersionTip();

  const openDoc = useCallback(() => {
    setDocOpen(true);
    setView("editor");
  }, []);
  const closeDoc = useCallback(() => {
    setDocOpen(false);
    setView("start");
  }, []);
  const openSettings = useCallback(() => setSettingsOpen(true), []);
  const closeSettings = useCallback(() => setSettingsOpen(false), []);

  return (
    <div className="relative flex h-full flex-col overflow-hidden bg-background">
      <TitleBar
        editorActive={view === "editor"}
        docOpen={docOpen}
        docTitle={t("doc.untitled")}
        onShowDoc={() => setView("editor")}
        onCloseDoc={closeDoc}
        onNewDoc={openDoc}
        versionTip={versionTip}
      />
      {docOpen && view === "editor" ? (
        <EditorView onBack={() => setView("start")} onOpenSettings={openSettings} />
      ) : (
        <StartPage onNew={openDoc} onOpenSettings={openSettings} />
      )}
      <SettingsDialog open={settingsOpen} onClose={closeSettings} />
    </div>
  );
}
