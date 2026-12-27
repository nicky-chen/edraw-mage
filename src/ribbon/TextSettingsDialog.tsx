import { useCallback, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useTranslation } from "react-i18next";
import { Modal } from "@/components/ui/Modal";
import { NumberField } from "@/components/ui/NumberField";
import { Button } from "@/components/ui/button";
import { selectionTextStyles, useEditorActions } from "@/lib/editorActions";
import { fontDisplayName, pushRecentFont } from "@/lib/recentFonts";
import { UNIT_PT } from "@/lib/rulerUnits";
import { cn } from "@/lib/utils";
import type { TextStyle } from "@/lib/types/bindings/TextStyle";
import type { TextStylePatch } from "@/lib/types/bindings/TextStylePatch";
import { SheetCombo } from "./SheetCombo";
import { MAX_FONT_SIZE } from "./fontGroup";

const DIALOG_SIZES = [
  "9",
  "10",
  "11",
  "12",
  "13",
  "14",
  "18",
  "24",
  "36",
  "48",
  "64",
  "72",
  "96",
  "144",
  "288",
];
const FACES = ["Regular", "Bold", "Italic", "Bold Italic"];
const facePatch = (value: string) => ({
  bold: value.includes("Bold"),
  italic: value.includes("Italic"),
});
const FIELD =
  "h-6 min-w-0 w-full rounded-md border border-border bg-background px-1.5 text-menu focus:border-primary focus:outline-none";
type Changes = Partial<Omit<TextStyle, "highlight" | "list_format">>;

/** 旧图未存的可选字段按界面默认值比较，格式保护对象由 selectionTextStyles 排除。 */
function settingValue(style: TextStyle, key: keyof Changes) {
  if (key === "font_family" || key === "western_font") return (style[key] ?? "").toLowerCase();
  if (key === "overline") return !!style[key];
  return style[key] ?? 0;
}

function Presets({
  name,
  values,
  selected,
  pick,
}: {
  name: string;
  values: string[];
  selected: string;
  pick: (value: string) => void;
}) {
  const list = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (!selected) return;
    list.current
      ?.querySelector<HTMLElement>('[aria-selected="true"]')
      ?.scrollIntoView?.({ block: "nearest" });
  }, [selected]);
  return (
    <div
      ref={list}
      role="listbox"
      aria-label={name}
      className="mt-2 h-typeset-list overflow-y-auto rounded-md border border-border p-1"
    >
      {values.map((value, index) => (
        <button
          key={value}
          type="button"
          role="option"
          aria-selected={selected === value}
          tabIndex={selected === value || (!values.includes(selected) && index === 0) ? 0 : -1}
          onKeyDown={(event) => {
            const delta = event.key === "ArrowUp" ? -1 : event.key === "ArrowDown" ? 1 : 0;
            if (!delta) return;
            event.preventDefault();
            const next = index + delta;
            if (values[next] !== undefined) {
              pick(values[next]);
              (list.current?.children[next] as HTMLElement)?.focus();
            }
          }}
          onClick={() => pick(value)}
          className={cn(
            "block h-4 w-full rounded-sm px-1 text-left text-menu leading-4 hover:bg-menu-hover",
            selected === value && "bg-menu-hover",
          )}
        >
          {value}
        </button>
      ))}
    </div>
  );
}

