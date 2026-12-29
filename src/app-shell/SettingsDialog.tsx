import { AiPreferences } from "@/components/LocalAi";
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
} from "react";
import { useTranslation } from "react-i18next";

import { Button } from "@/components/ui/button";
import { Modal } from "@/components/ui/Modal";
import { changeLanguage, type Language } from "@/i18n";
import defaultSettings from "@/lib/defaultSettings.json";
import { appSettingsGet, appSettingsSet, fontFamilies } from "@/lib/ipc";
import type { AppSettings } from "@/lib/types/bindings/AppSettings";
import type { DefaultConnectorSettings } from "@/lib/types/bindings/DefaultConnectorSettings";
import type { DefaultPageSettings } from "@/lib/types/bindings/DefaultPageSettings";
import type { DefaultShapeSettings } from "@/lib/types/bindings/DefaultShapeSettings";
import type { DefaultTextSettings } from "@/lib/types/bindings/DefaultTextSettings";
import { cn } from "@/lib/utils";

import {
  ConnectorSection,
  GeneralSection,
  PageSection,
  ShapeSection,
  TextSection,
} from "./settingsSections";

/** 设置分组，顺序即左侧导航的顺序。 */
const SECTIONS = ["general", "text", "shape", "connector", "page", "ai"] as const;
type SectionId = (typeof SECTIONS)[number];

/** 出厂默认值（「恢复默认」用）：与引擎那边的默认值是同一组，Rust 测试钉着两边一致。 */
const DEFAULT_SETTINGS = defaultSettings as AppSettings;

function describeError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * 数字输入框里的 Esc 是「放弃这个框里没提交的输入」（`NumberField` 自己处理），不冒泡到
 * 对话框那一层——否则按一下 Esc 连整个对话框一起取消，别的分组里改好的草稿也跟着丢了。
 */
function keepEscapeInsideInputs(event: KeyboardEvent<HTMLElement>) {
  if (event.key === "Escape" && event.target instanceof HTMLInputElement) {
    event.stopPropagation();
  }
}

/** 出厂默认值的一份副本（草稿里的嵌套对象始终是新造的，不去改这份常量）。 */
function defaultsCopy(): AppSettings {
  return {
    text: { ...DEFAULT_SETTINGS.text },
    shape: { ...DEFAULT_SETTINGS.shape },
    connector: { ...DEFAULT_SETTINGS.connector },
    page: { ...DEFAULT_SETTINGS.page },
    history_limit: DEFAULT_SETTINGS.history_limit,
    freehand_smoothing: DEFAULT_SETTINGS.freehand_smoothing,
    mcp_enabled: DEFAULT_SETTINGS.mcp_enabled,
  };
}

/**
 * 「选项」对话框：左侧分组导航（常规 / 默认文本 / 默认形状 / 默认连接线 / 默认页面），
 * 底部「恢复默认」「取消」「确定」。
 *
 * 编辑先落在本地草稿上：点「确定」才写库并生效，点「取消」（Esc、点遮罩、右上角关闭都算取消）
 * 丢弃草稿。语言是例外——它记在浏览器本地、不进数据库，切换立即生效（界面语言要在引擎起来之前
 * 就能读到）。
 */
export function SettingsDialog({
  open,
  onClose,
  onSaved,
}: {
  open: boolean;
  onClose: () => void;
  onSaved?: () => void;
}) {
  // 关着就不渲染：每次打开都重新挂载下面的主体，草稿、错误、所在分组都从头来
  if (!open) return null;
  return <SettingsDialogBody onClose={onClose} onSaved={onSaved} />;
}

