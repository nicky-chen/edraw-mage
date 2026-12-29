import { fontDisplayName } from "@/lib/recentFonts";
import { useId, type ReactNode } from "react";
import { useTranslation } from "react-i18next";

import { Icon } from "@/components/icons/Icon";
import { NumberField } from "@/components/ui/NumberField";
import documentColors from "@/lib/documentColors.json";
import { PAGE_PRESETS } from "@/lib/pageSizes";
import { ARROWHEADS } from "@/lib/styleOptions";
import type { ConnectorKind } from "@/lib/types/bindings/ConnectorKind";
import type { DashStyle } from "@/lib/types/bindings/DashStyle";
import type { DefaultConnectorSettings } from "@/lib/types/bindings/DefaultConnectorSettings";
import type { DefaultPageSettings } from "@/lib/types/bindings/DefaultPageSettings";
import type { DefaultShapeSettings } from "@/lib/types/bindings/DefaultShapeSettings";
import type { DefaultTextSettings } from "@/lib/types/bindings/DefaultTextSettings";
import { LANGUAGES, type Language } from "@/i18n";
import { cn } from "@/lib/utils";

/** 字号的可设范围（pt）。 */
const MIN_FONT_SIZE = 1;
const MAX_FONT_SIZE = 400;
/** 连接线线宽的可设范围（pt）。 */
const MIN_LINE_WIDTH = 0;
const MAX_LINE_WIDTH = 20;
/** 撤销层数的可设范围，与引擎一致。 */
const MIN_HISTORY_LIMIT = 1;
const MAX_HISTORY_LIMIT = 1000;

const LANGUAGE_NAME_KEY: Record<Language, string> = {
  zh: "languageZh",
  "zh-TW": "languageZhTW",
  en: "languageEn",
};

const CONNECTOR_KINDS: ConnectorKind[] = ["straight", "curved", "orthogonal", "freehand"];
const DASHES: Array<{ value: DashStyle; id: string }> = [
  { value: "solid", id: "dashSolid" },
  { value: "dash", id: "dashDashed" },
  { value: "dot", id: "dashDotted" },
  { value: "dash_dot", id: "dashDashDot" },
];

/** 一行设置：左边字段名，右边控件；`hint` 是控件下面的一句弱文字说明。 */
function SettingRow({
  label,
  hint,
  labelId,
  children,
}: {
  label: string;
  hint?: string;
  /** 字段名元素的 id，给控件的 `aria-labelledby` 用。 */
  labelId: string;
  children: ReactNode;
}) {
  return (
    <div className="mt-5 grid grid-cols-[8rem_1fr] gap-x-3 gap-y-1 first:mt-0">
      <span id={labelId} className="text-xs leading-6 text-foreground">
        {label}
      </span>
      <div>{children}</div>
      {hint && <p className="col-start-2 text-xs text-tertiary">{hint}</p>}
    </div>
  );
}

/** 互斥的几个选项（线型 / 箭头 / 虚线 / 纸型 / 方向）。 */
function ChoiceGroup<T extends string>({
  label,
  hint,
  options,
  value,
  onPick,
}: {
  label: string;
  hint?: string;
  options: Array<{ value: T; label: string }>;
  value: T;
  onPick: (value: T) => void;
}) {
  const labelId = useId();
  return (
    <SettingRow label={label} hint={hint} labelId={labelId}>
      <div role="radiogroup" aria-labelledby={labelId} className="flex flex-wrap gap-1">
        {options.map((option) => {
          const selected = option.value === value;
          return (
            <button
              key={option.value}
              type="button"
              role="radio"
              aria-checked={selected}
              onClick={() => onPick(option.value)}
              className={cn(
                "rounded-sm border px-2 py-0.5 text-xs text-foreground hover:border-primary",
                selected && "border-primary bg-accent text-primary",
              )}
            >
              {option.label}
            </button>
          );
        })}
      </div>
    </SettingRow>
  );
}

