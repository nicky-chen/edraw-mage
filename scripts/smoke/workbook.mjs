import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import JSZip from "jszip";

// 复用刚导出的真实表格。首张工作表隐藏，第二张含公式，可用数据位于改名后的第三个部件。
export async function pickWorksheet(dialog, input, path) {
  const zip = typeof path === "string" ? await JSZip.loadAsync(readFileSync(path)) : path;
  const ns = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
  const values = await zip.file("xl/worksheets/sheet1.xml").async("string");
  zip.file("xl/worksheets/data.xml", values);
  zip.file(
    "xl/worksheets/sheet1.xml",
    '<worksheet><sheetData><c r="A1"><v>99</v></c></sheetData></worksheet>',
  );
  zip.file(
    "xl/worksheets/check.xml",
    '<worksheet><sheetData><c r="A1"><f>1+2</f><v>3</v></c></sheetData></worksheet>',
  );
  zip.file(
    "xl/workbook.xml",
    `<workbook xmlns:r="${ns}"><sheets><sheet name="隐藏" state="hidden" r:id="one"/><sheet name="计算" r:id="two"/><sheet name="明细" r:id="three"/></sheets></workbook>`,
  );
  zip.file(
    "xl/_rels/workbook.xml.rels",
    `<Relationships><Relationship Id="three" Type="${ns}/worksheet" Target="/xl/worksheets/data.xml"/><Relationship Id="one" Type="${ns}/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="two" Type="${ns}/worksheet" Target="worksheets/check.xml"/></Relationships>`,
  );
  const file = {
    name: "multi.xlsx",
    mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    buffer: await zip.generateAsync({ type: "nodebuffer" }),
  };
  const select = dialog.getByRole("combobox", { name: "工作表", exact: true });
  const load = dialog.getByRole("button", { name: "载入工作表", exact: true });
  await input.setInputFiles(file);
  await select.waitFor();
  assert.deepEqual(await select.locator("option").allTextContents(), ["计算", "明细"]);
  assert(await select.evaluate((el) => el.getBoundingClientRect().width > 60));
  await dialog
    .getByRole("group", { name: "工作表", exact: true })
    .getByRole("button", { name: "取消" })
    .click();
  await select.waitFor({ state: "detached" });
  await input.setInputFiles(file);
  await load.click();
  await dialog.getByRole("alert").waitFor();
  await select.selectOption({ label: "明细" });
  await load.click();
  await select.waitFor({ state: "detached" });
}
