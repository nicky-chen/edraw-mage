import { PROJECT_FORMATS } from "@/lib/export";
import { createContext, useContext, useState, useRef, useEffect, useCallback } from "react";
import { isTauri } from "@tauri-apps/api/core";
import { useTranslation } from "react-i18next";
import { project } from "@/lib/ipc";
import type { ProjectReply } from "@/lib/types/bindings/ProjectReply";
import type { SceneDto } from "@/lib/types/bindings/SceneDto";
import { Modal } from "./ui/Modal";
import { ProjectPassword } from "./ProjectPassword";
import { protectProject, unlockProject } from "@/lib/protectedProject";
import { Button } from "./ui/button";

type SaveTarget = { id: string; proceed?: () => void };
type Row = Extract<ProjectReply, { kind: "records" }>["rows"][number];
type Projects = {
  save: (saveAs?: boolean) => void;
  savePage: (page: string) => void;
  pick: (copy: boolean) => void;
  /** 桌面端把工程文件拖进窗口：按路径读副本打开。 */
  openPath: (path: string) => void;
  /** 浏览器里把工程文件拖进页面：读成 data URL 走「导入」。 */
  openFile: (file: File) => void;
  manage: (templates: boolean) => void;
  recover: () => void;
  protect: () => void;
  adopt: (reply: ProjectReply) => void;
};
export const ProjectContext = createContext<Projects | null>(null);
function download(data: string, title: string) {
  const bytes = Uint8Array.from(atob(data), (c) => c.charCodeAt(0));
  const url = URL.createObjectURL(new Blob([bytes], { type: "application/octet-stream" }));
  const link = document.createElement("a");
  link.href = url;
  link.download = title.replace(/[/\\:]/g, "_") + "." + PROJECT_FORMATS[0].extension;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 30000);
}
async function saveProject(id: string, saveAs: boolean) {
  const result = await project(
    isTauri() ? { kind: "save", id, save_as: saveAs } : { kind: "export", id },
  );
  if (result.kind === "file") download(result.data, result.title);
  return result.kind !== "cancelled";
}
export function useProjectFiles(
  scene: SceneDto | null,
  open: (s: SceneDto) => void,
  recover: () => void,
) {
  const { t } = useTranslation();
  const input = useRef<HTMLInputElement>(null);
  const [error, setError] = useState<{ message: string; retry?: SaveTarget } | null>(null);
  const [saving, setSaving] = useState(false);
  const [protection, setProtection] = useState<{ id: string } | { data: string } | null>(null);
  const [manager, setManager] = useState<"templates" | "versions" | null>(null);
  const [restoring, setRestoring] = useState(false);
  const [pending, setPending] = useState<{ id: string; title: string; proceed: () => void } | null>(
    null,
  );
  const report = useCallback(
    (e: unknown) => setError({ message: e instanceof Error ? e.message : String(e) }),
    [],
  );
  /**
   * 打开工程文件的请求排成一条队：一次拖进 N 个文件时逐个发 IPC、逐个装进编辑器。各发各的话，
   * 引擎按抢到锁的顺序换「当前编辑器」、前端按应答到达的顺序装场景，两个「最后一个」可以不是同一份
   * （大工程序列化慢，被小工程反超）——界面显示 X、引擎里当前的是 Y。排成队之后请求的顺序就是
   * 应答的顺序，也就是引擎最终停在的那一份，与用户拖进来的文件顺序一致。
   */
  const queue = useRef(Promise.resolve());
  const adopt = (reply: ProjectReply) => {
    if (reply.kind === "protected") {
      setProtection({ data: reply.data });
      return;
    }
    if (reply.kind !== "opened") return;
    setManager(null);
    open(reply.scene);
    if (reply.warnings.length) {
      const messages = new Map([
        ["drawio:shape", t("project.drawioShape")],
        ["drawio:hidden", t("project.drawioHidden")],
        ["drawio:style", t("project.drawioStyle")],
        ["drawio:edge", t("project.drawioEdge")],
      ]);
      const details: string[] = [];
      const packs = new Set<string>();
      for (const key of reply.warnings) {
        const text = messages.get(key);
        if (!text && key.includes("/")) packs.add(key.split("/")[0]);
        else details.push(text ?? key);
      }
      if (packs.size) {
        const names = [...packs].slice(0, 5).join(", ") + (packs.size > 5 ? "…" : "");
        details.push(t("project.missingPacks", { total: packs.size, names }));
      }
      report([t("project.warnings"), ...details].join(" "));
    }
  };
  /** 排到队尾：等前面的文件都装进编辑器，再发这一个的 IPC、再装它。失败只报错，不挡后面的。 */
  const enqueue = (request: () => Promise<ProjectReply>) => {
    queue.current = queue.current.then(request).then(adopt).catch(report);
  };
  const writeProject = useCallback(
    async (target: SaveTarget, saveAs: boolean) => {
      setSaving(true);
      try {
        const saved = await saveProject(target.id, saveAs);
        setError(null);
        if (saved && target.proceed) {
          setPending(null);
          target.proceed();
        }
      } catch (e) {
        setError({
          message: e instanceof Error ? e.message : String(e),
          retry: isTauri() ? target : undefined,
        });
      } finally {
        setSaving(false);
      }
    },
    [],
  );
  const save = useCallback(
    (saveAs = false) => {
      if (scene) void writeProject({ id: scene.doc.id }, saveAs);
    },
    [scene, writeProject],
  );
  const pick = (copy: boolean) => {
    if (!copy && isTauri()) void project({ kind: "open" }).then(adopt).catch(report);
    else input.current?.click();
  };
  /** 浏览器里的文件（选择框选的、拖进来的都一样）：读成 data URL 走「导入」。导出的 SVG / PNG 里嵌着源数据也认。 */
  const readFile = (file: File) => {
    if (file.size > 50 * 1024 * 1024) {
      report(t("project.tooLarge"));
      return;
    }
    const reader = new FileReader();
    // 读文件可以各读各的，发出去的请求要排队（见 enqueue）
    reader.onload = () =>
      enqueue(() => project({ kind: "import", data: String(reader.result).split(",")[1] ?? "" }));
    reader.onerror = () => report(t("project.readError"));
    reader.readAsDataURL(file);
  };
  const openPath = (path: string) => enqueue(() => project({ kind: "open_path", path }));
  const beforeClose = useCallback(
    async (id: string, title: string, proceed: () => void) => {
      if (!isTauri()) {
        proceed();
        return;
      }
      try {
        const reply = await project({ kind: "status", id });
        if (reply.kind === "changed" && reply.changed) setPending({ id, title, proceed });
        else proceed();
      } catch (e) {
        report(e);
      }
    },
    [report],
  );
  async function discard() {
    if (!pending) return;
    try {
      await project({ kind: "discard", id: pending.id });
      pending.proceed();
      setPending(null);
    } catch (e) {
      report(e);
    }
  }
  const submitPassword = async (password: string) => {
    if (!protection) return false;
    if ("data" in protection) {
      const data = await unlockProject(protection.data, password).catch(() => {
        throw new Error(t("protect.invalid"));
      });
      const opened = await project({ kind: "import", data });
      if (opened.kind !== "opened") throw new Error(t("protect.invalid"));
      adopt(opened);
      return true;
    }
    const archive = await project({ kind: "export", id: protection.id });
    if (archive.kind !== "file") throw new Error(t("protect.failed"));
    const data = await protectProject(archive.data, password);
    if (isTauri())
      return (await project({ kind: "save_protected", id: protection.id, data })).kind === "done";
    download(data, archive.title + "-protected");
    return true;
  };
  const files: Projects = {
    protect: () => {
      if (scene) setProtection({ id: scene.doc.id });
    },
    adopt,
    recover,
    save,
    savePage: (page) => {
      if (!scene) return;
      void project({ kind: "save_page", id: scene.doc.id, page })
        .then((reply) => {
          if (reply.kind === "file") download(reply.data, reply.title);
        })
        .catch(report);
    },
    pick,
    openPath,
    openFile: readFile,
    manage: (templates) => setManager(templates ? "templates" : "versions"),
  };
  return {
    files,
    beforeClose,
    report,
    saveTab: (id: string) => writeProject({ id }, true),
    dialogs: (
      <>
        <input
          hidden
          type="file"
          ref={input}
          accept=".emage,.drawio,.xml,.png,.svg"
          onChange={(e) => {
            const file = e.target.files?.[0];
            e.target.value = "";
            if (file) readFile(file);
          }}
        />
        {manager && scene && (
          <Modal
            title={t(manager === "templates" ? "start.personalTemplates" : "project.versions")}
            className="h-dialog-h w-dialog-w"
            onClose={() => {
              if (!restoring) setManager(null);
            }}
          >
            <div className="min-h-0 flex-1 overflow-auto p-4">
              <Records
                onRestoring={setRestoring}
                owner={manager === "templates" ? null : scene.doc.id}
                title={scene.doc.title}
              />
            </div>
          </Modal>
        )}
        {pending && (
          <Modal title={pending.title} onClose={() => !saving && setPending(null)} className="w-96">
            <p className="p-5 text-sm">{t("project.unsaved")}</p>
            <div className="flex justify-end gap-2 p-4">
              <Button disabled={saving} variant="outline" onClick={() => setPending(null)}>
                {t("common.cancel")}
              </Button>
              <Button disabled={saving} variant="outline" onClick={() => void discard()}>
                {t("project.discard")}
              </Button>
              <Button disabled={saving} onClick={() => void writeProject(pending, false)}>{t("qat.save")}</Button>
            </div>
          </Modal>
        )}
        {protection && (
          <ProjectPassword
            opening={"data" in protection}
            close={() => setProtection(null)}
            submit={submitPassword}
          />
        )}
        {error && (
          <Modal title={t("project.notice")} className="w-96" onClose={() => !saving && setError(null)}>
            <p role="alert" className="max-h-72 overflow-auto break-words p-5 text-sm">
              {error.message}
            </p>
            {error.retry && (
              <div className="flex justify-end gap-2 p-4">
                <Button disabled={saving} variant="outline" onClick={() => setError(null)}>
                  {t("common.cancel")}
                </Button>
                <Button
                  disabled={saving}
                  onClick={() => error.retry && void writeProject(error.retry, true)}
                >
                  {t("qat.fileMenu.saveAs")}
                </Button>
              </div>
            )}
          </Modal>
        )}
      </>
    ),
  };
}

