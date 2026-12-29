import { createPortal } from "react-dom";
import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import {
  ArrowLeft,
  ArrowUp,
  ArrowRight,
  History,
  Paperclip,
  Plus,
  Sparkles,
  Square,
  X,
  Settings2,
} from "lucide-react";
import {
  AiChoice,
  AiSuggestions,
  isPictureType,
  defaultImageOptions,
  pixelSize,
  type AiKind,
} from "./AiHome";
import type { TemplateCatalog } from "@/lib/types/bindings/TemplateCatalog";
import { AiCopyText, AiImageReview } from "./AiImageReview";
import { fileToDataUrl, ImageTooLargeError } from "@/lib/imageAssets";
import { useImageAsset } from "@/lib/imageSources";
import { localAi, mermaidParse } from "@/lib/ipc";
import { diffMermaid, diffStats } from "@/lib/mermaidDiff";
import { cn } from "@/lib/utils";
import type { AiConfig } from "@/lib/types/bindings/AiConfig";
import type { AiExchange } from "@/lib/types/bindings/AiExchange";
import type { AiReply } from "@/lib/types/bindings/AiReply";
import type { AiTask } from "@/lib/types/bindings/AiTask";
import type { RenderItem } from "@/lib/types/bindings/RenderItem";
import type { SceneDto } from "@/lib/types/bindings/SceneDto";
import type { PagePreview } from "@/lib/types/bindings/PagePreview";
import { Button } from "./ui/button";
import { Modal } from "./ui/Modal";

type Ready = Extract<AiReply, { kind: "ready" }>;
type Task = Exclude<AiTask, "probe">;
/** 功能区和画布恢复任务共用同一套选区条件。 */
export function canOpenAiTask(task: Task, item?: RenderItem) {
  if (["erase", "cutout", "enhance"].includes(task)) return item?.kind === "image" && !item.locked;
  if (task === "rewrite") return !!item?.raw_text && !item.locked && !item.protection?.text;
  return true;
}

export const AI_TASKS = [
  "agent",
  "diagram",
  "generate",
  "analyze",
  "help",
  "cutout",
  "erase",
  "enhance",
  "rewrite",
  "ocr",
] as const;
export const AiContext = createContext<{
  task: Task | null;
  initial?: string;
  open: (task: Task | null, initial?: string) => void;
  onApply: (scene: SceneDto, created: boolean) => void;
  preview: (page: PagePreview) => ReactNode;
}>({ task: null, open: () => {}, onApply: () => {}, preview: () => null });

const pause = () => new Promise((resolve) => setTimeout(resolve, 160));

/** 关闭、重试和切走时同时结束请求与本地轮询。即使刚发起时还没有任务号也能取消。 */
export function useLocalAiJob() {
  const [busy, setBusy] = useState(false);
  const [partial, setPartial] = useState("");
  // 引擎对流式文字试解析出来的实时预览（还画不出东西时为 null）
  const [live, setLive] = useState<PagePreview | null>(null);
  const [error, setError] = useState("");
  const current = useRef(0);
  const job = useRef("");
  const stop = () => {
    current.current++;
    if (job.current) void localAi({ kind: "stop", id: job.current }).catch(() => {});
    job.current = "";
    setPartial("");
    setLive(null);
    setBusy(false);
  };
  useEffect(
    () => () => {
      current.current++;
      if (job.current) void localAi({ kind: "stop", id: job.current }).catch(() => {});
    },
    [],
  );
  async function run(
    task: AiTask,
    prompt: string,
    home: boolean,
    attachment: string | null = null,
    size: string | null = null,
  ) {
    stop();
    setBusy(true);
    setError("");
    const serial = current.current;
    try {
      let reply = await localAi({ kind: "start", task, prompt, home, attachment, size });
      while (reply.kind === "pending") {
        if (serial !== current.current) {
          await localAi({ kind: "stop", id: reply.id });
          return;
        }
        job.current = reply.id;
        setPartial(reply.partial ?? "");
        setLive(reply.preview ?? null);
        await pause();
        if (serial !== current.current) return;
        reply = await localAi({ kind: "poll", id: reply.id });
      }
      if (serial !== current.current) return;
      if (reply.kind === "failed") setError(reply.reason);
      if (reply.kind === "ready") return reply;
    } catch {
      if (serial === current.current) setError("connection");
    } finally {
      if (serial === current.current) {
        setBusy(false);
        setPartial("");
        setLive(null);
      }
    }
  }
  return { busy, partial, live, error, setError, run, stop };
}

