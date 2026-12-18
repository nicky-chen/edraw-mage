import { useCallback, useState } from "react";

import { Ribbon } from "@/ribbon/Ribbon";
import { ENTRY_TAB_IDS, type RibbonTabId } from "@/ribbon/RibbonTabs";
import { LibraryDialog } from "@/library/LibraryDialog";
import { LibraryPane } from "@/library/LibraryPane";
import { RightRail, type PanelId } from "@/panels/RightRail";
import { GuidePanel, StylePanel } from "@/panels/panels";

import { CanvasStage } from "./CanvasStage";
import { LeftRail, type RailItemId } from "./LeftRail";
import { StatusBar } from "./StatusBar";

export interface EditorViewProps {
  /** 返回首页（文档保持打开）。 */
  onBack: () => void;
  /** 打开「选项」设置对话框。 */
  onOpenSettings: () => void;
}

/**
 * 编辑器视图：功能区 + （左侧图标栏 / 符号库 / 画布 / 右侧图标条 / 右侧面板）+ 状态栏。
 * 静态外壳阶段：只支持选项卡切换、面板开合、缩放与符号库目录；绘图交互在后续阶段接入。
 */
export function EditorView({ onBack, onOpenSettings }: EditorViewProps) {
  const [tab, setTab] = useState<RibbonTabId>("home");
  const [sidebarOpen, setSidebarOpen] = useState(true);
  const [railActive, setRailActive] = useState<RailItemId>("symbols");
  const [panel, setPanel] = useState<PanelId | null>("guide");
  const [libraryOpen, setLibraryOpen] = useState(false);
  const [zoom, setZoom] = useState(1);

  const changeTab = useCallback(
    (id: RibbonTabId) => {
      if (id === "options") onOpenSettings();
      else if (!ENTRY_TAB_IDS.includes(id)) setTab(id);
    },
    [onOpenSettings],
  );
  const closeLibrary = useCallback(() => setLibraryOpen(false), []);

  return (
    <div className="relative flex min-h-0 flex-1 flex-col" data-view="editor">
      <Ribbon activeTab={tab} onTabChange={changeTab} onBack={onBack} />
      <div className="flex min-h-0 flex-1">
        <LeftRail
          active={railActive}
          collapsed={!sidebarOpen}
          onSelect={(id) => {
            setRailActive(id);
            setSidebarOpen(true);
          }}
          onToggleCollapse={() => setSidebarOpen((open) => !open)}
        />
        {sidebarOpen && <LibraryPane onOpenDialog={() => setLibraryOpen(true)} />}
        <CanvasStage zoom={zoom} onZoomChange={setZoom} />
        <RightRail active={panel} onSelect={setPanel} />
        {panel && (
          <aside className="flex w-right-panel shrink-0 flex-col border-l border-border bg-background">
            {panel === "guide" ? <GuidePanel /> : <StylePanel />}
          </aside>
        )}
      </div>
      <StatusBar zoom={zoom} onZoomChange={setZoom} />
      <LibraryDialog open={libraryOpen} onClose={closeLibrary} />
    </div>
  );
}
