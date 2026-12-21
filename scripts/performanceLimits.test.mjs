import assert from "node:assert/strict";
import { test } from "vitest";
import { checkSceneTimings } from "./performanceLimits.mjs";

test("性能验收只接受完整的 5000 图元吸附场景", () => {
  const sample = { count: 5000, snap: true, fullSceneMs: 500, roundTripMedianMs: 16 };
  checkSceneTimings(sample);
  for (const patch of [
    { count: 100000 },
    { snap: false },
    { fullSceneMs: NaN },
    { roundTripMedianMs: undefined },
  ]) {
    assert.throws(() => checkSceneTimings({ ...sample, ...patch }));
  }
  assert.throws(() => checkSceneTimings({ ...sample, fullSceneMs: 500.01 }), /超过 500 ms/);
  assert.throws(() => checkSceneTimings({ ...sample, roundTripMedianMs: 16.001 }), /超过 16 ms/);
});
