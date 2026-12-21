import { expect, it, vi } from "vitest";
import { assetGet } from "@/lib/ipc";
import { restoreNote, serializeNote } from "@/lib/noteContent";
vi.mock("@/lib/ipc", () => ({ assetGet: vi.fn() }));

it("保存注释只收录格式与图片引用，恢复时按引用取图", async () => {
  const root = document.createElement("div");
  root.innerHTML =
    '<p align="center"><b style="font-size:18pt">内容</b><img data-asset="a" src="data:,ignored"></p>';
  const content = serializeNote(root);
  expect(content.pictures).toEqual([{ asset_id: "a" }]);
  expect(content.body).not.toContain("ignored");
  vi.mocked(assetGet).mockResolvedValue({
    id: "a",
    mime: "image/png",
    width: 12,
    height: 12,
    data_url: "data:image/png;base64,AA==",
  });
  document.body.append(root);
  try {
    restoreNote(root, "内容", content, "插图", vi.fn());
    await vi.waitFor(() =>
      expect(root.querySelector("img")?.src).toBe("data:image/png;base64,AA=="),
    );
    expect(root.querySelector("p")?.style.textAlign).toBe("center");
    expect(root.querySelector("b")?.style.fontSize).toBe("18pt");
    expect(serializeNote(root)).toEqual(content);
  } finally {
    root.remove();
  }
});

it("不认识的格式、缺失图片与旧版注释保留纯文字", () => {
  const root = document.createElement("div");
  for (const body of [
    "broken",
    '[{"tag":"iframe","children":[]}]',
    '[{"tag":"img","image":0,"children":[]}]',
  ]) {
    restoreNote(root, "<旧内容>", { body, pictures: [] }, "", vi.fn());
    expect(root.textContent).toBe("<旧内容>");
    expect(root.childElementCount).toBe(0);
  }
  restoreNote(root, "纯文本", undefined, "", vi.fn());
  expect(root.textContent).toBe("纯文本");
});
