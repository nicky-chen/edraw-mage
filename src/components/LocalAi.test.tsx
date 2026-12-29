import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { changeLanguage } from "@/i18n";
import { localAi } from "@/lib/ipc";
import type { AiConfig } from "@/lib/types/bindings/AiConfig";
import type { AiReply } from "@/lib/types/bindings/AiReply";
import type { PagePreview } from "@/lib/types/bindings/PagePreview";
import { AI_TASKS, AiContext, AiWorkspace } from "./LocalAi";

vi.mock("@/lib/ipc", () => ({
  localAi: vi.fn(),
  assetGet: vi.fn(),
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

function renderWorkspace(task: (typeof AI_TASKS)[number]) {
  const preview = vi.fn((live: PagePreview) => (
    <svg data-preview="" aria-label={`${live.items.length} 项`} />
  ));
  const view = render(
    <AiContext.Provider
      value={{ task, open: vi.fn(), onApply: vi.fn(), preview, initial: "画一张订单流程" }}
    >
      <AiWorkspace />
    </AiContext.Provider>,
  );
  return { ...view, preview };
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
});
