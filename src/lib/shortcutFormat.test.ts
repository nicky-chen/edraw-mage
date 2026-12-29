import { describe, expect, it } from "vitest";

import { matchesSpec } from "./shortcutFormat";

describe("按键与快捷键的比对", () => {
  const back = { key: "[", mod: true, alt: true };
  const base = { metaKey: true, ctrlKey: false, shiftKey: false, altKey: true };

  it("按着 ⌥ 时 macOS 把 key 报成 ⌥ 变出来的字符：按物理键位认回去", () => {
    // ⌘⌥[ 在 US 布局下 key 是 “，code 是 BracketLeft
    expect(matchesSpec({ ...base, key: "[", code: "BracketLeft" }, back, true)).toBe(true);
    expect(matchesSpec({ ...base, key: "“", code: "BracketLeft" }, back, true)).toBe(true);
    expect(matchesSpec({ ...base, key: "”", code: "BracketRight" }, back, true)).toBe(false);
  });

  it("没有 code、或快捷键本身不带 ⌥ 时只看 key", () => {
    expect(matchesSpec({ ...base, key: "“" }, back, true)).toBe(false);
    // 不带 ⌥ 的快捷键：key 对不上就是对不上，不被 code 救回来
    const plain = { key: "[", mod: true, alt: false };
    expect(matchesSpec({ ...base, key: "“", code: "BracketLeft" }, plain, true)).toBe(false);
    expect(matchesSpec({ ...base, key: "[", code: "BracketLeft" }, plain, true)).toBe(true);
  });
});
