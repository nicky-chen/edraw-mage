import { useEffect } from "react";

/**
 * 启动画面至少停留这么久：应用早就就绪，也要等图标弹完、呼吸满一轮再揭页，不然像一闪而过。
 * 图标的时长在 index.html 的样式里（0.72 秒弹出、1.2 秒起每 2.8 秒一轮），契约锁钉着这几个数的关系。
 */
export const STARTUP_MIN_HOLD_MS = 4000;
/** 首屏提交的兜底时限：首屏迟迟不提交，也不让启动壳一直挡着。 */
export const STARTUP_READY_FALLBACK_MS = 3000;
/** 揭开主界面后启动壳要淡出，淡完再从文档里移除。 */
export const STARTUP_REMOVE_MS = 500;

/** 揭开主界面的标记：index.html 的内联样式按它让 #root 淡入、启动壳淡出。 */
const READY_CLASS = "startup-ready";

/** 揭开主界面要等的两件事：停留够最短时长、首屏已提交。 */
type StartupCondition = "hold" | "ready";
const CONDITIONS: readonly StartupCondition[] = ["hold", "ready"];

export interface StartupShell {
  /** 首屏提交后调一次；重复调用没有副作用。 */
  ready(): void;
  /** 语言包就绪后填上图标下方的产品名（与标题栏同一个词条）。 */
  name(text: string): void;
  /** 语言包就绪后补上读屏文案。 */
  label(text: string): void;
}

/** 退场握手：两件事各到一次，都到了才揭开，只揭开一次——首屏没提交就撤会露出空白。 */
function createStartupReveal(reveal: () => void) {
  const pending = new Set<string>(CONDITIONS);
  const done = (condition: StartupCondition) => {
    if (!pending.delete(condition)) return;
    if (pending.size === 0) reveal();
  };
  return done;
}

/**
 * 入口最先调用：页面上是 index.html 内联的启动壳（居中的应用图标，弹出后呼吸闪烁），
 * 起好最短停留与兜底时限，返回的句柄在语言包就绪、首屏提交时各用一次。
 * 页面上没有启动壳时什么都不做。
 */
export function startStartupShell(doc: Document = document): StartupShell {
  const shell = doc.getElementById("startup");
  if (!shell) return { ready: () => {}, name: () => {}, label: () => {} };
  const name = shell.querySelector(".startup-name");

  const done = createStartupReveal(() => {
    doc.body.classList.add(READY_CLASS);
    setTimeout(() => shell.remove(), STARTUP_REMOVE_MS);
  });
  // 没有动画可看时不必为了看完它多停；自动化驾驭（冒烟脚本的浏览器）下也不停——每个用例都要加载页面。
  const view = doc.defaultView;
  const reducedMotion = view?.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
  if (reducedMotion || view?.navigator.webdriver) done("hold");
  else setTimeout(() => done("hold"), STARTUP_MIN_HOLD_MS);
  setTimeout(() => done("ready"), STARTUP_READY_FALLBACK_MS);

  return {
    ready: () => done("ready"),
    name: (text) => {
      if (name) name.textContent = text;
    },
    label: (text) => shell.setAttribute("aria-label", text),
  };
}

/** 挂在应用旁边：React 首屏提交后通知启动壳。 */
export function StartupReady({ onCommit }: { onCommit: () => void }) {
  useEffect(() => {
    onCommit();
  }, [onCommit]);
  return null;
}
