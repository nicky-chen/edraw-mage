import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import { useEditorActions } from "@/lib/editorActions";
import { savedThemes } from "@/lib/ipc";
import { LINE_DASHES } from "@/lib/styleOptions";
import type { SavedTheme } from "@/lib/types/bindings/SavedTheme";
import type { ThemeExtras } from "@/lib/types/bindings/ThemeExtras";

type Choice = { id: string; scheme: number; extras?: ThemeExtras; title?: string };

export function PersonalThemes({
  choice,
  connector,
  ready,
  onSelect,
}: {
  choice: Choice;
  connector: string;
  ready: boolean;
  onSelect: (value: Choice) => void;
}) {
  const { t } = useTranslation();
  const { fonts, loadFonts } = useEditorActions();
  const [presets, setPresets] = useState<SavedTheme[]>([]);
  const [name, setName] = useState("");
  const [remove, setRemove] = useState<string>();
  const [busy, setBusy] = useState(true);
  const [status, setStatus] = useState<"saved" | "failed">();
  useEffect(() => {
    let live = true;
    void savedThemes({ kind: "list" })
      .then(
        (list) => {
          if (live) setPresets(list);
        },
        () => {
          if (live) setStatus("failed");
        },
      )
      .finally(() => {
        if (live) setBusy(false);
      });
    return () => {
      live = false;
    };
  }, []);
  useEffect(() => {
    loadFonts();
  }, [loadFonts]);
  const clean = name.trim();
  const duplicate = presets.some((p) => p.name.toLowerCase() === clean.toLowerCase());
  const extras = choice.extras ?? {};
  function patch(value: ThemeExtras) {
    onSelect({ ...choice, title: undefined, extras: { ...extras, ...value } });
    setStatus(undefined);
    setRemove(undefined);
  }
  async function update(deleting?: string) {
    if (busy) return;
    setBusy(true);
    try {
      const result = await savedThemes(
        deleting
          ? { kind: "remove", name: deleting }
          : {
              kind: "save",
              preset: { name: clean, theme: choice.id, scheme: choice.scheme, extras },
            },
      );
      setPresets(result);
      setRemove(undefined);
      setName("");
      setStatus(deleting ? undefined : "saved");
      onSelect({ ...choice, title: deleting ? undefined : clean });
    } catch {
      setStatus("failed");
    } finally {
      setBusy(false);
    }
  }
  const field = "h-7 min-w-0 rounded-md border bg-background px-2 focus-visible:outline-primary";
  return (
    <section
      aria-label={t("personalTheme.manage")}
      className="max-h-52 shrink-0 overflow-y-auto border-b bg-background px-3 py-2 text-xs"
    >
      <div className="flex flex-wrap items-center gap-2">
        <select
          aria-label={t("personalTheme.mine")}
          className={field + " w-40"}
          disabled={busy || !presets.length}
          value={choice.title ?? ""}
          onChange={(e) => {
            const found = presets.find((p) => p.name === e.target.value);
            if (found)
              onSelect({
                title: found.name,
                id: found.theme,
                scheme: found.scheme,
                extras: found.extras,
              });
            setRemove(undefined);
            setStatus(undefined);
          }}
        >
          <option disabled value="">
            {presets.length ? t("personalTheme.mine") : t("personalTheme.empty")}
          </option>
          {presets.map((p) => (
            <option value={p.name} key={p.name}>
              {p.name}
            </option>
          ))}
        </select>
        {choice.title && (
          <Button
            size="sm"
            variant="outline"
            disabled={busy}
            onClick={() => setRemove(choice.title)}
          >
            {t("common.delete")}
          </Button>
        )}
        {remove && remove === choice.title ? (
          <>
            <span className="max-w-64 truncate" title={remove}>
              {t("personalTheme.confirm", { name: remove })}
            </span>
            <Button size="sm" disabled={busy} onClick={() => void update(remove)}>
              {t("common.confirm")}
            </Button>
            <Button
              size="sm"
              variant="outline"
              disabled={busy}
              onClick={() => setRemove(undefined)}
            >
              {t("common.cancel")}
            </Button>
          </>
        ) : (
          <>
            <input
              className={field + " w-40"}
              aria-label={t("personalTheme.name")}
              placeholder={t("personalTheme.name")}
              maxLength={60}
              value={name}
              onChange={(e) => {
                setName(e.target.value);
                setStatus(undefined);
              }}
            />
            <Button
              size="sm"
              disabled={!ready || busy || !clean || duplicate}
              onClick={() => void update()}
            >
              {t("personalTheme.save")}
            </Button>
          </>
        )}
        <span role="status" className="text-muted-foreground">
          {duplicate
            ? t("personalTheme.duplicate")
            : status
              ? status === "saved"
                ? t("personalTheme.saved")
                : t("personalTheme.failed")
              : null}
        </span>
      </div>
      <div className="mt-2 flex flex-wrap items-center gap-3">
        <label>
          {t("personalTheme.font")}{" "}
          <select
            className={field + " w-40"}
            value={extras.font ?? ""}
            onChange={(e) => patch({ font: e.target.value || undefined })}
          >
            <option value="">{t("personalTheme.keep")}</option>
            {Array.from(new Set(extras.font ? [extras.font, ...fonts] : fonts)).map((font) => (
              <option key={font}>{font}</option>
            ))}
          </select>
        </label>
        <label>
          {t("personalTheme.connector")}{" "}
          <input
            className="h-7 w-9 cursor-pointer align-middle"
            type="color"
            value={extras.connector ?? connector}
            onChange={(e) => patch({ connector: e.target.value })}
          />
        </label>
        <label>
          {t("personalTheme.dash")}{" "}
          <select
            className={field}
            value={extras.dash ?? ""}
            onChange={(e) =>
              patch({ dash: LINE_DASHES.find((d) => d.value === e.target.value)?.value })
            }
          >
            <option value="">{t("personalTheme.keep")}</option>
            {LINE_DASHES.map((d) => (
              <option key={d.id} value={d.value}>
                {t(`panel.option.dash${d.id}`)}
              </option>
            ))}
          </select>
        </label>
        <label>
          {t("personalTheme.width")}{" "}
          <select
            className={field}
            value={extras.width ?? ""}
            onChange={(e) => patch({ width: Number(e.target.value) || undefined })}
          >
            <option value="">{t("personalTheme.keep")}</option>
            {[0.25, 0.5, 0.75, 1, 1.5, 2, 3, 4, 6, 8].map((width) => (
              <option key={width} value={width}>
                {width} pt
              </option>
            ))}
          </select>
        </label>
        <Button
          size="sm"
          variant="outline"
          disabled={!choice.extras}
          onClick={() => onSelect({ id: choice.id, scheme: choice.scheme })}
        >
          {t("studio.resetPreview")}
        </Button>
      </div>
    </section>
  );
}
