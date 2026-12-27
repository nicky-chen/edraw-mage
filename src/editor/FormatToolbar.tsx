import { FlowSettingsButton } from "@/ribbon/FlowSettings";
import { createContext, useContext, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  ArrowLeft,
  Waypoints,
  Bold,
  BringToFront,
  Ellipsis,
  PaintRoller,
  Palette,
  PencilLine,
  Replace,
  SendToBack,
  Settings2,
  Sparkles,
  Type,
  type LucideIcon,
} from "lucide-react";

import { AiContext } from "@/components/LocalAi";
import { Button } from "@/components/ui/button";
import { canArrange } from "@/lib/arrangeCommands";
import { useEditorActions, strokePatch, styleChange } from "@/lib/editorActions";
import { arrangeCaps, fontCaps, selectionCaps, styleCaps } from "@/lib/selectionCaps";
import { splitSymbolId } from "@/lib/symbolNames";
import type { RenderItem } from "@/lib/types/bindings/RenderItem";
import { brushState, toggleBrush } from "@/ribbon/clipboardTools";
import {
  ColorMenuButton,
  FontFamilyCombo,
  FontSizeCombo,
  TextAlignMenu,
  fontAction,
  useTextFormat,
} from "@/ribbon/fontGroup";
import { RibbonMenu, type RibbonMenuTriggerProps } from "@/ribbon/RibbonMenu";
import { QuickStylePicker } from "@/ribbon/styleGroup";
import { PaletteTool } from "@/ribbon/styleMenus";
import { SymbolPicker } from "@/ribbon/SymbolPicker";
import { TextSettingsDialog } from "@/ribbon/TextSettingsDialog";
import { useSelectionFlow } from "./StructureTools";
import { ToolbarFrame, type ToolbarProps } from "./ToolbarFrame";

const Compact = createContext(false);

function FormatButton({
  glyph: Icon,
  label,
  disabled,
  active,
  run,
  doubleClick,
  open,
}: {
  glyph: LucideIcon;
  label: string;
  disabled?: boolean;
  active?: boolean;
  run: () => void;
  doubleClick?: () => void;
  open?: boolean;
}) {
  const { t } = useTranslation();
  const compact = useContext(Compact);
  return (
    <Button
      variant="ghost"
      size={compact ? "sm" : "lg"}
      data-format-button=""
      className="flex-col gap-0 px-1 text-xs font-normal aria-pressed:bg-accent aria-pressed:text-primary aria-expanded:bg-accent"
      title={label}
      aria-label={t("interaction.formatAction", { name: label })}
      disabled={disabled}
      aria-pressed={active}
      aria-expanded={open}
      aria-haspopup={open === undefined ? undefined : "menu"}
      onClick={run}
      onDoubleClick={doubleClick}
    >
      <Icon size={17} strokeWidth={1.7} aria-hidden />
      <span>{label}</span>
    </Button>
  );
}

function FormatTrigger({
  glyph,
  label,
  open,
  toggle,
  disabled,
}: RibbonMenuTriggerProps & { glyph: LucideIcon }) {
  return <FormatButton glyph={glyph} label={label} open={open} run={toggle} disabled={disabled} />;
}

