import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { changeLanguage } from "@/i18n";
import { localAi } from "@/lib/ipc";
import type { AiConfig } from "@/lib/types/bindings/AiConfig";
import type { AiReply } from "@/lib/types/bindings/AiReply";
import type { PagePreview } from "@/lib/types/bindings/PagePreview";
import { AI_TASKS, AiContext, AiWorkspace } from "./LocalAi";

const { mermaidParseMock } = vi.hoisted(() => ({ mermaidParseMock: vi.fn() }));
vi.mock("@/lib/ipc", () => ({
  localAi: vi.fn(),
  assetGet: vi.fn(),
  mermaidParse: mermaidParseMock,
}));

const mocked = vi.mocked(localAi);
const config: AiConfig = {
  model: "本地模型",
  timeout: 90,
  url: "http://127.0.0.1:11434",
  image_url: "http://127.0.0.1:7860",
  image_model: "",
  edit_model: "",
  vision_model: "",
};
const preferences: AiReply = { kind: "preferences", config, has_key: false };

/** 一页只有两个方框的预览（这里只关心它有没有被画出来、画的是哪一份）。 */
const page = {
  index: 0,
  id: "p",
  name: "",
  width: 200,
  height: 100,
  background: null,
  decorations: [],
  background_image: null,
  items: [
    { id: "a", kind: "shape", x: 10, y: 10, width: 80, height: 40, rotation: 0, raw_text: "开始" },
    { id: "b", kind: "shape", x: 110, y: 10, width: 80, height: 40, rotation: 0, raw_text: "审核" },
  ],
} as unknown as PagePreview;

function renderWorkspace(task: (typeof AI_TASKS)[number] | "edit_selection") {
  const preview = vi.fn((live: PagePreview) => (
    <svg data-preview="" aria-label={`${live.items.length} 项`} />
  ));
  const onApply = vi.fn();
  const view = render(
    <AiContext.Provider
      value={{ task, open: vi.fn(), onApply, preview, initial: "画一张订单流程" }}
    >
      <AiWorkspace />
    </AiContext.Provider>,
  );
  return { ...view, preview, onApply };
}

/** 面板底部的发送按钮。 */
const send = () => fireEvent.click(screen.getByRole("button", { name: "发送" }));

/** 起任务回一个任务号；轮询按顺序回这些，用完了一直回最后一个（组件会一直轮询到卸载）。 */
function replyWith(polls: AiReply[], start: AiReply = { kind: "pending", id: "1" }) {
  mocked.mockImplementation(async (req) => {
    if (req.kind === "preferences") return preferences;
    if (req.kind === "start") return start;
    if (req.kind === "poll") return polls.length > 1 ? polls.shift()! : polls[0];
    return { kind: "stopped" };
  });
}