export function AiPreferences({ changed }: { changed?: (config: AiConfig) => void }) {
  const { t } = useTranslation();
  const [config, setConfig] = useState<AiConfig>();
  const [key, setKey] = useState<string | null>(null);
  const [hasKey, setHasKey] = useState(false);
  const [models, setModels] = useState<string[]>([]);
  const [message, setMessage] = useState("");
  const job = useLocalAiJob();
  useEffect(() => {
    void localAi({ kind: "preferences" })
      .then((r) => {
        if (r.kind === "preferences") {
          setConfig(r.config);
          setHasKey(r.has_key);
        }
      })
      .catch(() => setMessage("connection"));
  }, []);
  async function save(probe: boolean) {
    if (!config) return;
    setMessage("");
    job.setError("");
    try {
      const reply = await localAi({ kind: "configure", config, key });
      if (reply.kind === "failed") {
        job.setError(reply.reason);
        return;
      }
      if (reply.kind !== "preferences") return;
      setKey(null);
      setHasKey(reply.has_key);
      changed?.(reply.config);
      if (!probe) {
        setMessage("saved");
        return;
      }
      const result = await job.run("probe", "", true);
      if (result) {
        setModels(result.answer.split("\n").filter(Boolean));
        setMessage("connected");
      }
    } catch {
      job.setError("connection");
    }
  }
  const fields = [
    "url",
    "model",
    "vision_model",
    "image_url",
    "image_model",
    "edit_model",
    "timeout",
  ] as const;
  return (
    <div className="flex flex-col gap-3 text-xs">
      <p className="leading-5 text-muted-foreground">{t("ai.local")}</p>
      {config && (
        <>
          <div className="flex gap-2">
            {["Ollama", "OpenAI"].map((label, i) => (
              <Button
                key={label}
                size="sm"
                variant="secondary"
                onClick={() =>
                  setConfig({
                    ...config,
                    url: i ? "http://127.0.0.1:1234/v1" : "http://127.0.0.1:11434",
                  })
                }
              >
                {label}
              </Button>
            ))}
          </div>
          {fields.map((field) => (
            <label key={field} className="flex items-center gap-3">
              <span className="w-32 shrink-0">{t(`ai.field.${field}`)}</span>
              <input
                className="h-8 min-w-0 flex-1 rounded-md border border-border bg-background px-2"
                type={field === "timeout" ? "number" : "text"}
                list={field.endsWith("model") ? "ai-models" : undefined}
                value={config[field]}
                onChange={(e) =>
                  setConfig({
                    ...config,
                    [field]: field === "timeout" ? Number(e.target.value) : e.target.value,
                  })
                }
              />
            </label>
          ))}
          <datalist id="ai-models">
            {models.map((m) => (
              <option key={m} value={m} />
            ))}
          </datalist>
          <label className="flex items-center gap-3">
            <span className="w-32 shrink-0">{t("ai.key")}</span>
            <input
              autoComplete="off"
              type="password"
              className="h-8 min-w-0 flex-1 rounded-md border border-border bg-background px-2"
              value={key ?? ""}
              placeholder={hasKey ? t("ai.inMemory") : ""}
              onChange={(e) => setKey(e.target.value)}
            />
            {hasKey && (
              <Button size="sm" variant="ghost" onClick={() => setKey("")}>
                {t("ai.clear")}
              </Button>
            )}
          </label>
          <div className="flex flex-wrap items-center gap-2">
            <Button onClick={() => void save(false)} disabled={job.busy}>
              {t("ai.save")}
            </Button>
            <Button variant="outline" onClick={() => (job.busy ? job.stop() : void save(true))}>
              {t(job.busy ? "ai.stop" : "ai.test")}
            </Button>
          </div>
        </>
      )}
      {message && <span role="status">{t(`ai.${message}`)}</span>}
      {job.error && (
        <span role="alert" className="text-destructive">
          {t(`ai.error.${job.error}`)}
        </span>
      )}
    </div>
  );
}

