import { expect, it } from "vitest";
import { qrMetadata, readQrSpec, type QrSpec } from "./qrSpec";

const sample: QrSpec = {
  kind: "text",
  fields: { text: "图 <订单> 🧭" },
  chosen: "Q",
  paint: { pixels: 160, quiet: 4, ink: "#103050", paper: "#ffffff", rotation: 270, logo: "" },
};
const image = (spec: QrSpec, mark = "") =>
  "data:image/svg+xml;base64," + btoa("<svg>" + mark + qrMetadata(spec) + "</svg>");

it("恢复当前类型的字段和位图，不保留其他草稿", () => {
  const logo = "data:image/png;base64,AAAA";
  const value = { ...sample, paint: { ...sample.paint, logo } };
  const src = image(
    { ...value, fields: { ...value.fields, url: "unused" } },
    '<image href="' + logo + '"/>',
  );
  expect(readQrSpec(src)).toEqual(value);
  expect(readQrSpec(image(value))).toBeUndefined();
  expect(readQrSpec(image(value, '<image href="https://example.org/"/>'))).toBeUndefined();
});

it("受保护网络不在元数据里另存密码", () => {
  const fields = { auth: "WPA", ssid: "测试", password: "sample-secret" };
  const spec = { ...sample, kind: "wifi" as const, fields };
  const metadata = qrMetadata(spec).split(">")[1].split("<")[0];
  expect(atob(metadata)).not.toContain(fields.password);
  expect(readQrSpec(image(spec))?.fields).toEqual({ auth: "WPA", ssid: "测试" });
});

it("普通图片、损坏或超范围参数不触发专用回编", () => {
  expect(readQrSpec("data:image/svg+xml;base64,%%%")).toBeUndefined();
  expect(readQrSpec("data:image/svg+xml;base64," + btoa("<svg/>"))).toBeUndefined();
  for (const patch of [{ ink: 'red" />' }, { quiet: -1 }, { pixels: 99999 }, { rotation: 45 }]) {
    expect(readQrSpec(image({ ...sample, paint: { ...sample.paint, ...patch } }))).toBeUndefined();
  }
});