/** 色板（文档色）。当前值不在色板里时在下面照样显示出来，不会看起来像没选中。 */
function ColorSwatches({
  label,
  hint,
  value,
  onPick,
}: {
  label: string;
  hint?: string;
  value: string;
  onPick: (color: string) => void;
}) {
  const { t } = useTranslation();
  const labelId = useId();
  const inPalette = documentColors.palette.some(
    (color) => color.toLowerCase() === value.toLowerCase(),
  );
  return (
    <SettingRow label={label} hint={hint} labelId={labelId}>
      <div role="radiogroup" aria-labelledby={labelId} className="grid w-fit grid-cols-10 gap-1">
        {documentColors.palette.map((color) => {
          const selected = color.toLowerCase() === value.toLowerCase();
          return (
            <button
              key={color}
              type="button"
              role="radio"
              aria-checked={selected}
              aria-label={color}
              title={color}
              onClick={() => onPick(color)}
              className={cn(
                "h-5 w-5 rounded-sm border hover:ring-1 hover:ring-primary",
                selected ? "border-primary" : "border-border",
              )}
            >
              <span className="block h-full w-full rounded-sm" style={{ backgroundColor: color }} />
            </button>
          );
        })}
      </div>
      {!inPalette && (
        <p className="mt-1.5 flex items-center gap-1.5 text-xs text-muted-foreground">
          <span
            className="h-3 w-3 rounded-sm border border-border"
            style={{ backgroundColor: value }}
          />
          {t("settings.currentColor", { color: value })}
        </p>
      )}
    </SettingRow>
  );
}

/** 加粗 / 斜体 / 下划线三个开关按钮。 */
function TextStyleToggles({
  text,
  onChange,
}: {
  text: DefaultTextSettings;
  onChange: (patch: Partial<DefaultTextSettings>) => void;
}) {
  const { t } = useTranslation();
  const labelId = useId();
  const fields: Array<{
    key: "bold" | "italic" | "underline";
    label: string;
    active: boolean;
    toggle: () => void;
  }> = [
    {
      key: "bold",
      label: t("settings.bold"),
      active: text.bold,
      toggle: () => onChange({ bold: !text.bold }),
    },
    {
      key: "italic",
      label: t("settings.italic"),
      active: text.italic,
      toggle: () => onChange({ italic: !text.italic }),
    },
    {
      key: "underline",
      label: t("settings.underline"),
      active: text.underline,
      toggle: () => onChange({ underline: !text.underline }),
    },
  ];
  return (
    <SettingRow label={t("settings.textStyle")} labelId={labelId}>
      <div role="group" aria-labelledby={labelId} className="flex gap-1">
        {fields.map((field) => (
          <button
            key={field.key}
            type="button"
            title={field.label}
            aria-label={field.label}
            aria-pressed={field.active}
            onClick={field.toggle}
            className={cn(
              "flex h-6 w-7 items-center justify-center rounded-sm border border-border text-foreground hover:border-primary",
              field.active && "border-primary bg-accent text-primary",
            )}
          >
            <Icon name={field.key} size={14} />
          </button>
        ))}
      </div>
    </SettingRow>
  );
}

