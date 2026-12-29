import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { Columns2, Pin, RotateCcw } from "lucide-react";
import { ThemePreview } from "@/components/ThemePreview";
import { Button } from "@/components/ui/button";
import { Modal } from "@/components/ui/Modal";
import { useEditorActions } from "@/lib/editorActions";
import type { ThemeExtras } from "@/lib/types/bindings/ThemeExtras";
import { PersonalThemes } from "./PersonalThemes";
import { previewTheme } from "@/lib/ipc";
import type { PagePreview } from "@/lib/types/bindings/PagePreview";
import type { SceneDto } from "@/lib/types/bindings/SceneDto";
import { PreviewPaper } from "@/rendering/PreviewPaper";

interface Sample {
  scene: SceneDto;
  name: string;
  page: PagePreview;
}

function Paper({ page, name }: Pick<Sample, "page" | "name">) {
  return (
    <figure className="flex min-h-0 min-w-0 flex-1 flex-col gap-2">
      <figcaption className="text-center text-xs font-medium">{name}</figcaption>
      <div className="flex min-h-0 flex-1 items-center justify-center" data-color-paper="">
        <PreviewPaper page={page} />
      </div>
    </figure>
  );
}

/** 对照来自同一页的引擎结果。后到的旧方案不能替换当前预览或启用应用按钮。 */
export function ThemeStudio({
  scene,
  close,
  personal = false,
}: {
  scene: SceneDto;
  close: () => void;
  personal?: boolean;
}) {
  const [manage, setManage] = useState(personal);
  const { t } = useTranslation();
  const { themes, theme, themeScheme, applyTheme } = useEditorActions();
  const [choice, select] = useState<{
    id: string;
    scheme: number;
    extras?: ThemeExtras;
    title?: string;
  }>({ id: theme ?? "default", scheme: themeScheme });
  const [compare, setCompare] = useState(false);
  const [pinned, setPinned] = useState<Sample>();
  const [response, setResponse] = useState<{
    choice: typeof choice;
    scene: SceneDto;
    page: PagePreview | null;
  }>();
  const selected = themes.find((item) => item.id === choice.id) ?? themes[0];
  const scheme = selected.schemes[choice.scheme] ?? selected.schemes[0];
  const index = selected.schemes.indexOf(scheme);
  const name = choice.title ?? t("theme." + selected.id) + " · " + t("theme.scheme." + scheme.id);
  const page = response?.choice === choice && response.scene === scene ? response.page : undefined;
  const reference = pinned?.scene === scene ? pinned : undefined;
  useEffect(() => {
    let live = true;
    const timer = setTimeout(() => {
      const finish = (result: PagePreview | null) => {
        if (live)
          setResponse({ choice, scene, page: result?.id === scene.page.id ? result : null });
      };
      void previewTheme({ theme: selected.id, scheme: index, zoom: 1, extras: choice.extras }).then(
        finish,
        () => finish(null),
      );
    }, 90);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [scene, choice, selected.id, index]);
  return (
    <Modal title={t("studio.tryTheme")} onClose={close} className="theme-studio w-full max-w-6xl">
      <div className="flex min-h-0 flex-1 flex-col">
        <div className="flex flex-wrap items-center gap-2 border-b px-3 py-2">
          <label className="flex items-center gap-2 text-xs">
            {t("ribbon.color")}
            <select
              className="h-7 rounded-md border bg-background px-2"
              value={index}
              onChange={(e) =>
                select({ id: selected.id, scheme: Number(e.target.value), extras: choice.extras })
              }
            >
              {selected.schemes.map((s, i) => (
                <option key={s.id} value={i}>
                  {t("theme.scheme." + s.id)}
                </option>
              ))}
            </select>
          </label>
          <div className="flex overflow-hidden rounded border" aria-hidden>
            {scheme.fills.map((fill, i) => (
              <span className="h-5 w-5" style={{ backgroundColor: fill }} key={i} />
            ))}
          </div>
          <Button
            size="sm"
            variant={manage ? "secondary" : "outline"}
            aria-expanded={manage}
            onClick={() => setManage(!manage)}
          >
            {t("personalTheme.mine")}
          </Button>
          <Button
            className="ml-auto"
            variant={compare ? "secondary" : "outline"}
            size="sm"
            aria-pressed={compare}
            onClick={() => setCompare(!compare)}
          >
            <Columns2 size={15} />
            {t("studio.compareTheme")}
          </Button>
          {reference ? (
            <Button
              size="sm"
              variant="outline"
              onClick={() => {
                setPinned(undefined);
                setCompare(true);
              }}
            >
              <RotateCcw size={15} />
              {t("studio.restorePaper")}
            </Button>
          ) : (
            <Button
              size="sm"
              variant="outline"
              disabled={!page}
              onClick={() => {
                if (page) {
                  setPinned({ page, name, scene });
                  setCompare(true);
                }
              }}
            >
              <Pin size={15} />
              {t("studio.keepTheme")}
            </Button>
          )}
        </div>
        {manage && (
          <PersonalThemes
            choice={choice}
            connector={scheme.connector}
            ready={!!page}
            onSelect={select}
          />
        )}
        <div className="flex min-h-0 flex-1">
          <div
            className="theme-choices flex shrink-0 flex-col gap-1 overflow-y-auto overscroll-contain p-2"
            role="group"
            aria-label={t("ribbon.theme")}
            onKeyDown={(event) => {
              const step = (
                { ArrowDown: 1, ArrowUp: -1, Home: -themes.length, End: themes.length } as Record<
                  string,
                  number
                >
              )[event.key];
              if (
                !step ||
                event.altKey ||
                event.metaKey ||
                event.ctrlKey ||
                event.nativeEvent.isComposing
              )
                return;
              event.preventDefault();
              event.stopPropagation();
              const buttons = Array.from(event.currentTarget.querySelectorAll("button"));
              const at = buttons.indexOf(event.target as HTMLButtonElement);
              const next = buttons[Math.min(buttons.length - 1, Math.max(0, at + step))];
              next?.focus();
              next?.click();
            }}
          >
            {themes.map((item) => (
              <button
                key={item.id}
                type="button"
                data-theme-choice={item.id}
                tabIndex={selected.id === item.id ? 0 : -1}
                aria-pressed={selected.id === item.id}
                onClick={() => select({ id: item.id, scheme: item.schemes[index] ? index : 0 })}
                className="flex shrink-0 items-center gap-2 rounded-md border border-transparent p-1 text-left text-xs hover:bg-secondary aria-pressed:border-primary aria-pressed:bg-accent aria-pressed:text-primary"
              >
                <ThemePreview theme={item} scheme={item.schemes[index] ? index : 0} />
                <span>{t("theme." + item.id)}</span>
              </button>
            ))}
          </div>
          <div
            className="theme-papers flex min-w-0 flex-1 gap-3 bg-secondary p-3"
            aria-busy={page === undefined}
          >
            {compare && (
              <Paper
                page={reference?.page ?? { ...scene.page, items: scene.items }}
                name={reference?.name ?? t("studio.original")}
              />
            )}
            {page ? (
              <Paper page={page} name={name} />
            ) : (
              <div className="flex flex-1 flex-col items-center justify-center gap-2 text-xs">
                {t(page === null ? "studio.previewError" : "studio.previewLoading")}
                {page === null && (
                  <Button variant="outline" size="sm" onClick={() => select({ ...choice })}>
                    {t("studio.previewRetry")}
                  </Button>
                )}
              </div>
            )}
          </div>
        </div>
        <div className="flex items-center gap-2 border-t px-3 py-2">
          <p className="flex-1 text-xs text-muted-foreground" role="status">
            {page && <strong className="mr-2 text-foreground">{name}</strong>}
            {t(scene.items.length ? "studio.previewOnly" : "studio.emptyTheme")}
          </p>
          <Button variant="outline" onClick={close}>
            {t("common.cancel")}
          </Button>
          <Button
            disabled={!page}
            onClick={() => {
              if (page) {
                applyTheme(selected.id, index, choice.extras);
                close();
              }
            }}
          >
            {t("common.apply")}
          </Button>
        </div>
      </div>
    </Modal>
  );
}