function SettingsDialogBody({ onClose, onSaved }: { onClose: () => void; onSaved?: () => void }) {
  const { t, i18n } = useTranslation();
  const [section, setSection] = useState<SectionId>("general");
  /** 本地草稿；null 表示还没从后端读回来。 */
  const [draft, setDraft] = useState<AppSettings | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  /** 系统字体族；第一次打开字体列表时才取，取到之前是空数组。 */
  const [fonts, setFonts] = useState<string[]>([]);
  const fontsRequested = useRef(false);

  const load = useCallback(() => {
    let alive = true;
    appSettingsGet().then(
      (settings) => {
        if (alive) setDraft(settings);
      },
      (error: unknown) => {
        if (alive) setLoadError(describeError(error));
      },
    );
    return () => {
      alive = false;
    };
  }, []);
  useEffect(() => load(), [load]);

  const retry = () => {
    setLoadError(null);
    load();
  };

  const loadFonts = useCallback(() => {
    if (fontsRequested.current) return;
    fontsRequested.current = true;
    fontFamilies().then(setFonts, () => {
      // 没取到（或被挡回来）：下次打开列表再试
      fontsRequested.current = false;
    });
  }, []);

  const setText = (patch: Partial<DefaultTextSettings>) =>
    setDraft((current) =>
      current ? { ...current, text: { ...current.text, ...patch } } : current,
    );
  const setShape = (patch: Partial<DefaultShapeSettings>) =>
    setDraft((current) =>
      current ? { ...current, shape: { ...current.shape, ...patch } } : current,
    );
  const setConnector = (patch: Partial<DefaultConnectorSettings>) =>
    setDraft((current) =>
      current ? { ...current, connector: { ...current.connector, ...patch } } : current,
    );
  const setPage = (patch: Partial<DefaultPageSettings>) =>
    setDraft((current) =>
      current ? { ...current, page: { ...current.page, ...patch } } : current,
    );
  const setHistoryLimit = (history_limit: number) =>
    setDraft((current) =>
      current ? { ...current, history_limit: Math.round(history_limit) } : current,
    );
  const setFreehandSmoothing = (on: boolean) =>
    setDraft((current) => (current ? { ...current, freehand_smoothing: on } : current));
  const setMcpEnabled = (on: boolean) =>
    setDraft((current) => (current ? { ...current, mcp_enabled: on } : current));

  const confirm = async () => {
    if (!draft || saving) return;
    setSaving(true);
    setSaveError(null);
    try {
      await appSettingsSet(draft);
      onSaved?.();
      onClose();
    } catch (error) {
      // 写库失败就留在这里：草稿还在，错误给出来，用户可以重试或取消
      setSaveError(t("settings.saveFailed", { reason: describeError(error) }));
    } finally {
      setSaving(false);
    }
  };

  let content: ReactNode;
  if (loadError) {
    content = (
      <div className="mt-5 flex items-center gap-3 text-xs text-foreground">
        <span role="alert">{t("settings.loadFailed", { reason: loadError })}</span>
        <Button size="sm" variant="outline" onClick={retry}>
          {t("settings.retry")}
        </Button>
      </div>
    );
  } else if (!draft) {
    // 设置还没读回来：语言不依赖后端，照常可切；其余分组先显示「正在读取」
    content =
      section === "general" ? (
        <GeneralSection
          currentLanguage={i18n.language as Language}
          onPickLanguage={(language) => void changeLanguage(language)}
          historyLimit={null}
          onHistoryLimit={() => undefined}
          freehandSmoothing={null}
          onFreehandSmoothing={() => undefined}
          mcpEnabled={null}
          onMcpEnabled={() => undefined}
        />
      ) : (
        <p role="status" className="mt-5 text-xs text-tertiary">
          {t("settings.loading")}
        </p>
      );
  } else {
    const shared = {
      currentLanguage: i18n.language as Language,
      onPickLanguage: (language: Language) => void changeLanguage(language),
    };
    switch (section) {
      case "general":
        content = (
          <GeneralSection
            {...shared}
            historyLimit={draft.history_limit}
            onHistoryLimit={setHistoryLimit}
            freehandSmoothing={draft.freehand_smoothing}
            onFreehandSmoothing={setFreehandSmoothing}
            mcpEnabled={draft.mcp_enabled}
            onMcpEnabled={setMcpEnabled}
            mcpToken={draft.mcp_token}
          />
        );
        break;
      case "text":
        content = (
          <TextSection text={draft.text} onChange={setText} fonts={fonts} onLoadFonts={loadFonts} />
        );
        break;
      case "shape":
        content = <ShapeSection shape={draft.shape} onChange={setShape} />;
        break;
      case "connector":
        content = <ConnectorSection connector={draft.connector} onChange={setConnector} />;
        break;
      case "ai":
        content = <AiPreferences />;
        break;
      case "page":
        content = <PageSection page={draft.page} onChange={setPage} />;
        break;
    }
  }

  return (
    <Modal title={t("settings.title")} onClose={onClose} className="h-dialog-h w-dialog-w">
      <div className="flex min-h-0 flex-1">
        <nav className="w-40 shrink-0 border-r border-border bg-secondary/40 py-2">
          <div
            role="tablist"
            aria-orientation="vertical"
            aria-label={t("settings.sections")}
            className="flex flex-col gap-0.5 px-2"
          >
            {SECTIONS.map((id) => (
              <button
                key={id}
                id={`settings-tab-${id}`}
                type="button"
                role="tab"
                aria-selected={id === section}
                aria-controls="settings-panel"
                onClick={() => setSection(id)}
                className={cn(
                  "flex h-8 items-center rounded-md px-3 text-left text-sm",
                  id === section
                    ? "bg-accent font-medium text-primary"
                    : "text-foreground hover:bg-secondary",
                )}
              >
                {t(`settings.section.${id}`)}
              </button>
            ))}
          </div>
        </nav>
        <div
          id="settings-panel"
          role="tabpanel"
          aria-labelledby={`settings-tab-${section}`}
          onKeyDown={keepEscapeInsideInputs}
          className="min-w-0 flex-1 overflow-y-auto px-6 py-5"
        >
          {content}
        </div>
      </div>
      <div className="flex h-14 shrink-0 items-center justify-between gap-4 border-t border-border px-6">
        {saveError && (
          <p role="alert" className="min-w-0 truncate text-xs text-destructive">
            {saveError}
          </p>
        )}
        <div className="flex shrink-0 items-center gap-2">
          <Button
            size="lg"
            variant="outline"
            title={t("settings.resetHint")}
            disabled={!draft || saving}
            onClick={() => setDraft(defaultsCopy())}
          >
            {t("settings.reset")}
          </Button>
          <Button size="lg" variant="outline" onClick={onClose}>
            {t("settings.cancel")}
          </Button>
          <Button size="lg" disabled={!draft || saving} onClick={() => void confirm()}>
            {t("settings.ok")}
          </Button>
        </div>
      </div>
    </Modal>
  );
}
