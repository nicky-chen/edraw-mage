import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  STARTUP_MIN_HOLD_MS,
  STARTUP_READY_FALLBACK_MS,
  STARTUP_REMOVE_MS,
  StartupReady,
  startStartupShell,
} from "./startupShell";

/** 用 index.html 里真正的启动壳：文档与这里的选择器对不上时，用例先坏。 */
function mountShell(): HTMLElement {
  const html = readFileSync(resolve(process.cwd(), "index.html"), "utf8");
  document.body.innerHTML = html.match(/<body>([\s\S]*?)<script/)?.[1] ?? "";
  return document.getElementById("startup")!;
}

const revealed = () => document.body.classList.contains("startup-ready");

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  document.body.classList.remove("startup-ready");
  document.body.innerHTML = "";
});

describe("startStartupShell", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  it("停留够时、首屏提交，两件都到了才揭开主界面", () => {
    mountShell();
    const shell = startStartupShell();
    shell.ready();
    expect(revealed()).toBe(false);
    vi.advanceTimersByTime(STARTUP_MIN_HOLD_MS - 1);
    expect(revealed()).toBe(false);
    vi.advanceTimersByTime(1);
    expect(revealed()).toBe(true);
  });

  it("首屏迟迟不提交：兜底时限到了算已提交，停留不够仍不揭页", () => {
    mountShell();
    startStartupShell();
    const first = Math.min(STARTUP_READY_FALLBACK_MS, STARTUP_MIN_HOLD_MS);
    vi.advanceTimersByTime(first - 1);
    expect(revealed()).toBe(false);
    vi.advanceTimersByTime(Math.max(STARTUP_READY_FALLBACK_MS, STARTUP_MIN_HOLD_MS) - first + 1);
    expect(revealed()).toBe(true);
  });

  it("系统要求减少动态效果：没有动画可看也不必多停，首屏一提交就揭开", () => {
    vi.stubGlobal("matchMedia", (query: string) => ({ matches: true, media: query }));
    mountShell();
    const shell = startStartupShell();
    expect(revealed()).toBe(false);
    shell.ready();
    expect(revealed()).toBe(true);
  });

  it("自动化驾驭（冒烟脚本的浏览器）下不停留：首屏一提交就揭开", () => {
    mountShell();
    Object.defineProperty(navigator, "webdriver", { value: true, configurable: true });
    const shell = startStartupShell();
    expect(revealed()).toBe(false);
    shell.ready();
    expect(revealed()).toBe(true);
    delete (navigator as { webdriver?: boolean }).webdriver;
  });

  it("揭开 0.5 秒后移除启动壳；重复通知不重复处理", () => {
    mountShell();
    const remove = vi.spyOn(HTMLElement.prototype, "remove");
    const shell = startStartupShell();
    shell.ready();
    vi.advanceTimersByTime(STARTUP_MIN_HOLD_MS);
    expect(revealed()).toBe(true);
    shell.ready();
    vi.advanceTimersByTime(STARTUP_REMOVE_MS - 1);
    expect(document.getElementById("startup")).not.toBeNull();
    vi.advanceTimersByTime(1);
    expect(document.getElementById("startup")).toBeNull();
    expect(remove).toHaveBeenCalledTimes(1);
    expect(() => shell.ready()).not.toThrow();
  });

  it("语言包就绪后填上图标下方的产品名与读屏文案；在那之前名字是空的", () => {
    const shell = mountShell();
    expect(shell.querySelector(".startup-name")).toHaveTextContent("");
    const startup = startStartupShell();
    startup.name("句芒图示");
    startup.label("正在启动…");
    expect(shell.querySelector(".startup-name")).toHaveTextContent("句芒图示");
    expect(shell).toHaveAttribute("aria-label", "正在启动…");
  });

  it("页面上没有启动壳时照常可用", () => {
    document.body.innerHTML = '<div id="root"></div>';
    const shell = startStartupShell();
    expect(() => {
      shell.name("句芒图示");
      shell.label("正在启动…");
      shell.ready();
      vi.advanceTimersByTime(STARTUP_READY_FALLBACK_MS);
    }).not.toThrow();
    expect(revealed()).toBe(false);
  });
});

describe("StartupReady", () => {
  it("首屏提交后通知一次，重渲染不再通知", () => {
    const onCommit = vi.fn();
    const view = render(<StartupReady onCommit={onCommit} />);
    expect(onCommit).toHaveBeenCalledTimes(1);
    view.rerender(<StartupReady onCommit={onCommit} />);
    expect(onCommit).toHaveBeenCalledTimes(1);
  });
});
