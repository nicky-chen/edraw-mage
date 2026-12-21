import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Modal } from "@/components/ui/Modal";
import { Button } from "@/components/ui/button";
import { useEditorActions } from "@/lib/editorActions";
import { appSettingsGet, appSettingsSet } from "@/lib/ipc";
import type { ReplaceRequest } from "./FindReplaceDialog";

const languages = ["en", "en-gb", "de", "es", "fr", "it"] as const;
type Hit = { id: string; start: number; word: string };
type Result = { hits?: Hit[]; word?: string; suggestions?: string[]; failed?: boolean };
const field =
  "h-8 rounded-md border border-input bg-background px-2 text-menu focus:border-primary";

export function SpellDialog({
  close,
  replace,
}: {
  close: () => void;
  replace: (req: ReplaceRequest) => Promise<void>;
}) {
  const { t } = useTranslation();
  const { scene } = useEditorActions();
  const [language, setLanguage] = useState("en");
  const [hits, updateHits] = useState<Hit[]>();
  const [busy, setBusy] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [edit, setEdit] = useState("");
  const [options, setOptions] = useState<string[]>([]);
  const pendingWord = useRef<string>();
  const worker = useRef<Worker | null>(null);
  const current = hits?.[0];
  const item = scene?.items.find((e) => e.id === current?.id);
  const blocked = !!item?.locked || item?.protection?.text;
  const stop = () => {
    worker.current?.terminate();
    worker.current = null;
    setHits(undefined);
    setError("");
    setBusy(false);
  };
  useEffect(
    () => () => {
      worker.current?.terminate();
      worker.current = null;
    },
    [],
  );
  function setHits(next?: Hit[]) {
    const word = next?.[0]?.word;
    updateHits(next);
    setOptions([]);
    pendingWord.current = word;
    setEdit(word ?? "");
    if (word) worker.current?.postMessage({ word });
  }
  async function check() {
    stop();
    if (!scene) return;
    setBusy(true);
    const w = new Worker(new URL("../lib/spell.worker.ts", import.meta.url), { type: "module" });
    worker.current = w;
    const fail = () => {
      if (worker.current === w) {
        stop();
        setError(t("spell.failed"));
      }
    };
    w.onerror = fail;
    w.onmessage = ({ data }: MessageEvent<Result>) => {
      if (worker.current !== w) return;
      if (data.failed) {
        fail();
        return;
      }
      if (data.hits) {
        setBusy(false);
        setHits(data.hits);
      }
      if (data.suggestions && data.word === pendingWord.current) setOptions(data.suggestions);
    };
    try {
      const settings = await appSettingsGet();
      if (worker.current !== w) return;
      const lines = scene.items.filter((i) => i.raw_text).map((i) => [i.id, i.raw_text]);
      w.postMessage({
        language,
        lines,
        personal:
          settings.dictionary?.filter(([l]) => l === language).map(([, word]) => word) ?? [],
      });
    } catch {
      fail();
    }
  }
  const advance = async (action: "skip" | "ignore" | "add" | "accept") => {
    if (!current || !hits || saving) return;
    setError("");
    if (action === "skip") {
      setHits(hits.slice(1));
      return;
    }
    setSaving(true);
    try {
      const { word, id, start } = current;
      if (action === "accept") {
        await replace({
          query: word,
          replacement: edit,
          scope: "current",
          element_id: id,
          start,
          case_sensitive: true,
          whole_word: false,
        });
        const shift = Array.from(edit).length - Array.from(word).length;
        setHits(hits.slice(1).map((h) => (h.id === id ? { ...h, start: h.start + shift } : h)));
      } else {
        if (action === "add") {
          const settings = await appSettingsGet();
          if ((settings.dictionary?.length ?? 0) >= 5000) {
            setError(t("spell.full"));
            return;
          }
          await appSettingsSet({
            ...settings,
            dictionary: [...(settings.dictionary ?? []), [language, word]],
          });
        }
        setHits(hits.filter((h) => h.word !== word));
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : t("spell.failed"));
    } finally {
      setSaving(false);
    }
  };
  const text = Array.from(item?.raw_text ?? "");
  return (
    <Modal
      title={t("ribbon.spellCheck")}
      className="w-dialog-w max-w-full"
      onClose={() => {
        if (!saving) close();
      }}
    >
      <div className="grid gap-3 p-4 text-menu">
        <div className="flex items-center gap-3">
          <label className="flex flex-1 items-center gap-2">
            {t("spell.dictionary")}
            <select
              className={field}
              value={language}
              disabled={saving}
              onChange={(e) => {
                stop();
                setLanguage(e.target.value);
              }}
            >
              {languages.map((id) => (
                <option key={id} value={id}>
                  {t(`spell.lang.${id}`)}
                </option>
              ))}
            </select>
          </label>
          <span className="text-muted-foreground">{t("spell.page")}</span>
          <Button
            variant="outline"
            disabled={saving}
            onClick={busy || current ? stop : () => void check()}
          >
            {t(busy || current ? "spell.stop" : "spell.start")}
          </Button>
        </div>
        {busy && <p role="status">{t("spell.checking")}</p>}
        {hits?.length === 0 && <p role="status">{t("spell.done")}</p>}
        {current && (
          <>
            <div className="flex items-center justify-between">
              <span>
                {t("spell.unknown")} <strong>{current.word}</strong>
              </span>
              <span>{t("spell.left", { n: hits?.length })}</span>
            </div>
            <p className="max-h-24 overflow-auto break-words rounded border p-2">
              {text.slice(Math.max(0, current.start - 80), current.start).join("")}
              <mark>{current.word}</mark>
              {text
                .slice(
                  current.start + Array.from(current.word).length,
                  current.start + Array.from(current.word).length + 80,
                )
                .join("")}
            </p>
            <label className="flex items-center gap-2">
              {t("spell.edit")}
              <input
                className={field + " flex-1"}
                disabled={saving || blocked}
                value={edit}
                spellCheck={false}
                onChange={(e) => setEdit(e.target.value)}
              />
            </label>
            <div className="flex flex-wrap gap-1">
              {options.map((v) => (
                <Button
                  variant="outline"
                  size="sm"
                  key={v}
                  disabled={blocked || saving}
                  onClick={() => setEdit(v)}
                >
                  {v}
                </Button>
              ))}
            </div>
            {blocked && <span>{t("spell.locked")}</span>}
            <div className="flex flex-wrap justify-end gap-2">
              {(["skip", "ignore", "add", "accept"] as const).map((id) => (
                <Button
                  key={id}
                  variant={id === "accept" ? "default" : "outline"}
                  disabled={
                    saving ||
                    (id === "accept" && (blocked || !edit.trim() || edit === current.word))
                  }
                  onClick={() => void advance(id)}
                >
                  {t(`spell.${id}`)}
                </Button>
              ))}
            </div>
          </>
        )}
        {error && (
          <p role="alert" className="text-destructive">
            {error}
          </p>
        )}
      </div>
    </Modal>
  );
}