/** 常规：语言（切换立即生效，记在本地）、撤销层数与手绘笔迹平滑。 */
export function GeneralSection({
  currentLanguage,
  onPickLanguage,
  historyLimit,
  onHistoryLimit,
  freehandSmoothing,
  onFreehandSmoothing,
  mcpEnabled,
  onMcpEnabled,
  mcpToken,
}: {
  currentLanguage: Language;
  onPickLanguage: (language: Language) => void;
  /** 还没读到设置时为 null（撤销层数那一行先禁用）。 */
  historyLimit: number | null;
  onHistoryLimit: (limit: number) => void;
  /** 手绘笔迹平滑开关；还没读到设置时为 null。 */
  freehandSmoothing: boolean | null;
  onFreehandSmoothing: (on: boolean) => void;
  /** 外部 agent（MCP）开关；还没读到设置时为 null。 */
  mcpEnabled: boolean | null;
  onMcpEnabled: (on: boolean) => void;
  /** 打开后生成的访问令牌（保存在应用设置里）。 */
  mcpToken?: string | null;
}) {
  const { t } = useTranslation();
  const languageId = useId();
  return (
    <div>
      <SettingRow
        label={t("settings.language")}
        hint={t("settings.languageHint")}
        labelId={languageId}
      >
        <div role="radiogroup" aria-labelledby={languageId} className="flex flex-col gap-1">
          {LANGUAGES.map((language) => {
            const selected = language === currentLanguage;
            return (
              <button
                key={language}
                type="button"
                role="radio"
                aria-checked={selected}
                lang={language === "zh" ? "zh-CN" : language}
                onClick={() => onPickLanguage(language)}
                className={cn(
                  "flex h-8 w-48 items-center gap-2 rounded-md border px-3 text-left text-xs",
                  selected
                    ? "border-primary bg-accent text-primary"
                    : "border-border text-foreground hover:bg-secondary",
                )}
              >
                <span
                  className={cn(
                    "h-3 w-3 shrink-0 rounded-full border",
                    selected
                      ? "border-primary bg-primary"
                      : "border-muted-foreground/50 bg-background",
                  )}
                />
                {t(`settings.${LANGUAGE_NAME_KEY[language]}`)}
              </button>
            );
          })}
        </div>
      </SettingRow>
      <div className="mt-5 grid grid-cols-[8rem_1fr] gap-x-3 gap-y-1">
        <span className="text-xs leading-6 text-foreground">{t("settings.historyLimit")}</span>
        {historyLimit === null ? (
          <p className="text-xs leading-6 text-tertiary">{t("settings.loading")}</p>
        ) : (
          <NumberField
            label={t("settings.historyLimit")}
            value={historyLimit}
            min={MIN_HISTORY_LIMIT}
            max={MAX_HISTORY_LIMIT}
            onCommit={onHistoryLimit}
          />
        )}
        <p className="col-start-2 text-xs text-tertiary">{t("settings.historyHint")}</p>
      </div>
      <div className="mt-5 grid grid-cols-[8rem_1fr] gap-x-3 gap-y-1">
        <span className="text-xs leading-6 text-foreground">{t("settings.freehandSmoothing")}</span>
        {freehandSmoothing === null ? (
          <p className="text-xs leading-6 text-tertiary">{t("settings.loading")}</p>
        ) : (
          <label className="flex h-6 items-center gap-2 text-xs text-foreground">
            <input
              type="checkbox"
              aria-label={t("settings.freehandSmoothing")}
              className="size-3.5 accent-primary"
              checked={freehandSmoothing}
              onChange={(event) => onFreehandSmoothing(event.target.checked)}
            />
            {t("settings.freehandSmoothingOn")}
          </label>
        )}
        <p className="col-start-2 text-xs text-tertiary">{t("settings.freehandSmoothingHint")}</p>
      </div>
      <div className="mt-5 grid grid-cols-[8rem_1fr] gap-x-3 gap-y-1">
        <span className="text-xs leading-6 text-foreground">{t("settings.mcp")}</span>
        {mcpEnabled === null ? (
          <p className="text-xs leading-6 text-tertiary">{t("settings.loading")}</p>
        ) : (
          <label className="flex h-6 items-center gap-2 text-xs text-foreground">
            <input
              type="checkbox"
              aria-label={t("settings.mcp")}
              className="size-3.5 accent-primary"
              checked={mcpEnabled}
              onChange={(event) => onMcpEnabled(event.target.checked)}
            />
            {t("settings.mcpOn")}
          </label>
        )}
        <p className="col-start-2 text-xs text-tertiary">{t("settings.mcpHint")}</p>
        {mcpEnabled && (
          <div className="col-start-2 flex flex-col gap-1 text-xs text-muted-foreground">
            <code>{t("settings.mcpEndpoint")}</code>
            {mcpToken ? (
              <code data-mcp-token={mcpToken} className="select-all break-all">
                {t("settings.mcpToken", { token: mcpToken })}
              </code>
            ) : (
              <span>{t("settings.mcpTokenPending")}</span>
            )}
          </div>
        )}
      </div>
    </div>
  );
}

/** 默认文本：字体、字号、颜色与加粗 / 斜体 / 下划线。 */
export function TextSection({
  text,
  onChange,
  fonts,
  onLoadFonts,
}: {
  text: DefaultTextSettings;
  onChange: (patch: Partial<DefaultTextSettings>) => void;
  /** 系统字体族；第一次打开字体列表时才取，取到之前是空数组。 */
  fonts: string[];
  onLoadFonts: () => void;
}) {
  const { t } = useTranslation();
  const fontId = useId();
  const current = fontDisplayName(fonts, text.font_family);
  return (
    <div>
      <div className="grid grid-cols-[8rem_1fr] gap-x-3 gap-y-1">
        <label htmlFor={fontId} className="text-xs leading-6 text-foreground">
          {t("settings.fontFamily")}
        </label>
        <select
          id={fontId}
          value={current}
          // 系统字体列表第一次展开时才取
          onPointerDown={onLoadFonts}
          onFocus={onLoadFonts}
          onChange={(event) => onChange({ font_family: event.target.value })}
          className="h-6 w-56 rounded-sm border border-border bg-background px-1.5 text-xs text-foreground outline-none focus:border-primary"
        >
          {/* 当前字体不在系统字体列表里（系统没装、或列表还没取到）也要有一项，免得下拉显示空白 */}
          {current && !fonts.includes(current) && (
            <option value={text.font_family}>{text.font_family}</option>
          )}
          {fonts.map((name) => (
            <option key={name} value={name}>
              {name}
            </option>
          ))}
        </select>
        <p className="col-start-2 text-xs text-tertiary">{t("settings.textHint")}</p>
      </div>
      <div className="mt-5 grid grid-cols-[8rem_1fr] gap-x-3 gap-y-1">
        <span className="text-xs leading-6 text-foreground">{t("settings.fontSize")}</span>
        <NumberField
          label={t("settings.fontSize")}
          value={text.font_size}
          min={MIN_FONT_SIZE}
          max={MAX_FONT_SIZE}
          onCommit={(font_size) => onChange({ font_size })}
        />
      </div>
      <ColorSwatches
        label={t("settings.fontColor")}
        value={text.color}
        onPick={(color) => onChange({ color })}
      />
      <TextStyleToggles text={text} onChange={onChange} />
    </div>
  );
}

