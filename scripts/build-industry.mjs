// 用法 node scripts/build-industry.mjs <本地 drawio 仓库目录>
// 转换工程、网络、业务、原型和公共标识几何。保留原库的独立素材条款，不能将素材标成无附加限制的源码。
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  convertStencilSet,
  decodeStencilArchive,
  listStencilSets,
  serializePack,
  slugify,
} from "./lib/stencil-pack.mjs";
const root = process.argv[2];
if (!root) throw Error("请指定 drawio 仓库目录");
const web = join(root, "src/main/webapp");
const license = readFileSync(join(web, "stencils/LICENSE"), "utf8").trim();
const sets = listStencilSets(readFileSync(join(web, "js/stencils.min.js"), "utf8"));
const packs = [];
const ids = [];
const catalogs = [
  "electrical",
  "pid",
  "fluid_power",
  "floorplan",
  "bpmn",
  "cabinets",
  "eip",
  "lean_mapping",
  "mockup",
  "networks",
  "networks2",
  "signs",
  "sitemap",
];
for (const [name, archive] of sets) {
  const family = name.replace(/\.xml$/, "").split("/")[0];
  if (!catalogs.includes(family) && name !== "rack/general.xml") continue;
  const id = slugify(name.replace(/\.xml$/, ""));
  const { pack, skipped } = convertStencilSet(decodeStencilArchive(archive), { id, name });
  if (skipped.length) throw Error(name + " " + JSON.stringify(skipped));
  pack.source.id = "industry_" + id;
  pack.source.license = "draw.io stencil libraries";
  pack.source.notice = license;
  ids.push("pack/" + pack.source.id);
  packs.push(serializePack(pack).trim());
}
if (packs.length !== 78) throw Error("请复核上游分类、许可与三语目录");
writeFileSync("src/lib/industryCategories.json", JSON.stringify(ids, null, 2) + "\n");
writeFileSync("src-tauri/src/engine/industry.json", "[\n" + packs.join(",\n") + "\n]\n");
writeFileSync(
  "public/industry-notice.txt",
  [
    "Engineering, floor plan, business, network, wireframe and signage stencils",
    "Source: https://github.com/jgraph/drawio, src/main/webapp/js/stencils.min.js",
    "Converted to unit paths and connection points with scripts/build-industry.mjs. No affiliation or endorsement.",
    license,
    "Source code license",
    readFileSync(join(root, "LICENSE"), "utf8").trim(),
  ].join("\n\n") + "\n",
);