describe("AiWorkspace", () => {
  beforeEach(async () => {
    await changeLanguage("zh");
    window.localStorage.setItem("language", "zh");
    mocked.mockReset();
  });

  it("模型还在写的时候，流式文字下面画引擎试出来的实时预览", async () => {
    replyWith([
      { kind: "pending", id: "1", partial: 'flowchart TD\n  a["开始"] -->' },
      {
        kind: "pending",
        id: "1",
        partial: 'flowchart TD\n  a["开始"] --> b["审核"]',
        preview: page,
      },
    ]);
    const { preview } = renderWorkspace("diagram");
    await screen.findByDisplayValue("画一张订单流程");
    send();
    // 还画不出东西：只有流式文字，没有预览
    await waitFor(() =>
      expect(document.querySelector("[data-ai-stream]")).toHaveTextContent("开始"),
    );
    expect(document.querySelector("[data-ai-live-preview]")).toBeNull();
    expect(preview).not.toHaveBeenCalled();
    // 引擎试解析出东西了：画在流式文字下面
    await waitFor(() => expect(document.querySelector("[data-ai-live-preview]")).not.toBeNull());
    expect(document.querySelector("[data-ai-stream]")).toHaveTextContent("审核");
    expect(preview).toHaveBeenCalledWith(page);
    expect(document.querySelector("[data-preview]")).toHaveAttribute("aria-label", "2 项");
  });

  it("不是图示任务时不画实时预览（文字任务没有可画的东西）", async () => {
    replyWith([{ kind: "pending", id: "1", partial: "改写后的文字", preview: page }]);
    const { preview } = renderWorkspace("rewrite");
    await screen.findByDisplayValue("画一张订单流程");
    send();
    await waitFor(() =>
      expect(document.querySelector("[data-ai-stream]")).toHaveTextContent("改写"),
    );
    expect(document.querySelector("[data-ai-live-preview]")).toBeNull();
    expect(preview).not.toHaveBeenCalled();
  });

  it("回图里有节点引用了没装载的符号包：先按内置形状画，并说清楚是哪几个", async () => {
    replyWith([
      {
        kind: "ready",
        id: "1",
        answer: "画好了",
        original: "flowchart TD\n  a --> b",
        diagram: { issues: [], preview: page, missing_stencils: ["nope/box", "nope/lid"] },
      },
    ]);
    renderWorkspace("diagram");
    await screen.findByDisplayValue("画一张订单流程");
    send();
    const notice = await screen.findByText(/有 2 个节点引用的符号包没有装载/);
    expect(notice).toHaveTextContent("nope/box, nope/lid");
    expect(notice).toHaveAttribute("role", "status");
  });

  it("各种失败各有文案；限流与上下文过长也和超时一样可以重试，密钥和模型的问题不给重试", async () => {
    const cases: [string, string, boolean][] = [
      ["key", "凭据无效，请检查密钥。", false],
      ["model_missing", "模型不存在，请检查模型名称或先下载模型。", false],
      ["rate_limit", "服务限流了，稍等片刻再重试。", true],
      ["context", "输入超出了模型的上下文长度，请精简描述或换用上下文更长的模型。", true],
      ["connection", "请检查本地服务和模型名称。", true],
    ];
    for (const [reason, text, retry] of cases) {
      replyWith([], { kind: "failed", reason });
      const view = renderWorkspace("diagram");
      await screen.findByDisplayValue("画一张订单流程");
      send();
      expect(await screen.findByRole("alert"), reason).toHaveTextContent(text);
      const button = screen.queryByRole("button", { name: "重试" });
      if (retry) expect(button, reason).toBeEnabled();
      else expect(button, reason).toBeNull();
      view.unmount();
    }
  });

  it("历史卡片：套用版本、高亮改动、并排对比", async () => {
    const { mermaidParse } = await import("@/lib/ipc");
    vi.mocked(mermaidParse).mockResolvedValue({ issues: [], preview: page });
    const older = {
      task: "diagram" as const,
      prompt: "旧版",
      answer: "flowchart TD\n  a --> b",
      snapshot: { code: "flowchart TD\n  a --> b", owner: "o1" },
    };
    const newer = {
      task: "diagram" as const,
      prompt: "新版",
      answer: "flowchart TD\n  a --> c",
      snapshot: { code: "flowchart TD\n  a --> c", owner: "o2" },
    };
    const scene = { doc: { id: "d" }, items: [] } as never;
    mocked.mockImplementation(async (req) => {
      if (req.kind === "preferences") return preferences;
      if (req.kind === "history") return { kind: "history", entries: [newer, older] };
      if (req.kind === "apply_version") return { kind: "applied", scene: scene as never };
      return { kind: "stopped" };
    });
    const { onApply } = renderWorkspace("diagram");
    fireEvent.click(screen.getByRole("button", { name: "本地历史" }));
    const cards = await waitFor(() => {
      const found = document.querySelectorAll("[data-ai-history-card]");
      expect(found).toHaveLength(2);
      return found;
    });
    expect(cards[1]?.textContent).toContain("旧版");
    // 高亮改动：新版相对上一版的逐行差异
    fireEvent.click(cards[0]!.querySelector("[data-ai-diff-toggle]")!);
    const diff = await waitFor(() => {
      const node = document.querySelector("[data-ai-diff]");
      expect(node).not.toBeNull();
      return node!;
    });
    expect(diff.textContent).toContain("a --> c");
    expect(diff.querySelector('[data-diff-kind="removed"]')?.textContent).toContain("a --> b");
    // 对比：打开并排预览，两版各解析一份预览
    fireEvent.click(cards[0]!.querySelector("[data-ai-compare-toggle]")!);
    await waitFor(() => expect(vi.mocked(mermaidParse)).toHaveBeenCalledTimes(2));
    const dialog = await screen.findByRole("dialog", { name: "版本对比" });
    await waitFor(() =>
      expect(dialog.querySelectorAll("[data-compare-preview] svg")).toHaveLength(2),
    );
    fireEvent.click(dialog.querySelector('button[aria-label="关闭"]')!);
    // 套用：把这一版的 entry 交给引擎
    fireEvent.click(within(cards[0] as HTMLElement).getByRole("button", { name: "套用" }));
    await waitFor(() =>
      expect(mocked).toHaveBeenCalledWith({ kind: "apply_version", entry: newer, zoom: 1 }),
    );
    expect(onApply).toHaveBeenCalledWith(scene, false);
  });
});