export function FormatToolbar({
  item,
  backToDiagram,
  ...props
}: ToolbarProps & { item: RenderItem; backToDiagram?: () => void }) {
  const { t } = useTranslation();
  const a = useEditorActions();
  const ai = useContext(AiContext);
  const sel = selectionCaps(a.scene);
  const styles = styleCaps(sel);
  const { canFormat } = fontCaps(a.scene);
  const format = useTextFormat();
  const bold = fontAction(format, "bold");
  const brush = brushState(a);
  const [dialog, setDialog] = useState<"font" | "paragraph">();
  const from = useRef<HTMLElement | null>(null);
  const show = (page: "font" | "paragraph") => {
    from.current = document.activeElement as HTMLElement;
    a.loadFonts();
    setDialog(page);
  };
  const quick = (name: string) => t("interaction.formatAction", { name });
  const front = { kind: "reorder", order: "to_front" } as const;
  const back = { kind: "reorder", order: "to_back" } as const;
  const sketch = () => a.setStyle(styleChange({ stroke: strokePatch({ sketch: !item.sketch }) }));
  const shape = item.kind === "shape";
  const connector = item.kind === "connector";
  const flow = useSelectionFlow([item]);
  const canFront = canArrange(a.scene, front);
  const canBack = canArrange(a.scene, back);
  const settings = () => (connector ? a.openStyleTab("line") : a.openPanel("style"));
  return (
    <ToolbarFrame {...props} label={t("interaction.quickFormat")} format>
      <Compact.Provider value={props.bar.compact}>
        {backToDiagram && a.scene?.doc.workspace && (
          <FormatButton
            glyph={ArrowLeft}
            label={t(`start.sub.${a.scene.doc.workspace.subcategory}`)}
            run={backToDiagram}
          />
        )}
        <FormatButton glyph={Sparkles} label={t("tabs.ai")} run={() => ai.open("agent")} />
        <div data-format-text="" className="flex flex-col gap-1 border-x px-1">
          <div data-format-family="" className="flex items-center gap-1">
            <FontFamilyCombo
              quickLabel={quick(t("ribbon.fontName"))}
              value={format.fontFamily}
              fonts={a.fonts}
              disabled={!canFormat}
              onOpen={a.loadFonts}
              onPick={(font_family) => format.text({ font_family })}
            />
            <FontSizeCombo
              quickLabel={quick(t("ribbon.fontSize"))}
              value={format.fontSize}
              disabled={!canFormat}
              onPick={(font_size) => format.text({ font_size })}
            />
          </div>
          <Compact.Provider value={true}>
            <div data-format-font="" className="flex items-center justify-evenly">
              <FormatButton
                glyph={Bold}
                label={t("ribbon.bold")}
                active={bold.active}
                disabled={!canFormat}
                run={bold.onClick}
              />
              <TextAlignMenu
                quickLabel={quick(t("ribbon.textAlign"))}
                align={format.align}
                vAlign={format.vAlign}
                disabled={!canFormat}
                onMore={() => show("paragraph")}
                onPick={(align, v_align) => format.text({ align, v_align })}
              />
              <ColorMenuButton
                label={quick(t("ribbon.fontColor"))}
                look="bar"
                value={format.style?.color ?? null}
                disabled={!canFormat}
                onChange={(color) => format.text({ color })}
              />
              <FormatButton
                glyph={Type}
                label={t("ribbon.typeset.title")}
                disabled={!canFormat}
                run={() => show("font")}
              />
            </div>
          </Compact.Provider>
        </div>
        <FormatButton
          glyph={PaintRoller}
          label={t("ribbon.formatPainter")}
          active={brush.active}
          disabled={!brush.available}
          run={() => toggleBrush(a)}
          doubleClick={a.lockFormatBrush}
        />
        <RibbonMenu
          label={t("ribbon.groups.styles")}
          trigger={FormatTrigger}
          triggerProps={{ glyph: Palette }}
          disabled={!styles.quickStyle}
          popupClassName="px-0 pt-0"
        >
          <QuickStylePicker />
        </RibbonMenu>
        <div data-format-paints="" className="flex flex-col items-center gap-1">
          {!connector && <PaletteTool kind="fill" quickLabel={quick(t("ribbon.fill"))} />}
          <PaletteTool kind="line" quickLabel={quick(t("ribbon.line"))} />
        </div>
        {connector && (
          <FormatButton
            glyph={Waypoints}
            label={t("interaction.play")}
            disabled={flow.disabled}
            active={flow.playing}
            run={flow.toggle}
          />
        )}
        {connector && <FlowSettingsButton inline />}
        <div data-format-secondary="" className="flex items-center">
          {(shape || connector) && (
            <FormatButton
              glyph={PencilLine}
              label={t("interaction.sketch")}
              disabled={!styles.line}
              active={!!item.sketch}
              run={sketch}
            />
          )}
          <FormatButton
            glyph={BringToFront}
            label={t("ribbon.menu.toFront")}
            disabled={!canFront}
            run={() => a.arrange(front)}
          />
          <FormatButton
            glyph={SendToBack}
            label={t("ribbon.menu.toBack")}
            disabled={!canBack}
            run={() => a.arrange(back)}
          />
        </div>
        {shape && (
          <RibbonMenu
            label={t("ribbon.replaceShape")}
            disabled={!arrangeCaps(sel).replaceShape}
            trigger={FormatTrigger}
            triggerProps={{ glyph: Replace }}
          >
            <SymbolPicker
              value={item.stencil ?? item.shape}
              onPick={(id) => a.arrange({ kind: "replace_shape", ...splitSymbolId(id) })}
            />
          </RibbonMenu>
        )}
        <div data-format-settings="">
          <FormatButton glyph={Settings2} label={t("qat.settings")} run={settings} />
        </div>
        <div data-format-more="">
          <RibbonMenu
            label={t("interaction.more")}
            trigger={FormatTrigger}
            triggerProps={{ glyph: Ellipsis }}
            items={[
              ...(shape || connector
                ? [
                    {
                      label: t("interaction.sketch"),
                      checked: !!item.sketch,
                      disabled: !styles.line,
                      onPick: sketch,
                    },
                  ]
                : []),
              {
                label: t("ribbon.menu.toFront"),
                disabled: !canFront,
                onPick: () => a.arrange(front),
              },
              { label: t("ribbon.menu.toBack"), disabled: !canBack, onPick: () => a.arrange(back) },
              { label: t("qat.settings"), onPick: settings },
            ]}
          />
        </div>
      </Compact.Provider>
      {dialog && a.scene && canFormat && (
        <TextSettingsDialog
          initialPage={dialog}
          initial={format.style ?? a.scene.text_defaults}
          fonts={a.fonts}
          onApply={format.text}
          onClose={() => {
            setDialog(undefined);
            from.current?.focus();
          }}
        />
      )}
    </ToolbarFrame>
  );
}