/** 默认形状：新图形的填充色与线条色。 */
export function ShapeSection({
  shape,
  onChange,
}: {
  shape: DefaultShapeSettings;
  onChange: (patch: Partial<DefaultShapeSettings>) => void;
}) {
  const { t } = useTranslation();
  return (
    <div>
      <ColorSwatches
        label={t("settings.fillColor")}
        hint={t("settings.shapeHint")}
        value={shape.fill_color}
        onPick={(fill_color) => onChange({ fill_color })}
      />
      <ColorSwatches
        label={t("settings.strokeColor")}
        value={shape.stroke_color}
        onPick={(stroke_color) => onChange({ stroke_color })}
      />
    </div>
  );
}

/** 默认连接线：线型、终点箭头、线宽、虚线。 */
export function ConnectorSection({
  connector,
  onChange,
}: {
  connector: DefaultConnectorSettings;
  onChange: (patch: Partial<DefaultConnectorSettings>) => void;
}) {
  const { t } = useTranslation();
  const kindOptions = CONNECTOR_KINDS.map((kind) => ({
    value: kind,
    label: t(`panel.option.connectorKind.${kind}`),
  }));
  const arrowOptions = ARROWHEADS.map(({ value: arrow }) => ({
    value: arrow,
    label: t(`panel.option.arrow.${arrow}`),
  }));
  const dashOptions = DASHES.map((dash) => ({
    value: dash.value,
    label: t(`panel.option.${dash.id}`),
  }));
  return (
    <div>
      <ChoiceGroup
        label={t("settings.connectorKind")}
        hint={t("settings.connectorHint")}
        options={kindOptions}
        value={connector.kind}
        onPick={(kind) => onChange({ kind })}
      />
      <ChoiceGroup
        label={t("settings.endArrow")}
        options={arrowOptions}
        value={connector.end_arrow}
        onPick={(end_arrow) => onChange({ end_arrow })}
      />
      <div className="mt-5 grid grid-cols-[8rem_1fr] gap-x-3 gap-y-1">
        <span className="text-xs leading-6 text-foreground">{t("settings.lineWidth")}</span>
        <NumberField
          label={t("settings.lineWidth")}
          value={connector.width}
          min={MIN_LINE_WIDTH}
          max={MAX_LINE_WIDTH}
          onCommit={(width) => onChange({ width })}
        />
      </div>
      <ChoiceGroup
        label={t("settings.dash")}
        options={dashOptions}
        value={connector.dash}
        onPick={(dash) => onChange({ dash })}
      />
    </div>
  );
}

/** 默认页面：新文档与「加页」的纸型和方向。 */
export function PageSection({
  page,
  onChange,
}: {
  page: DefaultPageSettings;
  onChange: (patch: Partial<DefaultPageSettings>) => void;
}) {
  const { t } = useTranslation();
  return (
    <div>
      <ChoiceGroup
        label={t("settings.pageSize")}
        hint={t("settings.pageHint")}
        options={PAGE_PRESETS.map(({ id }) => ({ value: id, label: id }))}
        value={page.size}
        onPick={(size) => onChange({ size })}
      />
      <ChoiceGroup
        label={t("settings.orientation")}
        options={[
          { value: "landscape", label: t("settings.landscape") },
          { value: "portrait", label: t("settings.portrait") },
        ]}
        value={page.orientation}
        onPick={(orientation) => onChange({ orientation })}
      />
    </div>
  );
}
