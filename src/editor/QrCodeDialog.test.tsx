import { act, fireEvent, render, renderHook, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { qrContent } from "./qrContent";
import type { QrCodeRequest } from "@/lib/types/bindings/QrCodeRequest";
import { changeLanguage } from "@/i18n";
import type { Bounds } from "@/lib/types/bindings/Bounds";
import type { QrCodeDto } from "@/lib/types/bindings/QrCodeDto";

const { insertImageMock } = vi.hoisted(() => ({ insertImageMock: vi.fn() }));
vi.mock("@/lib/ipc", () => ({ insertImage: insertImageMock }));

import { QrCodeDialog } from "./QrCodeDialog";
import { useQrCodeInsert } from "./qrCodeActions";
import type { EditorSession } from "./useEditorSession";

/** 3×3 的假矩阵：对话框只管把给它的矩阵画出来，编什么由引擎决定。 */
const CODE: QrCodeDto = {
  size: 3,
  modules: [true, false, true, false, true, false, true, false, true],
};

const textInput = () => screen.getByRole("textbox", { name: "内容" });
const sizeInput = () => screen.getByRole("textbox", { name: "显示尺寸" });
const insertButton = () => screen.getByRole("button", { name: "插入" });

/** 打开对话框；`encode` 可换成会失败的那种。 */
function setup(
  encode = vi.fn<(req: QrCodeRequest) => Promise<QrCodeDto>>(() => Promise.resolve(CODE)),
) {
  const insert = vi.fn<(dataUrl: string, sidePt: number) => Promise<void>>(() => Promise.resolve());
  const onClose = vi.fn();
  render(<QrCodeDialog encode={encode} insert={insert} onClose={onClose} />);
  return { encode, insert, onClose };
}

/** 插入时交出去的 SVG 文本（data URL 解回原文）。 */
function svgOf(dataUrl: string): string {
  expect(dataUrl.startsWith("data:image/svg+xml;base64,")).toBe(true);
  return atob(dataUrl.slice("data:image/svg+xml;base64,".length));
}

beforeEach(async () => {
  await changeLanguage("zh");
  insertImageMock.mockReset();
  insertImageMock.mockResolvedValue({});
});

describe("插入二维码对话框", () => {
  it("输入后调引擎编码并画出预览；插入按默认 120pt 交给图片插入", async () => {
    const { encode, insert, onClose } = setup();
    expect(insertButton()).toBeDisabled();
    fireEvent.change(textInput(), { target: { value: "HELLO WORLD" } });
    await waitFor(() => expect(encode).toHaveBeenCalledWith({ text: "HELLO WORLD", level: "M" }));
    // 预览：3×3 模块 + 四周各 4 模块静区 = 11×11
    const preview = await screen.findByRole("img", { name: "二维码预览" });
    expect(svgOf(preview.getAttribute("src")!)).toContain('viewBox="0 0 11 11"');
    await waitFor(() => expect(insertButton()).toBeEnabled());
    fireEvent.click(insertButton());
    await waitFor(() => expect(insert).toHaveBeenCalledTimes(1));
    const [dataUrl, sidePt] = insert.mock.calls[0];
    expect(sidePt).toBe(120);
    expect(preview).toHaveAttribute("src", dataUrl);
    const svg = svgOf(dataUrl);
    // 120pt 按 96 DPI 写成像素：160×160；静区里第一个模块落在 (4, 4)
    expect(svg).toContain('width="160"');
    expect(svg).toContain('height="160"');
    expect(svg).toContain('viewBox="0 0 11 11"');
    expect(svg).toContain('<rect x="4" y="4" width="1" height="1"/>');
    expect(svg).toContain('fill="#ffffff"');
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("改了显示尺寸：按新边长插入，SVG 的像素尺寸跟着换算", async () => {
    const { encode, insert } = setup();
    fireEvent.change(textInput(), { target: { value: "hello" } });
    await waitFor(() => expect(encode).toHaveBeenCalled());
    await waitFor(() => expect(insertButton()).toBeEnabled());
    const input = sizeInput();
    fireEvent.focus(input);
    fireEvent.change(input, { target: { value: "150" } });
    fireEvent.blur(input);
    fireEvent.click(insertButton());
    await waitFor(() => expect(insert).toHaveBeenCalledTimes(1));
    const [dataUrl, sidePt] = insert.mock.calls[0];
    expect(sidePt).toBe(150);
    // 150pt × 96 / 72 = 200px
    expect(svgOf(dataUrl)).toContain('width="200"');
  });

  it("内容超过容量：行内报错、不调编码、插入禁用", async () => {
    const { encode } = setup();
    fireEvent.change(textInput(), { target: { value: "A".repeat(301) } });
    expect(await screen.findByRole("alert")).toHaveTextContent("内容太长");
    expect(encode).not.toHaveBeenCalled();
    expect(insertButton()).toBeDisabled();
  });

  it("引擎拒收时把原因显示在行内，插入保持禁用", async () => {
    const encode = vi.fn<(req: QrCodeRequest) => Promise<QrCodeDto>>(() =>
      Promise.reject(new Error("坏内容")),
    );
    setup(encode);
    fireEvent.change(textInput(), { target: { value: "hello" } });
    expect(await screen.findByRole("alert")).toHaveTextContent("坏内容");
    expect(insertButton()).toBeDisabled();
  });

  it("插入失败：对话框不关，错误写在行内", async () => {
    const { encode, insert, onClose } = setup();
    insert.mockRejectedValueOnce(new Error("图片存不下"));
    fireEvent.change(textInput(), { target: { value: "hello" } });
    await waitFor(() => expect(encode).toHaveBeenCalled());
    await waitFor(() => expect(insertButton()).toBeEnabled());
    fireEvent.click(insertButton());
    expect(await screen.findByRole("alert")).toHaveTextContent("图片存不下");
    expect(onClose).not.toHaveBeenCalled();
  });
});

describe("编码内容", () => {
  it("网络名、密码的保留符号转义，切到无加密不带回旧密码", () => {
    const values = { ssid: "a;b", password: "c:d" };
    expect(qrContent("wifi", values).text).toBe("WIFI:T:WPA;S:a\\;b;P:c\\:d;;");
    expect(qrContent("wifi", { ...values, auth: "nopass" }).text).toBe("WIFI:T:nopass;S:a\\;b;;");
  });
  it("网址、电话、邮件与名片各自编码", () => {
    expect(qrContent("url", { url: "file:///a" }).error).toBe("badUrl");
    expect(qrContent("tel", { tel: "+1 (123) 45-67" }).text).toBe("tel:+11234567");
    expect(qrContent("email", { email: "abc@example.org" }).text).toBe("mailto:abc@example.org");
    expect(
      qrContent("contact", { given: "Amy", family: "Lee", company: "XYZ, Inc", city: "Boston" })
        .text,
    ).toBe(
      "BEGIN:VCARD\r\nVERSION:3.0\r\nN:Lee;Amy;;;\r\nFN:Amy Lee\r\nORG:XYZ\\, Inc\r\nADR;TYPE=WORK:;;;Boston;;;\r\nEND:VCARD\r\n",
    );
  });
  it("容错变更直到新矩阵就绪才允许插入", async () => {
    const { encode } = setup();
    fireEvent.change(textInput(), { target: { value: "文".repeat(300) } });
    await waitFor(() => expect(insertButton()).toBeEnabled());
    fireEvent.change(screen.getByRole("combobox", { name: "容错" }), { target: { value: "Q" } });
    expect(insertButton()).toBeDisabled();
    await waitFor(() => expect(insertButton()).toBeEnabled());
    expect(encode).toHaveBeenLastCalledWith({ text: "文".repeat(300), level: "Q" });
  });
});

describe("二维码插入的落点", () => {
  const WITHIN: Bounds = { min_x: 0, min_y: 0, max_x: 842, max_y: 595 };

  it("中心落在可视区正中：placeAtVisibleCenter 给左上角，数据与尺寸原样交给 image_insert", async () => {
    const session = { loadScene: vi.fn(() => Promise.resolve(null)) } as unknown as EditorSession;
    const place = vi.fn(() => ({ within: WITHIN, x: 300, y: 200 }));
    const { result } = renderHook(() =>
      useQrCodeInsert({ session, zoom: 2, placeAtVisibleCenter: place }),
    );
    await act(async () => {
      await result.current("data:image/svg+xml;base64,AAAA", 120);
    });
    expect(place).toHaveBeenCalledWith(120, 120);
    expect(insertImageMock).toHaveBeenCalledWith({
      data_url: "data:image/svg+xml;base64,AAAA",
      x: 360,
      y: 260,
      zoom: 2,
      name: "qrcode.svg",
      within: WITHIN,
    });
    expect(session.loadScene).toHaveBeenCalledWith(2);
  });

  it("画布还没量出尺寸（没有可视区）：不带 within", async () => {
    const session = { loadScene: vi.fn(() => Promise.resolve(null)) } as unknown as EditorSession;
    const { result } = renderHook(() =>
      useQrCodeInsert({
        session,
        zoom: 1,
        placeAtVisibleCenter: () => ({ within: null, x: 10, y: 20 }),
      }),
    );
    await act(async () => {
      await result.current("data:image/svg+xml;base64,AAAA", 40);
    });
    expect(insertImageMock.mock.calls[0][0]).not.toHaveProperty("within");
    expect(insertImageMock.mock.calls[0][0]).toMatchObject({ x: 30, y: 40 });
  });
});