export function AiWorkspace({
  home = false,
  zoom = 1,
  catalog,
  selectedImage,
}: {
  home?: boolean;
  zoom?: number;
  catalog?: TemplateCatalog | null;
  selectedImage?: string;
}) {
  const { t } = useTranslation();
  const { task: requestedTask, open, onApply, preview, initial } = useContext(AiContext);
  const [kind, setKind] = useState<AiKind>();
  const input = useRef<HTMLTextAreaElement>(null);
  const task = kind ? (isPictureType(kind) ? "generate" : "diagram") : requestedTask;
  const type = kind ? t(`aiKind.${kind}`) : "";
  const [prompt, setPrompt] = useState(initial ?? "");
  const [config, setConfig] = useState<AiConfig>();
  const [settings, setSettings] = useState(false);
  const [entries, setEntries] = useState<AiExchange[] | null>(null);
  const [result, setResult] = useState<Ready>();
  const [editorSize, setEditorSize] = useState("1024x1024");
  const [options, setOptions] = useState(defaultImageOptions);
  const size = home ? pixelSize(options.ratio, options.level) : editorSize;
  const [attachment, setAttachment] = useState<string | null>(null);
  const [correction, setCorrection] = useState("");
  const [reviewImage, setReviewImage] = useState<string>();
  const [removed, setRemoved] = useState<string>();
  const [reading, setReading] = useState(false);
  const readVersion = useRef(0);
  const [imageVersion, setImageVersion] = useState(0);
  const selectedAsset = useImageAsset(
    task === "ocr" && selectedImage !== removed ? selectedImage : null,
  );
  const source = attachment ?? selectedAsset?.data_url;
  const [applying, setApplying] = useState(false);
  const [historyBusy, setHistoryBusy] = useState<number | null>(null);
  const [diffIndex, setDiffIndex] = useState<number | null>(null);
  const [compare, setCompare] = useState<{
    index: number;
    before?: PagePreview;
    after?: PagePreview;
    error?: string;
  } | null>(null);
  const job = useLocalAiJob();
  const { setError } = job;
  const file = useRef<HTMLInputElement>(null);
  useEffect(() => {
    void localAi({ kind: "preferences" })
      .then((r) => {
        if (r.kind === "preferences") setConfig(r.config);
      })
      .catch(() => setError("connection"));
  }, [setError]);
  if (!task) return null;
  const picture = ["cutout", "enhance", "erase", "generate"].includes(task);
  const diagramTask = task === "diagram" || task === "agent" || task === "edit_selection";
  const field =
    task === "generate" && !attachment
      ? "image_model"
      : picture
        ? "edit_model"
        : task === "ocr" || attachment
          ? "vision_model"
          : "model";
  const model = config?.[field]?.trim();
  const anyModel =
    config &&
    [config.model, config.vision_model, config.edit_model, config.image_model].some((name) =>
      name?.trim(),
    );
  const setupLabel = anyModel
    ? t(`ai.field.${field}`) + " · " + t("ai.configure")
    : t("ai.configure");
  const attach =
    ["diagram", "agent", "analyze", "ocr"].includes(task) || (home && task === "generate");
  const choose = (next?: AiKind) => {
    if (job.busy || applying) return;
    job.setError("");
    setKind(next);
    setEntries(null);
    setResult(undefined);
    if (!isPictureType(kind) || !isPictureType(next)) setOptions(defaultImageOptions);
    if (home && requestedTask !== "agent") open("agent", prompt);
    if (next) input.current?.focus({ preventScroll: true });
    else input.current?.blur();
  };
  function changeFile(next: string | null) {
    setResult(undefined);
    job.setError("");
    setEntries(null);
    setAttachment(next);
    setRemoved(next ? undefined : selectedImage);
  }
  async function readFile(f: File) {
    if (job.busy || applying || !attach) return;
    const version = ++readVersion.current;
    setReading(true);
    try {
      if (!["image/png", "image/jpeg", "image/gif", "image/webp"].includes(f.type)) throw Error();
      const url = await fileToDataUrl(f);
      if (version === readVersion.current) {
        setImageVersion(version);
        changeFile(url);
      }
    } catch (error) {
      if (version === readVersion.current)
        job.setError(error instanceof ImageTooLargeError ? "size" : "image");
    } finally {
      if (version === readVersion.current) setReading(false);
    }
  }
  const empty = reading || (task === "ocr" ? !source : home && !prompt.trim() && !attachment);
  const send = async () => {
    if (job.busy || applying || empty || !model) return;
    setResult(undefined);
    setEntries(null);
    const content = kind ? t("aiHome.chosen", { type, prompt }) : prompt;
    if (task === "ocr") setReviewImage(source);
    const ready = await job.run(task, content, home, attachment, size);
    if (ready) {
      if (task === "ocr") setCorrection(ready.answer);
      setResult(ready);
    }
  };
  const apply = async (created: boolean) => {
    if (!result || applying) return;
    setApplying(true);
    try {
      const reply = await localAi({
        kind: "apply",
        id: result.id,
        new_document: created,
        zoom,
        ...(task === "ocr" ? { corrected_text: correction } : {}),
      });
      if (reply.kind === "applied") {
        onApply(reply.scene, created);
        setResult(undefined);
        setPrompt("");
      } else job.setError(reply.kind === "failed" ? reply.reason : "conflict");
    } catch {
      job.setError("response");
    } finally {
      setApplying(false);
    }
  };
  const history = async (clear = false) => {
    try {
      const r = await localAi({ kind: clear ? "clear" : "history" });
      if (r.kind === "history") setEntries(r.entries);
    } catch {
      job.setError("connection");
    }
  };
  /** 套用历史卡片里的一个版本（后端原地更新图或插入新图，并重置墓碑）。 */
  const applyVersion = async (entry: AiExchange, index: number) => {
    if (historyBusy !== null || applying) return;
    setHistoryBusy(index);
    job.setError("");
    try {
      const reply = await localAi({ kind: "apply_version", entry, zoom });
      if (reply.kind === "applied") {
        onApply(reply.scene, false);
        setEntries(null);
        setResult(undefined);
      } else {
        job.setError(reply.kind === "failed" ? reply.reason : "conflict");
      }
    } catch {
      job.setError("response");
    } finally {
      setHistoryBusy(null);
    }
  };
  /** 并排对比这一版与上一版：两边各自经引擎解析出预览。 */
  const openCompare = async (
    index: number,
    before: NonNullable<AiExchange["snapshot"]>,
    after: NonNullable<AiExchange["snapshot"]>,
  ) => {
    setCompare({ index });
    try {
      const [old, next] = await Promise.all([
        mermaidParse({ code: before.code }),
        mermaidParse({ code: after.code }),
      ]);
      // 有一版画不出来（解析全错、一个字都画不出）：给错误提示，别一直转「正在生成预览」
      if (!old.preview || !next.preview) {
        setCompare({ index, error: "response" });
        return;
      }
      setCompare({
        index,
        before: old.preview ?? undefined,
        after: next.preview ?? undefined,
      });
    } catch {
      setCompare({ index, error: "connection" });
    }
  };
  const invalid = result?.diagram && !result.diagram.preview;
  const canApply =
    result &&
    !reading &&
    (task !== "ocr" || !!correction.trim()) &&
    !invalid &&
    task !== "analyze" &&
    task !== "help";
  const canCreate = ["diagram", "agent", "generate", "ocr"].includes(task);
  const controls = (
    <div
      className={cn(
        "flex shrink-0 flex-col gap-2 rounded-xl border border-border bg-background p-3 focus-within:border-primary",
        home ? "ai-composer h-ai-input w-ai-home max-w-full self-center !p-4" : "w-full",
        !home && task === "ocr" && result && "hidden",
      )}
    >
      <textarea
        aria-label={t("ai.prompt")}
        ref={input}
        onPaste={(e) => {
          const image = e.clipboardData.files[0];
          if (attach && image?.type.startsWith("image/")) {
            e.preventDefault();
            e.stopPropagation();
            void readFile(image);
          }
        }}
        placeholder={
          !home
            ? t("ai.prompt")
            : kind
              ? t("aiHome.prompt", { type, example: t(`aiSample.${kind}`) })
              : t("aiHome.hint")
        }
        className="min-h-16 min-w-0 flex-1 resize-none bg-transparent p-1 text-sm outline-none"
        value={prompt}
        onChange={(e) => setPrompt(e.target.value)}
        maxLength={16000}
        onKeyDown={(e) => {
          if (!e.nativeEvent.isComposing && e.key === "Enter" && !e.shiftKey) {
            e.preventDefault();
            void send();
          }
        }}
      />
      {attachment && task !== "ocr" && (
        <button
          disabled={job.busy || applying || reading}
          onClick={() => changeFile(null)}
          className="flex items-center gap-1 text-xs"
        >
          <img alt="" src={attachment} className="h-7 w-7 object-contain" />
          {t("ai.remove")}
        </button>
      )}
      <div className="flex items-center gap-2">
        {kind ? (
          <AiChoice kind={kind} choose={choose} options={options} onOptions={setOptions} />
        ) : (
          <button
            disabled={job.busy || applying}
            onClick={() => setSettings(true)}
            className={cn(
              "flex min-w-0 items-center gap-1 text-xs text-primary",
              home &&
                "h-ai-compact rounded-md border border-primary/40 bg-secondary px-3 hover:border-primary",
            )}
          >
            <Settings2 size={15} />
            <span className="truncate">{model || setupLabel}</span>
          </button>
        )}
        <div className="flex-1" />
        {attach && (
          <>
            <input
              ref={file}
              type="file"
              accept="image/png,image/jpeg,image/webp,image/gif"
              hidden
              onChange={(e) => {
                const f = e.target.files?.[0];
                e.target.value = "";
                if (f) void readFile(f);
              }}
            />
            <Button
              size="icon"
              variant="ghost"
              disabled={job.busy || applying || reading}
              aria-label={t("ai.attach")}
              onClick={() => file.current?.click()}
            >
              <Paperclip size={17} className={home ? "-rotate-45" : ""} />
            </Button>
          </>
        )}
        {home && <span className="mr-2 h-6 border-r border-border" />}
        <Button
          size="icon"
          className={
            home ? cn("rounded-full disabled:opacity-100", !kind && "disabled:bg-primary/35") : ""
          }
          disabled={applying || (!job.busy && (empty || !model))}
          aria-description={!model ? setupLabel : undefined}
          onClick={() => (job.busy ? job.stop() : void send())}
          aria-label={t(job.busy ? "ai.stop" : "ai.send")}
        >
          {job.busy ? (
            <Square size={15} />
          ) : home ? (
            <ArrowRight size={20} />
          ) : (
            <ArrowUp size={18} />
          )}
        </Button>
      </div>
    </div>
  );
  return (
    <section
      data-local-ai=""
      className={cn(
        "flex min-h-0 flex-col text-sm",
        home
          ? "ai-studio relative mr-start-inset grow shrink-0 rounded-t-lg bg-background px-6 pb-8"
          : "w-ai-panel shrink-0 gap-4 bg-gradient-to-b from-accent to-background p-4 border-l border-border",
      )}
    >
      <div
        className={cn(
          "flex items-center gap-1",
          home && "absolute right-6 top-6 z-10 rounded-lg border border-border bg-background/80",
        )}
      >
        {!home && (
          <Button
            size="icon"
            variant="ghost"
            aria-label={t("ai.back")}
            onClick={() => (entries ? setEntries(null) : open(task === "agent" ? null : "agent"))}
          >
            <ArrowLeft size={16} />
          </Button>
        )}
        {!home && <strong className="min-w-0 flex-1 truncate">{t(`ai.task.${task}`)}</strong>}
        {home && (
          <Button
            size="icon"
            variant="ghost"
            aria-label={t("ai.configure")}
            title={t("ai.configure")}
            onClick={() => setSettings(true)}
            disabled={job.busy || applying}
          >
            <Settings2 size={16} />
          </Button>
        )}
        <Button
          variant="ghost"
          size="icon"
          disabled={applying || reading}
          aria-label={t("ai.new")}
          onClick={() => {
            job.stop();
            if (home) {
              setKind(undefined);
              open("agent");
              setOptions(defaultImageOptions);
            }
            job.setError("");
            setResult(undefined);
            setEntries(null);
            setPrompt("");
            setRemoved(undefined);
            setAttachment(null);
          }}
        >
          <Plus size={16} />
        </Button>
        <Button
          variant="ghost"
          size="icon"
          disabled={applying || job.busy || reading}
          aria-label={t("ai.history")}
          onClick={() => (entries ? setEntries(null) : void history())}
        >
          <History size={16} />
        </Button>
        <Button
          variant="ghost"
          size="icon"
          aria-label={t("common.close")}
          onClick={() => open(null)}
        >
          <X size={17} />
        </Button>
      </div>
      {home && (
        <>
          <div className="ai-home-intro flex flex-col items-center text-center">
            <h1 className="flex items-center gap-5 text-3xl font-extrabold tracking-widest">
              <span className="relative">
                {t("aiHome.title")}
                <svg
                  aria-hidden="true"
                  viewBox="0 0 132 18"
                  className="pointer-events-none absolute -bottom-2 left-0 w-full overflow-visible"
                >
                  <defs>
                    <linearGradient id="ai-underline">
                      <stop stopColor="hsl(var(--icon-purple))" />
                      <stop offset="1" stopColor="hsl(var(--hero-from))" />
                    </linearGradient>
                  </defs>
                  <path
                    d="M-5 15 Q16 7 52 6 L22 16 Q74 5 135 11"
                    fill="none"
                    stroke="url(#ai-underline)"
                    strokeWidth="3.5"
                    opacity=".6"
                    strokeLinecap="round"
                  />
                </svg>
              </span>
              {t("aiHome.subtitle")}
            </h1>
            <p className="mt-5 text-muted-foreground">{t("aiHome.intro")}</p>
          </div>
          <div className="mb-1.5 flex h-8 w-ai-home max-w-full self-center">
            {(!kind || !model) && (
              <button
                type="button"
                onClick={() => setSettings(true)}
                disabled={job.busy || applying}
                className="ai-model-badge flex max-w-full items-center gap-2 rounded-full px-4 text-xs font-semibold text-primary"
              >
                <span className="ai-tag">New</span>
                <span className="truncate">
                  {model
                    ? t("aiHome.connected", { model })
                    : anyModel
                      ? setupLabel
                      : t("aiHome.model")}
                </span>
              </button>
            )}
          </div>
          {controls}
          <span className="mt-3 text-center text-xs text-tertiary">{t("aiHome.disclosure")}</span>
        </>
      )}
      <div
        className={cn(
          "flex flex-col gap-3",
          !home
            ? "min-h-0 flex-1 overflow-y-auto"
            : entries || result || job.busy || job.error
              ? "mt-4 w-ai-home max-w-full self-center"
              : "",
        )}
      >
        {entries ? (
          <>
            <Button variant="outline" size="sm" onClick={() => void history(true)}>
              {t("ai.clear")}
            </Button>
            {entries.map((e, index) => {
              const snapshot = e.snapshot;
              const previous = snapshot
                ? entries.slice(index + 1).find((entry) => entry.snapshot)?.snapshot
                : undefined;
              const diff =
                snapshot && previous && diffIndex === index
                  ? diffMermaid(previous.code, snapshot.code)
                  : null;
              return (
                <article
                  key={index}
                  data-ai-history-card=""
                  className="rounded-lg border border-border bg-background p-3 text-left"
                >
                  <button
                    type="button"
                    className="w-full text-left"
                    onClick={() => {
                      setKind(undefined);
                      setResult(undefined);
                      setRemoved(undefined);
                      setAttachment(null);
                      setOptions(defaultImageOptions);
                      open(e.task === "probe" ? "agent" : e.task, e.prompt);
                      setPrompt(e.prompt);
                      setEntries(null);
                    }}
                  >
                    <strong className="block truncate">{e.prompt}</strong>
                    <p className="line-clamp-3 text-xs">{e.answer}</p>
                  </button>
                  {snapshot && (
                    <div className="mt-2 flex flex-wrap items-center gap-2">
                      <Button
                        size="sm"
                        disabled={applying || historyBusy !== null}
                        onClick={() => void applyVersion(e, index)}
                      >
                        {t("ai.historyApply")}
                      </Button>
                      {previous && (
                        <>
                          <Button
                            size="sm"
                            variant="outline"
                            data-ai-diff-toggle=""
                            onClick={() => setDiffIndex(diffIndex === index ? null : index)}
                          >
                            {t("ai.historyDiff")}
                          </Button>
                          <Button
                            size="sm"
                            variant="outline"
                            data-ai-compare-toggle=""
                            onClick={() => void openCompare(index, previous, snapshot)}
                          >
                            {t("ai.historyCompare")}
                          </Button>
                        </>
                      )}
                    </div>
                  )}
                  {diff && (
                    <div data-ai-diff="" className="mt-2 rounded-md bg-secondary p-2 text-xs">
                      <div className="mb-1 text-muted-foreground">
                        {t("ai.diffSummary", diffStats(diff))}
                      </div>
                      <pre className="max-h-48 overflow-auto whitespace-pre-wrap">
                        {diff.map((line, i) => (
                          <div
                            key={i}
                            data-diff-kind={line.kind}
                            className={cn(
                              line.kind === "added" && "text-primary",
                              line.kind === "removed" && "text-destructive line-through opacity-70",
                            )}
                          >
                            {line.kind === "added" ? "+ " : line.kind === "removed" ? "- " : "  "}
                            {line.text}
                          </div>
                        ))}
                      </pre>
                    </div>
                  )}
                </article>
              );
            })}
          </>
        ) : (
          <>
            {task === "ocr" && (
              <AiImageReview
                key={attachment ? imageVersion : selectedImage}
                source={result || job.busy ? reviewImage : source}
                disabled={job.busy || applying || reading}
                pick={() => file.current?.click()}
                remove={() => changeFile(null)}
              />
            )}
            {!home && !result && !job.busy && (
              <>
                {task !== "ocr" && (
                  <div className="flex items-center justify-center gap-2 py-3 text-base font-semibold">
                    <Sparkles className="text-primary" size={22} />
                    {t("ai.welcome")}
                  </div>
                )}
                {task === "agent" && (
                  <div className={cn("grid gap-3", home ? "grid-cols-4" : "grid-cols-2")}>
                    {AI_TASKS.slice(1, 5).map((item) => (
                      <button
                        key={item}
                        className="rounded-lg border border-border bg-background p-4 text-left hover:border-primary"
                        onClick={() => open(item, prompt)}
                      >
                        {t(`ai.task.${item}`)}
                      </button>
                    ))}
                  </div>
                )}
                {(task === "diagram" || task === "agent") && (
                  <>
                    {[1, 2, 3].map((i) => (
                      <button
                        key={i}
                        className="rounded-md bg-secondary px-3 py-2 text-left text-xs hover:text-primary"
                        onClick={() => setPrompt(t(`ai.example.${i}`))}
                      >
                        {t(`ai.example.${i}`)}
                      </button>
                    ))}
                  </>
                )}
                {task === "generate" && (
                  <select
                    className="rounded-md border border-border bg-background p-2"
                    aria-label={t("ai.size")}
                    value={size}
                    onChange={(e) => setEditorSize(e.target.value)}
                  >
                    {["1024x1024", "1024x1536", "1536x1024"].map((v) => (
                      <option key={v}>{v}</option>
                    ))}
                  </select>
                )}
                <p className="text-xs leading-5 text-muted-foreground">{t(`ai.scope.${task}`)}</p>
              </>
            )}
            {job.busy && <p role="status">{t("ai.working")}</p>}
            {job.busy && job.partial && (
              <pre
                data-ai-stream=""
                className="max-h-48 shrink-0 overflow-auto whitespace-pre-wrap break-words rounded-md bg-secondary p-3 text-xs"
                ref={(node) => {
                  if (node) node.scrollTop = node.scrollHeight;
                }}
              >
                {job.partial}
              </pre>
            )}
            {/* 流式文字能画出来的那部分：模型还在写就先给用户看 */}
            {job.busy && job.live && diagramTask && (
              <div
                data-ai-live-preview=""
                aria-label={t("ai.livePreview")}
                className={cn("shrink-0 rounded-lg bg-background p-2", home ? "h-80" : "h-56")}
              >
                {preview(job.live)}
              </div>
            )}
            {result && (
              <>
                {result.original && (
                  <p className="whitespace-pre-wrap rounded-md bg-secondary p-3">
                    {result.original}
                  </p>
                )}
                {task === "ocr" ? (
                  <label className="flex shrink-0 flex-col gap-2 font-medium">
                    {t("aiReview.correct")}
                    <textarea
                      className="min-h-32 resize-y rounded-md border border-border bg-background p-3 font-normal outline-none focus:border-primary"
                      disabled={applying}
                      value={correction}
                      maxLength={64000}
                      onChange={(e) => setCorrection(e.target.value)}
                    />
                  </label>
                ) : result.diagram?.preview ? (
                  <div
                    className={cn("shrink-0 rounded-lg bg-background p-2", home ? "h-80" : "h-56")}
                  >
                    {preview(result.diagram.preview)}
                  </div>
                ) : picture ? (
                  <img
                    alt={t("ai.preview")}
                    src={result.answer}
                    className="max-h-80 object-contain"
                  />
                ) : (
                  <p className="whitespace-pre-wrap break-words">{result.answer}</p>
                )}
                {invalid && (
                  <p role="alert" className="text-destructive">
                    {t("ai.error.response")}{" "}
                    {result.diagram?.issues.map((i) => i.line + " · " + i.message).join("\n")}
                  </p>
                )}
                {!!result.fixes?.length && (
                  // 模型的回答进解析器之前自动修过的地方：一条提示，明细放在悬停里
                  <p className="text-xs text-muted-foreground" title={result.fixes.join("\n")}>
                    {t("ai.fixed", { count: result.fixes.length })}
                  </p>
                )}
                {!!result.diagram?.missing_stencils?.length && (
                  // 回图里有节点引用了没装载的符号包：先按内置替身画了，说清楚是哪几个
                  <p role="status" className="text-xs text-muted-foreground">
                    {t("ai.stencilMissing", {
                      count: result.diagram.missing_stencils.length,
                      list: result.diagram.missing_stencils.join(", "),
                    })}
                  </p>
                )}
                <div className="flex flex-wrap items-center gap-2">
                  {!picture && <AiCopyText text={task === "ocr" ? correction : result.answer} />}
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={applying || empty || (task === "ocr" && reviewImage !== source)}
                    onClick={() => void send()}
                  >
                    {t("aiReview.retry")}
                  </Button>
                  {task === "ocr" && (
                    <Button
                      variant="ghost"
                      size="sm"
                      disabled={applying || correction === result.answer}
                      onClick={() => setCorrection(result.answer)}
                    >
                      {t("aiReview.restore")}
                    </Button>
                  )}
                </div>
                {canApply && (
                  <div className="flex flex-wrap gap-2">
                    {!home && (
                      <Button disabled={applying} onClick={() => void apply(false)}>
                        {t("ai.apply")}
                      </Button>
                    )}
                    {canCreate && (
                      <Button
                        disabled={applying}
                        variant={home ? "default" : "outline"}
                        onClick={() => void apply(true)}
                      >
                        {t("ai.create")}
                      </Button>
                    )}
                  </div>
                )}
              </>
            )}
          </>
        )}
        {job.error && (
          <div className="flex shrink-0 items-center gap-2">
            <p role="alert" className="flex-1 text-xs text-destructive">
              {t(job.error === "timeout" ? "ai.requestTimeout" : `ai.error.${job.error}`)}
            </p>
            {!result &&
              ["timeout", "connection", "response", "rate_limit", "context"].includes(
                job.error,
              ) && (
                <Button
                  size="sm"
                  variant="outline"
                  disabled={job.busy || applying || empty}
                  onClick={() => (model ? void send() : setSettings(true))}
                >
                  {t("ai.retry")}
                </Button>
              )}
          </div>
        )}
      </div>
      {home && !entries && !result && !job.busy && (
        <AiSuggestions
          catalog={catalog}
          kind={kind}
          choose={choose}
          fill={(value) => {
            setPrompt(value);
            input.current?.focus();
            input.current?.scrollIntoView({ block: "center", behavior: "smooth" });
          }}
        />
      )}
      {!home && controls}
      {compare &&
        createPortal(
          <Modal
            title={t("ai.compareTitle")}
            onClose={() => setCompare(null)}
            className="w-dialog-w"
          >
            <div className="grid max-h-dialog-h grid-cols-2 gap-4 overflow-y-auto p-4 text-xs">
              {(
                [
                  ["ai.versionOld", compare.before],
                  ["ai.versionNew", compare.after],
                ] as const
              ).map(([label, page]) => (
                <section key={label} className="flex min-w-0 flex-col gap-2">
                  <h3 className="font-medium">{t(label)}</h3>
                  <div
                    data-compare-preview={label}
                    className="flex h-56 items-center justify-center rounded-lg bg-background p-2"
                  >
                    {page ? (
                      preview(page)
                    ) : (
                      <span role="status" className="text-muted-foreground">
                        {compare.error ? t(`ai.error.${compare.error}`) : t("ai.comparePending")}
                      </span>
                    )}
                  </div>
                </section>
              ))}
            </div>
          </Modal>,
          document.body,
        )}
      {settings &&
        createPortal(
          <Modal
            title={t("ai.configure")}
            onClose={() => setSettings(false)}
            className="w-dialog-w"
          >
            <div className="max-h-dialog-h overflow-y-auto p-5">
              <AiPreferences
                changed={(next) => {
                  setConfig(next);
                  job.setError("");
                  setResult(undefined);
                }}
              />
            </div>
          </Modal>,
          document.body,
        )}
    </section>
  );
}
