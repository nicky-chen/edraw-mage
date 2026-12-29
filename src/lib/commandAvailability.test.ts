import { describe, expect, it } from "vitest";

import { splitByAvailability } from "./commandAvailability";

describe("命令搜索的可用性分流", () => {
  it("可用的在前、保持原序；不可用的排后面并带上原因", () => {
    const commands = [
      { id: "a", ok: true },
      { id: "b", ok: false, why: "needSelection" },
      { id: "c", ok: false },
      { id: "d", ok: true },
    ];
    const status = splitByAvailability(
      commands,
      (entry) => entry.ok,
      (entry) => ("why" in entry && entry.why ? entry.why : "unavailable"),
    );
    expect(status.usable.map((entry) => entry.id)).toEqual(["a", "d"]);
    expect(status.blocked).toEqual([
      { entry: commands[1], reason: "needSelection" },
      { entry: commands[2], reason: "unavailable" },
    ]);
  });

  it("全可用或全不可用都各归其位；空列表是空的", () => {
    const all = splitByAvailability(
      [1, 2],
      () => true,
      () => "x",
    );
    expect(all).toEqual({ usable: [1, 2], blocked: [] });
    const none = splitByAvailability(
      [1],
      () => false,
      () => "x",
    );
    expect(none).toEqual({ usable: [], blocked: [{ entry: 1, reason: "x" }] });
    expect(
      splitByAvailability(
        [],
        () => true,
        () => "x",
      ),
    ).toEqual({ usable: [], blocked: [] });
  });
});
