import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { withBridge } from "./bridge.mjs";

// 每次重建相同负载，记录本机 IPC 往返，包含引擎修改、持久化和场景解码。
const root = mkdtempSync(join(tmpdir(), "em-batch-"));
const db = join(root, "selection.db");
const side = 50,
  rows = 50,
  count = side * rows;
try {
  // 从当前版本生成合法模型，联调桥退出后只批量写入临时测试库。
  await withBridge(db, async (call) => {
    await call("doc_new", { title: "大图回归" });
    const page = await call("element_insert", {
      shape: "rectangle",
      x: 20,
      y: 20,
      width: 96,
      height: 48,
      zoom: 1,
    });
    await call("text_commit", { id: page.selection.ids[0], content: "步骤", zoom: 1 });
  });
  execFileSync("python3", [
    "-c",
    `
import sys,json,sqlite3,copy
n=int(sys.argv[2])
rows=int(sys.argv[3])
with sqlite3.connect(sys.argv[1]) as db:
    proto=json.loads(db.execute("select content from pages").fetchone()[0])[0]
    shapes=[]
    for i in range(n*rows):
        e=copy.deepcopy(proto)
        e['base'].update(id=f"{i+1:032x}",x=20+(i%n)*144,y=20+(i//n)*90,shape_number=101+i,group_id="batch")
        e['text']['content']="步骤 "+str(i+1)
        shapes.append(e)
    db.execute("update pages set content=?,width=?,height=?",(json.dumps(shapes),144*n,90*rows))
`,
    db,
    String(side),
    String(rows),
  ]);

  await withBridge(db, async (call) => {
    await call("doc_restore", { zoom: 1 });
    const all = await call("selection_all", { zoom: 1 });
    assert.equal(all.selection.ids.length, count);
    const first = all.items[0].x;
    let times = [];
    for (let i = 0; i < 5; i++) {
      const now = performance.now();
      const result = await call("arrange", { zoom: 1, action: { kind: "nudge", dx: 1, dy: 0 } });
      times.push(Math.round(performance.now() - now));
      assert.equal(result.items[0].x, first + i + 1);
      assert.equal(result.items.at(-1).x, all.items.at(-1).x + i + 1);
    }
    const undo = await call("undo", { zoom: 1 });
    assert.equal(undo.items[0].x, first);
    console.log({ count, times, medianMs: times.slice().sort((a, b) => a - b)[2] });
    const redo = await call("redo", { zoom: 1 });
    assert.equal(redo.items[0].x, first + 5);
    assert.equal(redo.items.at(-1).x, all.items.at(-1).x + 5);
  });
  await withBridge(db, async (call) => {
    const restored = await call("doc_restore", { zoom: 1 });
    assert.equal(restored.items.length, count);
    assert.equal(restored.items[0].x, 25);
    assert.equal(restored.items.at(-1).x, 25 + (side - 1) * 144);
  });
} finally {
  rmSync(root, { recursive: true, force: true });
}
