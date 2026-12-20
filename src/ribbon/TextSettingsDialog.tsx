import { useCallback, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useTranslation } from "react-i18next";
import { Modal } from "@/components/ui/Modal";
import { NumberField } from "@/components/ui/NumberField";
import { Button } from "@/components/ui/button";
import { fontDisplayName, pushRecentFont } from "@/lib/recentFonts";
import { UNIT_PT } from "@/lib/rulerUnits";
import { cn } from "@/lib/utils";
import type { TextStyle } from "@/lib/types/bindings/TextStyle";
import type { TextStylePatch } from "@/lib/types/bindings/TextStylePatch";
import { FONT_SIZES, MAX_FONT_SIZE } from "./fontGroup";

const FACES = ["Regular", "Bold", "Italic", "Bold Italic"];
const FIELD =
  "h-6 min-w-0 w-full rounded-md border border-border bg-background px-1.5 text-menu focus:border-primary focus:outline-none";
type Changes = Partial<Omit<TextStyle, "highlight" | "list_format">>;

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
  fonts,
  onApply,
  onClose,
}: {
  initial: TextStyle;
  fonts: string[];
  onApply: (patch: Partial<TextStylePatch>) => void;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const name = (key: string) => t(`ribbon.typeset.${key}`);
  const [page, setPage] = useState<"font" | "paragraph">("font");
  const [draft, setDraft] = useState<Changes>({});
  const change = (patch: Changes) => setDraft((prev) => ({ ...prev, ...patch }));
  const sample = useRef("AaBbYyZz");
  const mountSample = useCallback((node: HTMLDivElement | null) => {
    if (node) node.textContent = sample.current;
  }, []);
  const [size, setSize] = useState(String(initial.font_size));
  const style = { ...initial, ...draft };
  const face = FACES[Number(style.bold) + 2 * Number(style.italic)];
  const pickFace = (value: string) =>
    change({ bold: value.includes("Bold"), italic: value.includes("Italic") });
  const validSize = Number(size) >= 1 && Number(size) <= MAX_FONT_SIZE;
  const fontNames = Array.from(
    new Set([
      fontDisplayName(fonts, initial.font_family),
      fontDisplayName(fonts, initial.western_font ?? ""),
      ...fonts,
    ].filter(Boolean)),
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
  const sizeOptions = Array.from(new Set([...FONT_SIZES, 13, initial.font_size]))
    .sort((a, b) => a - b)
    .map(String);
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
            inlineUnit
            className="gap-2"
            suffix={indent ? "mm" : line ? "%" : "pt"}
            min={line ? 50 : key === "indent_first" ? -1000 : 0}
            max={line ? 400 : indent ? 1000 : 3000}
            step={indent ? 0.1 : 1}
            precision={indent ? 2 : 1}
            value={(style[key] ?? 0) / factor}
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
          <div
            role="tabpanel"
            aria-label={name(page)}
            className="mt-2 grid grid-cols-2 gap-x-2 gap-y-3"
          >
            <div className="space-y-4 pr-1">
              {(["font_family", "western_font"] as const).map((key) => (
                <label key={key} className="block text-xs">
                  {name(key === "font_family" ? "cjk" : "western")}
                  <select
                    className={cn(FIELD, "mt-2")}
                    value={fontDisplayName(fonts, style[key] ?? "")}
                    onChange={(e) => change({ [key]: e.target.value })}
                  >
                    {key === "western_font" && <option value="">{name("default")}</option>}
                    {fontNames.map((font) => (
                      <option key={font} value={font}>
                        {font}
                      </option>
                    ))}
                  </select>
                </label>
              ))}
            </div>
            <div className="flex gap-1.5 pl-1">
              <div className="min-w-0 flex-1">
                <label className="block text-xs">
                  {name("face")}
                  <select
                    className={cn(FIELD, "mt-2 appearance-none")}
                    value={face}
                    onChange={(e) => pickFace(e.target.value)}
                  >
                    {FACES.map((f) => (
                      <option key={f}>{f}</option>
                    ))}
                  </select>
                </label>
                <Presets name={name("faces")} values={FACES} selected={face} pick={pickFace} />
              </div>
              <div className="w-selection-action">
                <label className="block text-xs">
                  {name("size")}
                  <input
                    type="number"
                    min={1}
                    max={MAX_FONT_SIZE}
                    step="any"
                    className={cn(FIELD, "mt-2", !validSize && "border-destructive")}
                    aria-invalid={!validSize}
                    value={size}
                    onChange={(e) => chooseSize(e.target.value)}
                  />
                </label>
                <Presets
                  name={name("sizes")}
                  values={sizeOptions}
                  selected={size}
                  pick={chooseSize}
                />
              </div>
            </div>
            <fieldset className="text-xs">
              <legend>{name("effects")}</legend>
              {(["strike", "underline", "overline"] as const).map((key) => (
                <label key={key} className="mt-4 flex items-center gap-1">
                  <input
                    type="checkbox"
                    className="size-3 accent-primary"
                    checked={!!style[key]}
                    onChange={(e) => change({ [key]: e.target.checked })}
                  />
                  {name(key)}
                </label>
              ))}
            </fieldset>
            <div className="pl-1 text-xs">
              {name("sample")}
              <div className="mt-2 flex h-32 w-full items-center overflow-auto rounded-md border border-border bg-background focus-within:border-primary">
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
          <div role="tabpanel" aria-label={name(page)} className="mt-4 text-xs">
            <fieldset>
              <legend>{name("align")}</legend>
              <label className="mt-4 flex items-center gap-2">
                {name("horizontal")}
                <select
                  className={cn(FIELD, "w-1/2")}
                  value={style.align}
                  onChange={(e) => change({ align: e.target.value as TextStyle["align"] })}
                >
                  <option value="left">{t("ribbon.menu.alignLeft")}</option>
                  <option value="center">{name("center")}</option>
                  <option value="right">{t("ribbon.menu.alignRight")}</option>
                </select>
              </label>
              <label className="mt-4 flex items-center gap-2">
                {name("vertical")}
                <select
                  className={cn(FIELD, "w-1/2")}
                  value={style.v_align}
                  onChange={(e) => change({ v_align: e.target.value as TextStyle["v_align"] })}
                >
                  <option value="top">{t("ribbon.menu.alignTop")}</option>
                  <option value="middle">{name("center")}</option>
                  <option value="bottom">{t("ribbon.menu.alignBottom")}</option>
                </select>
              </label>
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
