// 在独立内存库采集文件与七个页签的实际控件和菜单。只展开、检查和关闭，不执行菜单项。
import { checkRows, checkPin, checkPointer } from "./ribbon-hit.mjs";
import { readFileSync, writeFileSync } from "node:fs";
import assert from "node:assert/strict";
import { withBridge, useSvgFixture } from "./bridge.mjs";
import { launchSmokeBrowser } from "./browser.mjs";

function inventory(nodes) {
  return nodes.map((node, index) => {
    const rect = node.getBoundingClientRect();
    const at = document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2);
    const svg = node.querySelector("svg");
    const hint = node.title || node.getAttribute("aria-description") || "";
    const text = node.innerText?.trim().replace(/\s+/g, " ") || "";
    return {
      index,
      role: node.getAttribute("role") || node.localName,
      label: node.getAttribute("aria-label") || node.labels?.[0]?.innerText || text || hint,
      hint,
      text,
      icon: svg?.getAttribute("data-icon") || svg?.getAttribute("class") || !!svg,
      popup: node.getAttribute("aria-haspopup"),
      split: node.closest("[data-split]")?.getAttribute("data-split"),
      disabled: node.matches(':disabled,[aria-disabled="true"]'),
      hit: !!at && node.contains(at),
    };
  });
}
const browser = await launchSmokeBrowser();
const reports = [];
const extended = process.env.EM_EXTENDED === "1";
const widths = process.env.EM_WIDTH ? [Number(process.env.EM_WIDTH)] : [1100, 1454];
try {
  for (const lang of process.env.EM_LANG ? [process.env.EM_LANG] : ["zh", "zh-TW", "en"]) {
    const t = JSON.parse(readFileSync("src/i18n/locales/" + lang + ".json", "utf8"));
    await withBridge(
      ":memory:",
      async (call, url) => {
        await useSvgFixture(call);
        const run = (cmd, req = {}) => call(cmd, { zoom: 1, ...req });
        const initial = await run("doc_new_from_template", { template: "order" });
        const item = initial.items.find((x) => x.kind === "shape" && !x.locked);
        const line = initial.items.find((x) => x.kind === "connector" && !x.locked);
        // 逐类取真实引擎选区。图片和独立文本仅在扩展批次插入，不改变基准模板。
        const extra = [];
        if (extended) {
          const text = await run("text_insert", {
            x: 54,
            y: 42,
            width: 100,
            height: 24,
            content: "Test",
          });
          const image = await run("image_insert", {
            x: 190,
            y: 72,
            name: "fixture.png",
            data_url:
              "data:image/png;base64," +
              readFileSync("src-tauri/icons/32x32.png").toString("base64"),
          });
          const other = initial.items.find(
            (x) => x.kind === "shape" && !x.locked && x.id !== item.id,
          );
          extra.push(
            ["line", [line.id]],
            ["text", text.selection.ids],
            ["image", image.selection.ids],
            ["shapes", [item.id, other.id]],
            ["all", image.items.map((x) => x.id)],
            ["protected", [line.id]],
          );
        }
        const p = await browser.newPage({
          locale: lang === "zh" ? "zh-CN" : lang,
          viewport: { width: 1454, height: 902 },
        });
        p.setDefaultTimeout(15000);
        const errors = [];
        p.on("pageerror", (e) => errors.push(e.message));
        const menu = p.locator(".ribbon-popup:visible").first();
        const list = p.getByRole("tablist", { name: t.qat.tabs });
        const bar = p.locator("[data-ribbon-tab]:visible");
        const controls = 'button:visible,input:visible,select:visible,[role="separator"]:visible';
        const blockedCommands = [];
        p.on("request", (request) => {
          if (
            /\/ipc\/(clipboard|clipboard_export|text_style_set|element_style_set|text_commit)$/.test(
              request.url(),
            )
          )
            blockedCommands.push(request.url());
        });
        for (const [state, ids] of extended
          ? extra
          : [
              ["empty", []],
              ["single", [item.id]],
              ["mixed", [item.id, line.id]],
              ["locked", [item.id]],
            ]) {
          if (process.env.EM_STATE && process.env.EM_STATE !== state) continue;
          await run("selection_set", { ids });
          if (state === "protected")
            await run("arrange", { action: { kind: "set_protection", aspect: "style", on: true } });
          if (state === "locked") await run("arrange", { action: { kind: "lock" } });
          await p.goto(url);
          await p.locator('[data-doc-id="' + initial.doc.id + '"]').click();
          await bar.waitFor();
          const before = await run("scene_get");
          assert.deepEqual(before.selection?.ids ?? [], ids);
          assert.equal(before.items.find((x) => x.id === item.id).locked, state === "locked");
          for (const width of widths) {
            await p.setViewportSize({ width, height: width === 1100 ? 700 : 902 });
            const record = { lang, width, state, tabs: {}, issues: [], opened: 0 };
            for (const tab of [
              "fileMenu",
              "home",
              "insert",
              "design",
              "view",
              "symbols",
              "advanced",
              "ai",
            ]) {
              const file = tab === "fileMenu";
              if (!file)
                await list.getByRole("tab", { name: t.tabs[tab], exact: true }).press("Enter");
              await p.mouse.move(1, 1);
              const triggers = file
                ? p.getByRole("button", { name: t.qat.file, exact: true })
                : bar.locator(controls);
              const rows = await triggers.evaluateAll(inventory);
              record.tabs[tab] = rows;
              if (tab === "home") {
                for (const action of ["copy", "cut", "bold", "fill", "line", "shadow"]) {
                  const control = rows.find((row) => row.label === t.ribbon[action]);
                  // 空选时粗体用于预设下一段文字。锁定选区既不能改内容也不能覆盖预设。
                  const disabled =
                    state === "locked" ||
                    (state === "empty" && action !== "bold") ||
                    (state === "protected" && !["copy", "cut"].includes(action)) ||
                    (state === "line" && ["fill", "shadow"].includes(action)) ||
                    (state === "image" && ["bold", "fill"].includes(action)) ||
                    (state === "text" && action === "shadow");
                  assert.equal(control.disabled, disabled, [lang, width, state, action].join("/"));
                }
                const colors = p.getByRole("group", { name: t.library.colorStrip, exact: true });
                const swatches = colors.getByRole("button", { name: /^#[0-9a-f]{6}$/i });
                assert.equal(await swatches.count(), 91);
                assert.equal(
                  await swatches.first().isDisabled(),
                  state === "empty" || state === "locked" || state === "protected",
                );
                if (state === "empty" || state === "locked") {
                  const mod = process.platform === "darwin" ? "Meta" : "Control";
                  await p.locator("[data-canvas-viewport]").focus();
                  await p.keyboard.press(mod + "+c");
                  await p.keyboard.press(mod + "+x");
                  const bold = bar.getByRole("button", { name: t.ribbon.bold, exact: true });
                  const pressed = () => bold.getAttribute("aria-pressed");
                  const beforeBold = await pressed();
                  await p.keyboard.press(mod + "+b");
                  if (state === "empty") {
                    assert.equal(await pressed(), String(beforeBold !== "true"));
                    await p.keyboard.press(mod + "+b");
                  }
                  assert.equal(await pressed(), beforeBold);
                  if (state === "locked") {
                    await p.keyboard.press("F2");
                    await p.keyboard.press("Enter");
                    assert.equal(
                      await p.locator("[data-canvas-viewport] [contenteditable=true]").count(),
                      0,
                    );
                  }
                }
              }
              for (const row of rows) {
                const tag = [tab, row.index, row.label].join("/");
                if (row.role === "separator" || row.disabled) continue;
                if (!row.hit) {
                  const control = triggers.nth(row.index);
                  await control.scrollIntoViewIfNeeded();
                  const visible = await control.evaluate((el) => {
                    const b = el.getBoundingClientRect();
                    return el.contains(
                      document.elementFromPoint(b.x + b.width / 2, b.y + b.height / 2),
                    );
                  });
                  if (!visible) record.issues.push(tag + " hit");
                  else row.scroll = true;
                }
                if (!row.label) record.issues.push(tag + " label");
                if (!["menu", "listbox"].includes(row.popup)) continue;
                const trigger = triggers.nth(row.index);
                await trigger.press("ArrowDown");
                await menu.waitFor().catch(() => {
                  throw Error(tag + " open");
                });
                // 字体和符号目录各自异步装入，不能把占位或失败重试按钮当作已采集的菜单。
                await menu.locator('[aria-busy="true"],[data-menu-pending]').first().waitFor({
                  state: "hidden",
                });
                // 独立内存库没有个人样式，等读库完成再记录保存按钮的可用性。
                if (tab === "home" && row.label === t.ribbon.stylesMore)
                  await menu.getByText(t.ribbon.stylesEmpty, { exact: true }).waitFor();
                row.contents = await menu.locator(controls).evaluateAll(inventory);
                const check = await menu.evaluate((el) => {
                  const b = el.getBoundingClientRect();
                  const f = document.activeElement;
                  const rect = f.getBoundingClientRect();
                  return {
                    inside:
                      b.left >= -1 &&
                      b.right <= innerWidth + 1 &&
                      b.top >= -1 &&
                      b.bottom <= innerHeight + 1,
                    fit: el.scrollWidth <= el.clientWidth + 1,
                    focused: el.contains(f),
                    visible:
                      rect.bottom > b.top &&
                      rect.top < b.bottom &&
                      rect.right > b.left &&
                      rect.left < b.right,
                    hit: f.contains(
                      document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2),
                    ),
                  };
                });
                for (const [name, ok] of Object.entries(check))
                  if (!ok) record.issues.push(tag + " " + name);
                const branches = menu.locator("[data-branch] > button:enabled:visible");
                for (const branch of await branches.all()) {
                  const branchName = (await branch.innerText()).trim();
                  await branch.press("ArrowRight");
                  const cascade = menu.locator("[data-cascade]:visible");
                  await cascade.waitFor();
                  if (await cascade.locator('button:enabled:not([aria-disabled="true"])').count()) {
                    await p.waitForFunction(
                      () => document.activeElement?.closest("[data-cascade]") != null,
                    );
                  } else {
                    assert(await branch.evaluate((b) => b === document.activeElement), branchName);
                  }
                  const contents = await cascade.locator(controls).evaluateAll(inventory);
                  (row.branches ??= []).push({ branchName, contents });
                  await checkRows(cascade, record, tag + "/" + branchName);
                  const box = await cascade.boundingBox();
                  if (
                    box.x < 0 ||
                    box.y < 0 ||
                    box.x + box.width > width + 1 ||
                    box.y + box.height > p.viewportSize().height + 1
                  )
                    record.issues.push(tag + " " + branchName + " outside");
                  await p.keyboard.press("Escape");
                  await cascade.waitFor({ state: "hidden" });
                  if (!(await branch.evaluate((b) => b === document.activeElement)))
                    record.issues.push(tag + " " + branchName + " return");
                  await checkPointer(p, menu, branch, tag + "/" + branchName, record);
                }
                await checkRows(menu, record, tag);
                const unpinned = await checkPin(p, menu, tag, record);
                if (!unpinned) await p.keyboard.press("Escape");
                await menu.waitFor({ state: "hidden" }).catch(() => {
                  throw Error(tag + " close");
                });
                if (!(await trigger.evaluate((b) => b === document.activeElement)))
                  record.issues.push(tag + " return");
                await p.mouse.move(1, 1);
                record.opened++;
              }
            }
            const after = await run("scene_get");
            for (const field of ["doc", "page", "pages", "items", "selection", "history"])
              assert.deepEqual(after[field], before[field]);
            assert.deepEqual(errors, []);
            assert.deepEqual(blockedCommands, []);
            reports.push(record);
            if (process.env.EM_INVENTORY)
              writeFileSync(process.env.EM_INVENTORY, JSON.stringify(reports));
            console.log(
              lang,
              width,
              state,
              record.opened,
              record.hits,
              record.pins,
              record.diagonals,
              record.issues.length,
              record.issues.slice(0, 15),
            );
          }
        }
        await p.close();
      },
      undefined,
      extended ? 600000 : 300000,
    );
  }
} finally {
  await browser.close();
}
assert.deepEqual(
  reports.flatMap((r) => r.issues.map((issue) => [r.lang, r.width, r.state, issue])),
  [],
);