export function TextSettingsDialog({
  initial,
  initialPage="font",
  fonts,
  onApply,
  onClose,
}: {
  initial: TextStyle;
  initialPage?: "font" | "paragraph";
  fonts: string[];
  onApply: (patch: Partial<TextStylePatch>) => void;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const name = (key: string) => t(`ribbon.typeset.${key}`);
  const [page, setPage] = useState<"font" | "paragraph">(initialPage);
  const [draft, setDraft] = useState<Changes>({});
  const { scene } = useEditorActions();
  const differences = useMemo(() => {
    const styles = selectionTextStyles(scene);
    const keys: (keyof Changes)[] = [
      "font_family", "western_font", "font_size", "bold", "italic", "strike", "underline",
      "overline", "align", "v_align", "indent_left", "indent_right", "indent_first",
      "space_before", "space_after", "line_height",
    ];
    return new Set(keys.filter(key => {
      const first = settingValue(initial, key);
      return styles.some(item => settingValue(item ?? scene?.text_defaults ?? initial, key) !== first);
    }));
  }, [scene, initial]);
  const mixed = (key: keyof Changes) => !(key in draft) && differences.has(key);
  const mixedLabel = t("ribbon.style.mixedValues");
  const change = (patch: Changes) => setDraft((prev) => ({ ...prev, ...patch }));
  const sample = useRef("AaBbYyZz");
  const mountSample = useCallback((node: HTMLDivElement | null) => {
    if (node) node.textContent = sample.current;
  }, []);
  const [sizeDraft, setSize] = useState<string | null>(null);
  const size = sizeDraft ?? (mixed("font_size") ? "" : String(initial.font_size));
  const style = { ...initial, ...draft };
  const face = mixed("bold") || mixed("italic")
    ? ""
    : FACES[Number(style.bold) + 2 * Number(style.italic)];
  const [faceDraft, setFaceDraft] = useState<string | null>(null);
  const pickFace = (value: string) => {
    setFaceDraft(null);
    if (value !== face) change(facePatch(value));
  };
  const validSize = sizeDraft === null || (Number(size) >= 1 && Number(size) <= MAX_FONT_SIZE);
  const fontNames = Array.from(
    new Set(
      [
        ...fonts,
        fontDisplayName(fonts, initial.font_family),
        fontDisplayName(fonts, initial.western_font ?? ""),
      ].filter(Boolean),
    ),
  );
  const save = () => {
    if (!validSize) {
      setPage("font");
      return;
    }
    if (draft.font_family) pushRecentFont(draft.font_family);
    if (draft.western_font) pushRecentFont(draft.western_font);
    if (Object.keys(draft).length > 0) onApply(draft);
    onClose();
  };
  const chooseSize = (value: string) => {
    setSize(value);
    if (Number(value) >= 1 && Number(value) <= MAX_FONT_SIZE) change({ font_size: Number(value) });
  };
  const isFont = page === "font";
  const families = fontNames.map((id) => ({ id, label: id }));
  const metrics = (
    keys: readonly (
      | "indent_left"
      | "indent_right"
      | "indent_first"
      | "space_before"
      | "space_after"
      | "line_height"
    )[],
  ) => (
    <div className="mt-4 flex justify-between gap-2">
      {keys.map((key) => {
        const indent = key.startsWith("indent");
        const line = key === "line_height";
        const factor = indent ? UNIT_PT.mm : line ? 0.01 : 1;
        return (
          <NumberField
            key={key}
            label={name(key)}
            fixed={indent}
            mixed={mixed(key)}
            inlineUnit
            className="gap-2"
            suffix={indent ? "mm" : line ? "%" : "pt"}
            min={line ? 50 : key === "indent_first" ? -1000 : 0}
            max={line ? 400 : indent ? 1000 : 3000}
            step={line ? 10 : 1}
            precision={indent ? 2 : 1}
            value={(style[key] ?? (line ? 1 : 0)) / factor}
            onCommit={(value) => change({ [key]: value * factor })}
          />
        );
      })}
    </div>
  );
  return createPortal(
    <Modal
      centeredTitle
      title={name("title")}
      onClose={onClose}
      className={cn(
        "w-typeset max-w-full max-h-full overflow-auto rounded-lg text-menu",
        isFont ? "h-typeset-font" : "h-typeset-paragraph",
      )}
    >
      <div
        className="flex flex-1 flex-col px-6 pb-6 pt-2"
        onKeyDown={(e) => {
          if (
            e.key === "Enter" &&
            !e.nativeEvent.isComposing &&
            e.target instanceof HTMLInputElement &&
            e.target.type === "number"
          ) {
            e.preventDefault();
            save();
          }
        }}
      >
        <div
          role="tablist"
          aria-label={name("title")}
          className="flex h-7 shrink-0 divide-x divide-border overflow-hidden rounded-md border border-border"
        >
          {(["font", "paragraph"] as const).map((tab) => (
            <button
              key={tab}
              type="button"
              role="tab"
              aria-selected={tab === page}
              tabIndex={tab === page ? 0 : -1}
              className={cn(
                "flex-1 text-xs hover:bg-secondary",
                page === tab && "bg-muted font-semibold",
              )}
              onClick={() => setPage(tab)}
              onKeyDown={(e) => {
                if (e.key !== "ArrowRight" && e.key !== "ArrowLeft") return;
                e.preventDefault();
                setPage(isFont ? "paragraph" : "font");
                (e.currentTarget.parentElement?.children[isFont ? 1 : 0] as HTMLElement)?.focus();
              }}
            >
              {name(tab)}
            </button>
          ))}
        </div>
        {isFont ? (
          <div role="tabpanel" aria-label={name(page)} className="mt-2 grid grid-cols-2 gap-y-3">
            <div className="space-y-3">
              {(["font_family", "western_font"] as const).map((key) => (
                <div key={key}>
                  {name(key === "font_family" ? "cjk" : "western")}
                  <SheetCombo
                    longList
                    className="mt-2"
                    name={name(key === "font_family" ? "cjk" : "western")}
                    value={fontDisplayName(fonts, style[key] ?? "")}
                    mixedLabel={mixed(key) ? mixedLabel : undefined}
                    onPick={(value) => change({ [key]: value })}
                    options={
                      key === "western_font"
                        ? [{ id: "", label: name("default") }, ...families]
                        : families
                    }
                  />
                </div>
              ))}
            </div>
            <div className="flex gap-1.5 pl-2">
              <div className="min-w-0 flex-1">
                <label className="block text-menu">
                  {name("face")}
                  <input
                    className={cn(FIELD, "mt-2")}
                    value={faceDraft ?? face}
                    placeholder={face === "" ? mixedLabel : undefined}
                    onFocus={(e) => e.currentTarget.select()}
                    onChange={(e) => {
                      const value = e.target.value;
                      setFaceDraft(value);
                      const found = FACES.find(
                        (f) => f.toLowerCase() === value.trim().toLowerCase(),
                      );
                      if (found && found !== face) change(facePatch(found));
                    }}
                    onBlur={() => setFaceDraft(null)}
                    onKeyDown={(e) => {
                      if (e.nativeEvent.isComposing) return;
                      if (e.key === "Enter") {
                        e.preventDefault();
                        e.currentTarget.blur();
                      } else if (e.key === "ArrowDown" || e.key === "ArrowUp") {
                        e.preventDefault();
                        const next = FACES.indexOf(face) + (e.key === "ArrowDown" ? 1 : -1);
                        if (FACES[next]) pickFace(FACES[next]);
                      }
                    }}
                  />
                </label>
                <Presets name={name("faces")} values={FACES} selected={face} pick={pickFace} />
              </div>
              <div className="w-selection-action">
                <label className="block text-menu">
                  {name("size")}
                  <input
                    type="number"
                    min={1}
                    max={MAX_FONT_SIZE}
                    step="any"
                    className={cn(FIELD, "mt-2", !validSize && "border-destructive")}
                    aria-invalid={!validSize}
                    value={size}
                    placeholder={sizeDraft === null && size === "" ? mixedLabel : undefined}
                    onChange={(e) => chooseSize(e.target.value)}
                  />
                </label>
                <Presets
                  name={name("sizes")}
                  values={DIALOG_SIZES}
                  selected={size}
                  pick={chooseSize}
                />
              </div>
            </div>
            <fieldset className="text-menu">
              <legend>{name("effects")}</legend>
              {(["strike", "underline", "overline"] as const).map((key) => (
                <label key={key} className="mt-3.5 flex items-center gap-1">
                  <input
                    type="checkbox"
                    className="size-3 accent-primary"
                    ref={(node) => { if (node) node.indeterminate = mixed(key); }}
                    checked={!mixed(key) && !!style[key]}
                    onChange={(e) => change({ [key]: e.target.checked })}
                  />
                  {name(key)}
                </label>
              ))}
            </fieldset>
            <div className="pl-2 text-menu">
              {name("sample")}
              <div className="mt-2 flex h-typeset-preview w-full items-center overflow-auto rounded-md border border-border bg-background focus-within:border-primary">
                <div
                  ref={mountSample}
                  contentEditable="plaintext-only"
                  role="textbox"
                  aria-label={name("sample")}
                  onInput={(event) => {
                    sample.current = event.currentTarget.textContent ?? "";
                  }}
                  className="w-full break-all text-center leading-normal outline-none"
                  style={{
                    fontFamily: [style.western_font, style.font_family]
                      .filter(Boolean)
                      .map((f) => JSON.stringify(f))
                      .join(", "),
                    fontSize: style.font_size + "px",
                    fontStyle: style.italic ? "italic" : "normal",
                    fontWeight: style.bold ? "bold" : "normal",
                    textDecoration: [
                      style.strike && "line-through",
                      style.underline && "underline",
                      style.overline && "overline",
                    ]
                      .filter(Boolean)
                      .join(" "),
                  }}
                />
              </div>
            </div>
          </div>
        ) : (
          <div role="tabpanel" aria-label={name(page)} className="mt-4 text-menu">
            <fieldset>
              <legend>{name("align")}</legend>
              <div className="mt-4 flex items-center gap-2">
                {name("horizontal")}
                <SheetCombo<TextStyle["align"]>
                  className="w-1/2"
                  name={name("horizontal")}
                  value={style.align}
                  mixedLabel={mixed("align") ? mixedLabel : undefined}
                  onPick={(align) => change({ align })}
                  options={[
                    { id: "left", label: t("ribbon.menu.alignLeft") },
                    { id: "center", label: name("center") },
                    { id: "right", label: t("ribbon.menu.alignRight") },
                    { id: "justify", label: t("typeSpacing.justify") },
                  ]}
                />
              </div>
              <div className="mt-4 flex items-center gap-2">
                {name("vertical")}
                <SheetCombo<TextStyle["v_align"]>
                  className="w-1/2"
                  name={name("vertical")}
                  value={style.v_align}
                  mixedLabel={mixed("v_align") ? mixedLabel : undefined}
                  onPick={(v_align) => change({ v_align })}
                  options={[
                    { id: "top", label: t("ribbon.menu.alignTop") },
                    { id: "middle", label: name("center") },
                    { id: "bottom", label: t("ribbon.menu.alignBottom") },
                  ]}
                />
              </div>
            </fieldset>
            <fieldset className="mt-6">
              <legend>{name("indent")}</legend>
              {metrics(["indent_left", "indent_right", "indent_first"])}
            </fieldset>
            <fieldset className="mt-6">
              <legend>{name("space")}</legend>
              {metrics(["space_before", "space_after", "line_height"])}
            </fieldset>
          </div>
        )}
        <div className="mt-auto flex justify-end gap-4 pt-3">
          <Button size="sm" variant="secondary" className="w-selection-action" onClick={onClose}>
            {t("common.cancel")}
          </Button>
          <Button size="sm" className="w-selection-action" disabled={!validSize} onClick={save}>
            {t("common.confirm")}
          </Button>
        </div>
      </div>
    </Modal>,
    document.body,
  );
}
