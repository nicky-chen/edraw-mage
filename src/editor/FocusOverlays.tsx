import { useState } from "react";
import { useTranslation } from "react-i18next";
import { useEditorActions } from "@/lib/editorActions";
import { pressLibraryItem } from "@/library/libraryPointer";
import { splitSymbolId } from "@/lib/symbolNames";
import { FocusToolbar } from "@/ribbon/FocusToolbar";
import { ToolbarFrame, type ToolbarPlacement } from "./ToolbarFrame";
import { ZoomControls } from "./StatusBar";

export function FocusOverlays({ hidden }: { hidden: boolean }) {
  const { t } = useTranslation();
  const a = useEditorActions();
  const [tools, setTools] = useState<ToolbarPlacement>({ compact: false });
  const [zoom, setZoom] = useState<ToolbarPlacement>({ compact: false });
  if (hidden) return null;
  return (
    <>
      <ToolbarFrame
        floating="zoom"
        label={t("status.zoom")}
        dockBelow
        bar={zoom}
        updateBar={setZoom}
      >
        <ZoomControls
          zoom={a.zoom}
          onZoomChange={a.setZoom}
          onFitPage={a.fitPage}
          onFitWidth={a.fitWidth}
          floating
        />
      </ToolbarFrame>
      <ToolbarFrame
        floating="focus"
        label={t("status.focus")}
        dockBelow={false}
        bar={tools}
        updateBar={setTools}
      >
        <FocusToolbar
          onSymbolPress={(event, symbol, close) =>
            pressLibraryItem(event, { symbol, stencil: splitSymbolId(symbol).stencil }, close)
          }
          compact={tools.compact}
          shrink={(compact) => setTools({ ...tools, compact })}
        />
      </ToolbarFrame>
    </>
  );
}
