// 每个已声明图种从有错误的草稿开始，在同一窗口修正、插入、读回和替换。
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { launchSmokeBrowser } from "./browser.mjs";
import { useSvgFixture, withBridge } from "./bridge.mjs";

const cases = [
  ["flowchart LR\nsubgraph Group\nA --> B\nend\nB --> Final", "A[broken"],
  ["sequenceDiagram\nalt pass\nA->>B: Final\nelse fail\nB-->>A: retry\nend", "deactivate B"],
  [
    'classDiagram\nclass Foo {\n+save()\n}\nFoo "1" <|..|> "2" Bar : Final\nBar o--o Baz\nBaz *..* Box\nBox --() Port',
    "class Foo {",
    [
      ["hollow_triangle", "hollow_triangle", true],
      ["hollow_diamond", "hollow_diamond", false],
      ["diamond", "diamond", true],
      ["none", "circle", false],
    ],
  ],
  ["stateDiagram-v2\nstate Active {\n[*] --> Final\nFinal --> [*]\n}", "}"],
  [
    "erDiagram\nUSER {\nint id PK\n}\nUSER ||--o{ SALE : Final\nSALE |o..|{ ITEM : rows",
    "A zz--o{ B : bad",
    [["er_one", "er_many", false], ["er_optional", "er_one_many", true]],
  ],
  ["mindmap\n  root((Plan))\n    Final\n    Check", "second"],
];

function checkItems(items, heads, label) {
  assert(items.some((i) => i.kind === "shape"));
  const links = items.filter((i) => i.kind === "connector");
  assert(links.length > 0);
  assert(items.some((i) => i.raw_text?.includes(label)), label);
  if (heads) {
    assert.deepEqual(links.map((i) => [i.begin_arrow, i.end_arrow, !!i.stroke_dasharray]), heads);
    assert(items.some((i) => i.raw_text?.includes(heads.length === 4 ? "+save()" : "int id PK")));
  }
}

const browser = await launchSmokeBrowser();
const mod = process.platform === "darwin" ? "Meta" : "Control";
try {
  for (const lang of ["zh", "zh-TW", "en"]) {
    const t = JSON.parse(readFileSync("src/i18n/locales/" + lang + ".json", "utf8"));
    for (const gpu of [false, true]) {
      await withBridge(":memory:", async (call, url) => {
        if (!gpu) await useSvgFixture(call);
        const { doc } = await call("doc_new", { title: "Code", zoom: 1 });
        const p = await browser.newPage({
          locale: lang === "zh" ? "zh-CN" : lang,
          viewport: gpu ? { width: 1100, height: 700 } : { width: 1454, height: 902 },
        });
        p.setDefaultTimeout(8000);
        const errors = [];
        p.on("pageerror", (err) => errors.push(err.message));
        const fire = async (cmd, fn, source) => {
          const response = p.waitForResponse((r) => r.url().endsWith("/ipc/" + cmd) &&
            (!source || r.request().postDataJSON()?.req?.code === source));
          await fn();
          const res = await response;
          assert(res.ok(), await res.text());
          return res.json();
        };
        const undo = () => fire("undo", () => p.keyboard.press(mod + "+z"));
        const redo = () => fire("redo", () => p.keyboard.press(mod + "+Shift+z"));
        await p.goto(url);
        await p.locator('[data-doc-id="' + doc.id + '"]').click();
        await p.getByRole("tab", { name: t.tabs.insert, exact: true }).click();
        const open = () => p.getByRole("button", { name: /Mermaid/ }).first().click();
        const dialog = p.getByRole("dialog");
        const input = dialog.locator("textarea");
        const button = (name) => dialog.getByRole("button", { name, exact: true });
        const parse = (code) => fire("mermaid_parse", () => input.fill(code), code);
        for (const [code, mistake, heads] of cases) {
          const bad = code + "\n" + mistake;
          await open();
          const rejected = await parse(bad);
          assert.equal(rejected.issues[0]?.line, bad.split("\n").length, bad);
          await dialog.getByRole("alert").getByRole("button").first().click();
          assert.equal(await input.evaluate((e) => e.value.slice(e.selectionStart, e.selectionEnd)), mistake);
          assert(await button(t.mermaid.insert).isDisabled());
          const result = await parse(code);
          assert.deepEqual(result.issues, []);
          checkItems(result.preview.items, heads, "Final");
          await dialog.getByRole("img", { name: t.mermaid.preview }).waitFor();
          const inserted = await fire("mermaid_insert", () => button(t.mermaid.insert).click());
          await dialog.waitFor({ state: "hidden" });
          assert.equal(inserted.history.undo.length, 1);
          assert.equal(inserted.selection.mermaid_source[1], code);
          checkItems(inserted.items, heads, "Final");
          if (gpu) await p.locator('canvas[data-native-canvas="gpu"][data-current="true"]').waitFor();
          await open();
          await button(t.mermaid.readSource).click();
          assert.equal(await input.inputValue(), code);
          const edited = code.replaceAll("Final", "Changed");
          assert.deepEqual((await parse(edited)).issues, []);
          const changed = await fire("mermaid_insert", () => button(t.mermaid.update).click());
          await dialog.waitFor({ state: "hidden" });
          checkItems(changed.items, heads, "Changed");
          assert.equal(changed.history.undo.length, 2);
          assert.equal(changed.selection.mermaid_source[1], edited);
          const svg = (await call("export_svg", {})).toString();
          assert(svg.includes("Changed") && !svg.includes("Final"));
          assert.deepEqual((await undo()).items, inserted.items);
          assert.deepEqual((await redo()).items, changed.items);
          await undo();
          assert.deepEqual((await undo()).items, []);
          console.log(lang, gpu ? "GPU" : "SVG", code.split("\n")[0], "OK");
        }
        assert.deepEqual(errors, []);
        await p.close();
      }, undefined, 120000);
    }
  }
} finally {
  await browser.close();
}
