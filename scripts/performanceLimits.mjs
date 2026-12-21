import assert from "node:assert/strict";

/** 用完整精度判断，显示值的舍入不能掩盖超时。 */
export function checkSceneTimings({ count, snap, fullSceneMs, roundTripMedianMs }) {
  assert.equal(count, 5000);
  assert.equal(snap, true, "性能验收需要开启吸附");
  for (const [label, value, limit] of [
    ["5000 个元素的全量场景往返", fullSceneMs, 500],
    ["增量手势帧往返中位数", roundTripMedianMs, 16],
  ]) {
    assert(Number.isFinite(value) && value >= 0, label + "缺少有效样本");
    assert(value <= limit, `${label} ${value} ms 超过 ${limit} ms`);
  }
}
