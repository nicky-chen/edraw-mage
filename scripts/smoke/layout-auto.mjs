// 自动布局「自动（试算择优）」：几种排法都试一遍、按连线交叉 / 逆向 / 总长打分取最优。四个节点连成环，
// 树形排法里最后一条线是逆向的，圆形排法没有——自动应当选圆形，并把选中的排法告诉用户。
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { launchSmokeBrowser } from "./browser.mjs";
import { useSvgFixture, withBridge } from "./bridge.mjs";

const root = mkdtempSync(join(tmpdir(), "em-layout-auto-"));
const db = join(root, "test.db");
const browser = await launchSmokeBrowser();
const zoom = 1;
try {
  await withBridge(db, async (call, url) => {
    await useSvgFixture(call);
    const title = "自动布局试算";
    await call("doc_new", { title });
    await call("mermaid_insert", { code: "flowchart LR\n  a[甲] --> b[乙] --> c[丙] --> d[丁] --> a", zoom, replace: null, at: null });
    await call("selection_all", { zoom });
    const scene = () => call("scene_get", { zoom });
    const spots = (s) => s.items.filter((item) => item.kind === "shape").map((item) => [item.x, item.y]);
    const before = spots(await scene());
    assert.equal(before.length, 4);

    // IPC：自动选了圆形；指定排法时不带 resolved
    const auto = await call("layout_preview", { mode: "auto", gap: 32 });
    assert.equal(auto.resolved, "circle", JSON.stringify(auto.resolved));
    assert.equal(auto.count, 4);
    const grid = await call("layout_preview", { mode: "grid", gap: 32 });
    assert.equal(grid.resolved ?? null, null);
    const arranged = await call("arrange", { action: { kind: "auto_layout", plan: { mode: "auto", gap: 32 } }, zoom });
    const after = spots(arranged);
    assert.notDeepEqual(after, before, "图形动了");
    // 圆形：四个中心离它们的公共中心一样远
    const cx = after.reduce((sum, [x]) => sum + x, 0) / 4;
    const cy = after.reduce((sum, [, y]) => sum + y, 0) / 4;
    const radii = after.map(([x, y]) => Math.hypot(x - cx, y - cy));
    assert.ok(Math.max(...radii) - Math.min(...radii) < 1e-6, `等距：${radii}`);
    const undone = await call("undo", { zoom });
    assert.deepEqual(spots(undone), before);

    // 界面：对话框里选「自动」，状态行写着选中的排法；应用后图形落成圆形
    const p = await browser.newPage({ locale: "zh-CN", viewport: { width: 1600, height: 960 } });
    p.setDefaultTimeout(6000);
    const errors = [];
    p.on("pageerror", (e) => errors.push(e.message));
    await p.goto(url);
    await p.getByRole("tab", { name: title, exact: true }).click();
    await p.locator('[data-canvas="page"]').waitFor();
    const find = p.getByRole("searchbox", { name: "搜索功能、素材和帮助…" });
    await find.fill("自动布局");
    await find.press("Enter");
    const layout = p.getByRole("dialog", { name: "自动布局" });
    await layout.getByRole("button", { name: "自动（试算择优）", exact: true }).click();
    await layout.getByText(/自动选了「圆形」/).waitFor();
    const applied = p.waitForResponse((r) => r.url().endsWith("/ipc/arrange"), { timeout: 6000 });
    await layout.getByRole("button", { name: "应用", exact: true }).click();
    const result = spots(await (await applied).json());
    assert.notDeepEqual(result, before);
    await layout.waitFor({ state: "detached" });
    assert.deepEqual(errors, []);
  });
  console.log("自动布局：多候选试算择优（环形选圆形）、预览报出选中的排法、对话框状态行与应用通过");
} finally {
  await browser.close();
  rmSync(root, { recursive: true, force: true });
}
