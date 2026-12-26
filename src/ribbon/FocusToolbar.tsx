import { useState, type ComponentProps } from "react";
import { useTranslation } from "react-i18next";
import { ChevronsDownUp, ChevronsUpDown, Minimize } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useEditorActions } from "@/lib/editorActions";
import { fontCaps } from "@/lib/selectionCaps";
import { FocusArrangeMenus } from "./arrangeGroup";
import { ColorMenuButton, FontSizeCombo, TextAlignMenu, useTextFormat } from "./fontGroup";
import { PaletteTool } from "./styleMenus";
import { SymbolPicker } from "./SymbolPicker";
import { RibbonMenu } from "./RibbonMenu";
import { TextSettingsDialog } from "./TextSettingsDialog";

export function FocusToolbar({
  onSymbolPress,
  compact,
  shrink,
}: {
  onSymbolPress: ComponentProps<typeof SymbolPicker>["onSymbolPress"];
  compact: boolean;
  shrink: (next: boolean) => void;
}) {
  const { t } = useTranslation();
  const a = useEditorActions();
  const [paragraph, showParagraph] = useState(false);
  const { hasSelection: canFormat } = fontCaps(a.scene);
  const format = useTextFormat();
  const toggle = t(compact ? "interaction.expandTools" : "interaction.minimizeTools");
  const exit = t("status.focusOff");
  const SizeIcon = compact ? ChevronsUpDown : ChevronsDownUp;
  return (
    <>
      <Button
        size="sm"
        variant="ghost"
        className="px-2"
        title={toggle}
        aria-label={toggle}
        aria-expanded={!compact}
        onClick={() => shrink(!compact)}
      >
        <SizeIcon size={15} />
      </Button>
      {!compact && (
        <>
          <RibbonMenu icon="shapes" iconOnly label={t("status.quickShapes")}>
            <SymbolPicker onSymbolPress={onSymbolPress} onPick={a.insertSymbol} />
          </RibbonMenu>
          <FontSizeCombo
            quickLabel={t("ribbon.fontSize")}
            value={format.mixedSize ? null : format.fontSize}
            disabled={!canFormat}
            onPick={(font_size) => format.text({ font_size })}
          />
          <ColorMenuButton
            look="bar"
            label={t("ribbon.fontColor")}
            value={format.style?.color ?? null}
            disabled={!canFormat}
            onChange={(color) => format.text({ color })}
          />
          <TextAlignMenu
            quickLabel={t("ribbon.textAlign")}
            align={format.align}
            vAlign={format.vAlign}
            disabled={!canFormat}
            onPick={(align, v_align) => format.text({ align, v_align })}
            onMore={() => {
              a.loadFonts();
              showParagraph(true);
            }}
          />
          <PaletteTool kind="fill" quickLabel={t("color.fillTitle")} />
          <PaletteTool kind="line" quickLabel={t("color.lineTitle")} />
          <FocusArrangeMenus />
        </>
      )}
      <Button
        size="sm"
        variant="ghost"
        className="px-2"
        title={exit}
        aria-label={exit}
        onClick={() => a.setFocusMode(false)}
      >
        <Minimize size={16} />
      </Button>
      {paragraph && a.scene && canFormat && (
        <TextSettingsDialog
          initialPage="paragraph"
          initial={format.style ?? a.scene.text_defaults}
          fonts={a.fonts}
          onApply={format.text}
          onClose={() => showParagraph(false)}
        />
      )}
    </>
  );
}
