import { useState } from "react";
import { useTranslation } from "react-i18next";

import { Icon } from "@/components/icons/Icon";
import { cn } from "@/lib/utils";

/** 右侧面板顶部的标签：两个等宽，选中项品牌蓝文字 + 2px 下划线。 */
function PanelTab({
  label,
  selected,
  onSelect,
}: {
  label: string;
  selected: boolean;
  onSelect: () => void;
}) {
  return (
    <button
      type="button"
      role="tab"
      aria-selected={selected}
      onClick={onSelect}
      className={cn(
        "relative flex h-full flex-1 items-center justify-center text-xs",
        selected ? "font-medium text-primary" : "text-foreground",
      )}
    >
      {label}
      {selected && <span className="absolute inset-x-6 bottom-0 h-0.5 rounded-full bg-primary" />}
    </button>
  );
}

function SearchBox({ placeholder }: { placeholder: string }) {
  return (
    <label className="flex h-7 items-center gap-1.5 rounded-sm border border-border px-2 text-tertiary focus-within:border-primary">
      <Icon name="search" size={14} />
      <input
        type="search"
        placeholder={placeholder}
        aria-label={placeholder}
        className="min-w-0 flex-1 bg-transparent text-xs text-foreground outline-none placeholder:text-tertiary"
      />
    </label>
  );
}

/** 填充色板：白、黑与几档品牌蓝（走令牌，不引入新色值）。 */
const FILL_SWATCHES = [
  "bg-background",
  "bg-foreground",
  "bg-muted",
  "bg-accent",
  "bg-primary/40",
  "bg-primary/70",
  "bg-primary",
];

/** 操作指南面板：指南 / 快捷键两个标签。 */
export function GuidePanel() {
  const { t } = useTranslation();
  const [tab, setTab] = useState<"guide" | "shortcuts">("guide");
  const shortcutIds = ["new", "undo", "redo", "copy", "paste", "selectAll"];
  return (
    <div className="flex min-h-0 w-full flex-col">
      <div role="tablist" className="grid h-8 shrink-0 grid-cols-2">
        <PanelTab
          label={t("panel.guide")}
          selected={tab === "guide"}
          onSelect={() => setTab("guide")}
        />
        <PanelTab
          label={t("panel.shortcuts")}
          selected={tab === "shortcuts"}
          onSelect={() => setTab("shortcuts")}
        />
      </div>
      <div className="px-4 pt-3">
        <SearchBox placeholder={t("panel.search")} />
      </div>
      {tab === "guide" ? (
        <div className="px-4">
          <div className="flex h-8 items-center gap-1 text-muted-foreground">
            <Icon name="home" size={14} />
            <Icon name="chevronRight" size={10} className="text-tertiary" />
          </div>
          <h3 className="text-base font-semibold text-foreground">{t("panel.howToTitle")}</h3>
          <ul className="mt-3 space-y-2 text-sm text-foreground">
            {["howToFromTemplate", "howToFromScratch", "howToSwimlane"].map((id) => (
              <li key={id} className="flex items-center gap-2">
                <span className="h-1 w-1 shrink-0 rounded-full bg-foreground" />
                {t(`panel.${id}`)}
              </li>
            ))}
          </ul>
        </div>
      ) : (
        <dl className="grid grid-cols-[1fr_auto] gap-x-4 gap-y-2 px-4 pt-3 text-xs text-foreground">
          {shortcutIds.map((id) => [
            <dt key={`${id}.label`}>{t(`panel.shortcut.${id}`)}</dt>,
            <dd key={`${id}.keys`} className="text-right text-muted-foreground">
              {t(`panel.keys.${id}`)}
            </dd>,
          ])}
        </dl>
      )}
    </div>
  );
}

/** 样式面板：三个标签（样式 / 页面 / 主题）。静态外壳阶段只呈现分区骨架；选中图形后的控件在画布交互阶段接入。 */
export function StylePanel() {
  const { t } = useTranslation();
  const tabs = ["style", "page", "theme"] as const;
  return (
    <div className="flex min-h-0 w-full flex-col">
      <div role="tablist" className="grid h-8 shrink-0 grid-cols-3">
        {tabs.map((id, index) => (
          <PanelTab
            key={id}
            label={t(`panel.${id}`)}
            selected={index === 0}
            onSelect={() => undefined}
          />
        ))}
      </div>
      <div className="px-4 pt-3">
        <p className="rounded-md bg-secondary px-3 py-2 text-xs text-muted-foreground">
          {t("panel.noSelection")}
        </p>
        {(["fill", "line", "shadow"] as const).map((id) => (
          <section key={id} className="mt-4">
            <h3 className="text-xs font-medium text-foreground">{t(`panel.${id}`)}</h3>
            {id === "fill" ? (
              <div className="mt-2 flex gap-1.5">
                {FILL_SWATCHES.map((cls) => (
                  <span key={cls} className={cn("h-6 w-6 rounded-sm border border-border", cls)} />
                ))}
              </div>
            ) : (
              <div className="mt-2 flex gap-1.5">
                {[0, 1, 2].map((i) => (
                  <span
                    key={i}
                    className="h-6 w-10 rounded-sm border border-border bg-background"
                  />
                ))}
              </div>
            )}
          </section>
        ))}
      </div>
    </div>
  );
}
