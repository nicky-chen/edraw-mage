import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import {
  ArrowLeft,
  ArrowUp,
  History,
  Paperclip,
  Plus,
  Sparkles,
  Square,
  X,
  Settings2,
} from "lucide-react";
import { localAi } from "@/lib/ipc";
import { cn } from "@/lib/utils";
import type { AiConfig } from "@/lib/types/bindings/AiConfig";
import type { AiExchange } from "@/lib/types/bindings/AiExchange";
import type { AiReply } from "@/lib/types/bindings/AiReply";
import type { AiTask } from "@/lib/types/bindings/AiTask";
import type { SceneDto } from "@/lib/types/bindings/SceneDto";
import type { PagePreview } from "@/lib/types/bindings/PagePreview";
import { Button } from "./ui/button";
import { Modal } from "./ui/Modal";

type Ready = Extract<AiReply, { kind: "ready" }>;
type Task = Exclude<AiTask, "probe">;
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
  const [error, setError] = useState("");
  const current = useRef(0);
  const job = useRef("");
  const stop = () => {
    current.current++;
    if (job.current) void localAi({ kind: "stop", id: job.current }).catch(() => {});
    job.current = "";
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
      if (serial === current.current) setBusy(false);
    }
  }
  return { busy, error, setError, run, stop };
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

export function AiWorkspace({ home = false, zoom = 1 }: { home?: boolean; zoom?: number }) {
  const { t } = useTranslation();
  const { task, open, onApply, preview, initial } = useContext(AiContext);
  const [prompt, setPrompt] = useState(initial ?? "");
  const [config, setConfig] = useState<AiConfig>();
  const [settings, setSettings] = useState(false);
  const [entries, setEntries] = useState<AiExchange[] | null>(null);
  const [result, setResult] = useState<Ready>();
  const [size, setSize] = useState("1024x1024");
  const [attachment, setAttachment] = useState<string | null>(null);
  const [applying, setApplying] = useState(false);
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
  const model =
    task === "generate"
      ? config?.image_model
      : picture
        ? config?.edit_model
        : task === "ocr" || attachment
          ? config?.vision_model
          : config?.model;
  const attach = ["diagram", "agent", "analyze", "ocr"].includes(task);
  const send = async () => {
    if (job.busy || applying) return;
    if (!model) {
      setSettings(true);
      return;
    }
    setResult(undefined);
    setEntries(null);
    const ready = await job.run(task, prompt, home, attachment, size);
    if (ready) setResult(ready);
  };
  const apply = async (created: boolean) => {
    if (!result || applying) return;
    setApplying(true);
    try {
      const reply = await localAi({ kind: "apply", id: result.id, new_document: created, zoom });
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
  const invalid = result?.diagram && !result.diagram.preview;
  const canApply = result && !invalid && task !== "analyze" && task !== "help";
  const canCreate = ["diagram", "agent", "generate", "ocr"].includes(task);
  const controls = (
    <div
      className={cn(
        "flex shrink-0 flex-col gap-2 rounded-xl border border-border bg-background p-3 focus-within:border-primary",
        home ? "h-ai-input w-ai-home max-w-full self-center" : "w-full",
      )}
    >
      <textarea
        aria-label={t("ai.prompt")}
        placeholder={t("ai.prompt")}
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
      {attachment && (
        <button onClick={() => setAttachment(null)} className="flex items-center gap-1 text-xs">
          <img alt="" src={attachment} className="h-7 w-7 object-contain" />
          {t("ai.remove")}
        </button>
      )}
      <div className="flex items-center gap-2">
        <button
          disabled={job.busy || applying}
          onClick={() => setSettings(true)}
          className="flex min-w-0 items-center gap-1 text-xs text-primary"
        >
          <Settings2 size={15} />
          <span className="truncate">{model || t("ai.configure")}</span>
        </button>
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
                if (!f) return;
                if (f.size > 20 * 1024 * 1024) {
                  job.setError("size");
                  return;
                }
                const reader = new FileReader();
                reader.onload = () => setAttachment(String(reader.result));
                reader.readAsDataURL(f);
              }}
            />
            <Button
              size="icon"
              variant="ghost"
              aria-label={t("ai.attach")}
              onClick={() => file.current?.click()}
            >
              <Paperclip size={17} />
            </Button>
          </>
        )}
        <Button
          size="icon"
          disabled={applying}
          onClick={() => (job.busy ? job.stop() : void send())}
          aria-label={t(job.busy ? "ai.stop" : "ai.send")}
        >
          {job.busy ? <Square size={15} /> : <ArrowUp size={18} />}
        </Button>
      </div>
    </div>
  );
  return (
    <section
      data-local-ai=""
      className={cn(
        "flex min-h-0 flex-col gap-4 bg-gradient-to-b from-accent to-background p-4 text-sm",
        home ? "mr-start-inset shrink-0 rounded-lg" : "w-ai-panel shrink-0 border-l border-border",
      )}
    >
      <div className="flex items-center gap-1">
        <Button
          size="icon"
          variant="ghost"
          aria-label={t("ai.back")}
          onClick={() => (entries ? setEntries(null) : open(task === "agent" ? null : "agent"))}
        >
          <ArrowLeft size={16} />
        </Button>
        <strong className="min-w-0 flex-1 truncate">{t(`ai.task.${task}`)}</strong>
        <Button
          variant="ghost"
          size="icon"
          aria-label={t("ai.new")}
          onClick={() => {
            job.stop();
            job.setError("");
            setResult(undefined);
            setEntries(null);
            setPrompt("");
            setAttachment(null);
          }}
        >
          <Plus size={16} />
        </Button>
        <Button
          variant="ghost"
          size="icon"
          aria-label={t("ai.history")}
          onClick={() => void history()}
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
      <div className={cn("flex flex-col gap-3", !home && "min-h-0 flex-1 overflow-y-auto")}>
        {home && controls}
        {entries ? (
          <>
            <Button variant="outline" size="sm" onClick={() => void history(true)}>
              {t("ai.clear")}
            </Button>
            {entries.map((e, index) => (
              <button
                key={index}
                className="rounded-lg border border-border bg-background p-3 text-left"
                onClick={() => {
                  open(e.task === "probe" ? "agent" : e.task, e.prompt);
                  setPrompt(e.prompt);
                  setEntries(null);
                }}
              >
                <strong>{e.prompt}</strong>
                <p className="line-clamp-3 text-xs">{e.answer}</p>
              </button>
            ))}
          </>
        ) : (
          <>
            {!result && !job.busy && (
              <>
                <div className="flex items-center justify-center gap-2 py-3 text-base font-semibold">
                  <Sparkles className="text-primary" size={22} />
                  {t("ai.welcome")}
                </div>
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
                    onChange={(e) => setSize(e.target.value)}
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
            {result && (
              <>
                {result.original && (
                  <p className="whitespace-pre-wrap rounded-md bg-secondary p-3">
                    {result.original}
                  </p>
                )}
                {result.diagram?.preview ? (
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
          <p role="alert" className="text-xs text-destructive">
            {t(`ai.error.${job.error}`)}
          </p>
        )}
      </div>
      {!home && controls}
      {settings && (
        <Modal title={t("ai.configure")} onClose={() => setSettings(false)} className="w-dialog-w">
          <div className="max-h-dialog-h overflow-y-auto p-5">
            <AiPreferences
              changed={(next) => {
                setConfig(next);
                setResult(undefined);
              }}
            />
          </div>
        </Modal>
      )}
    </section>
  );
}