export function Records({
  owner = null,
  title,
  onRestoring,
}: {
  owner?: string | null;
  title?: string;
  onRestoring?: (busy: boolean) => void;
}) {
  const { t, i18n } = useTranslation();
  const files = useContext(ProjectContext);
  const [busy, setBusy] = useState(false);
  const [rows, setRows] = useState<Row[]>([]);
  const [name, setName] = useState(title ?? "");
  const [rename, setRename] = useState("");
  const renameOrigin = useRef<HTMLButtonElement | null>(null);
  const nameInput = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (rename) {
      nameInput.current?.focus();
      nameInput.current?.select();
    } else if (renameOrigin.current) {
      renameOrigin.current.focus();
      renameOrigin.current = null;
    }
  }, [rename]);
  function cancelRename() {
    setRename("");
    setName(title ?? "");
  }
  const [remove, setRemove] = useState("");
  const [error, setError] = useState("");
  const available = !!files;
  useEffect(() => {
    if (!available) return;
    let active = true;
    void project({ kind: "list", owner })
      .then((r) => {
        if (active && r.kind === "records") setRows(r.rows);
      })
      .catch((e) => {
        if (active) setError(String(e));
      });
    return () => {
      active = false;
    };
  }, [owner, available]);
  async function restore(id: string) {
    if (busy || !files) return;
    setBusy(true);
    onRestoring?.(true);
    try {
      files.adopt(await project({ kind: "restore", id }));
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
      onRestoring?.(false);
    }
  }
  async function commit(removeId?: string) {
    if (busy) return;
    setBusy(true);
    try {
      if (removeId) await project({ kind: "delete", id: removeId });
      else if (rename) await project({ kind: "rename", id: rename, name });
      else await project({ kind: "store", owner, name });
      const result = await project({ kind: "list", owner });
      if (result.kind === "records") setRows(result.rows);
      setRename("");
      setRemove("");
      setError("");
      setName(title ?? "");
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  }
  return (
    <fieldset disabled={busy} className="flex min-w-0 flex-col gap-3 p-3">
      {(title !== undefined || rename) && (
        <form
          className="flex gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            void commit();
          }}
        >
          <input
            className="min-w-0 flex-1 rounded-md border border-border bg-background px-2 text-sm"
            ref={nameInput}
            aria-label={t("project.name")}
            onKeyDown={(event) => {
              if (event.key !== "Escape" || !rename || event.nativeEvent.isComposing) return;
              event.preventDefault();
              event.stopPropagation();
              cancelRename();
            }}
            value={name}
            onChange={(e) => setName(e.target.value)}
            maxLength={100}
          />
          {rename && (
            <Button
              type="button"
              variant="ghost"
              onClick={cancelRename}
            >
              {t("common.cancel")}
            </Button>
          )}
          <Button disabled={!name.trim()} type="submit">
            {t(rename ? "common.confirm" : owner ? "project.snapshot" : "project.template")}
          </Button>
        </form>
      )}
      {!rows.length && (
        <p className="p-4 text-center text-xs text-muted-foreground">
          {t(owner ? "project.noVersions" : "start.noPersonalTemplates")}
        </p>
      )}
      {rows.map(([id, label, time]) => (
        <div
          key={id}
          className="flex items-center gap-2 rounded-lg border border-border px-4 py-3 text-xs"
        >
          <button
            type="button"
            className="min-w-0 flex-1 truncate text-left text-sm hover:text-primary"
            title={t("project.copy")}
            onClick={() => void restore(id)}
          >
            {label}
            <span className="ml-3 text-xs text-muted-foreground">
              {new Date(time).toLocaleString(i18n.language)}
            </span>
          </button>
          <Button
            size="sm"
            variant="ghost"
            onClick={(event) => {
              renameOrigin.current = event.currentTarget;
              setRename(id);
              setName(label);
            }}
          >
            {t("project.rename")}
          </Button>
          {remove === id ? (
            <>
              <Button size="sm" variant="outline" onClick={() => setRemove("")}>
                {t("common.cancel")}
              </Button>
              <Button size="sm" variant="destructive" onClick={() => void commit(id)}>
                {t("common.confirm")}
              </Button>
            </>
          ) : (
            <Button size="sm" variant="ghost" onClick={() => setRemove(id)}>
              {t("common.delete")}
            </Button>
          )}
        </div>
      ))}
      {error && (
        <p role="alert" className="text-xs text-destructive">
          {error}
        </p>
      )}
    </fieldset>
  );
}
