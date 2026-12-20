import { hoverRow } from "./branchHover";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Eye } from "lucide-react";
import { useEditorActions } from "@/lib/editorActions";
import { RibbonBranch } from "./RibbonBranch";
import { RibbonMenuIconItem, RibbonMenuRadioItem } from "./RibbonMenu";

export function NoteOptions() {
  const { t } = useTranslation();
  const { view, setView, openNoteDialog } = useEditorActions();
  const [opened, open] = useState(false);
  return (
    <div className="min-w-36">
      <div onMouseEnter={(event) => hoverRow(event, event.currentTarget, () => open(false))}>
        <RibbonMenuIconItem icon="insertNote" label={t("note.insert")} onPick={openNoteDialog} />
      </div>
      <RibbonBranch
        icon={<Eye size={16} />}
        label={t("note.display")}
        opened={opened}
        show={() => open(true)}
        dismiss={() => open(false)}
        rowClass="flex h-tool-row w-full items-center gap-1.5 rounded-sm px-3 text-left text-menu hover:bg-menu-hover focus-visible:bg-menu-hover"
        popupClass="min-w-36 w-max px-1.5 py-2"
      >
        {(["icon", "expand", "hide"] as const).map((mode) => (
          <RibbonMenuRadioItem
            key={mode}
            label={{ icon: t("note.icon"), expand: t("note.expand"), hide: t("note.hide") }[mode]}
            checked={view.noteDisplay === mode}
            onPick={() => setView({ noteDisplay: mode })}
          />
        ))}
      </RibbonBranch>
    </div>
  );
}
