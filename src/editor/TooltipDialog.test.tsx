import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeAll, describe, expect, it, vi } from "vitest";

import i18n from "@/i18n";
import { TooltipDialog } from "./TooltipDialog";
import { TOOLTIP_MAX_LENGTH } from "@/lib/linkRules";

beforeAll(async () => {
  await i18n.changeLanguage("zh");
});

describe("悬停提示对话框", () => {
  it("带初值打开，改了确定就应用；清空确定是删除", async () => {
    const onApply = vi.fn().mockResolvedValue(undefined);
    render(<TooltipDialog initial="旧提示" onApply={onApply} onClose={vi.fn()} />);
    const field = screen.getByRole("textbox", { name: "悬停提示内容" });
    expect(field).toHaveValue("旧提示");
    fireEvent.change(field, { target: { value: "  新提示  " } });
    fireEvent.click(screen.getByRole("button", { name: "确定" }));
    await waitFor(() => expect(onApply).toHaveBeenLastCalledWith("新提示"));
    fireEvent.change(field, { target: { value: "   " } });
    fireEvent.click(screen.getByRole("button", { name: "确定" }));
    await waitFor(() => expect(onApply).toHaveBeenLastCalledWith(null));
  });

  it("超长时提示并禁用确定", () => {
    render(<TooltipDialog initial={null} onApply={vi.fn()} onClose={vi.fn()} />);
    fireEvent.change(screen.getByRole("textbox", { name: "悬停提示内容" }), {
      target: { value: "字".repeat(TOOLTIP_MAX_LENGTH + 1) },
    });
    expect(screen.getByText(`悬停提示最多 ${TOOLTIP_MAX_LENGTH} 个字符`)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "确定" })).toBeDisabled();
  });
});
