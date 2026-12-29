import { describe, expect, it } from "vitest";

import { cycleShape } from "./shapeCycle";
import type { ShapeKind } from "./types/bindings/ShapeKind";
import type { SymbolGroup } from "./types/bindings/SymbolGroup";

const symbol = (id: string) => ({
  id,
  name: "",
  width: 100,
  height: 60,
  path: "M0 0H100V60H0Z",
  details: "",
  filled: true,
});

const groups: SymbolGroup[] = [
  {
    category: "basic",
    name: "",
    symbols: [symbol("rectangle"), symbol("rounded_rectangle"), symbol("cylinder")],
  },
  { category: "flowchart", name: "", symbols: [symbol("process"), symbol("decision")] },
  {
    category: "pack/networks",
    name: "networks",
    symbols: [symbol("networks/router"), symbol("networks/switch")],
  },
  { category: "pack/solo", name: "solo", symbols: [symbol("solo/only")] },
];

const shape = (id: string) => ({ shape: id as ShapeKind, stencil: null });

describe("Tab 换形状的轮换表", () => {
  it("同一个内置分类里往前 / 往后轮换，到头绕回", () => {
    expect(cycleShape(shape("rectangle"), groups)).toEqual({
      shape: "rounded_rectangle",
      stencil: null,
    });
    expect(cycleShape(shape("rounded_rectangle"), groups)).toEqual({
      shape: "cylinder",
      stencil: null,
    });
    expect(cycleShape(shape("cylinder"), groups)).toEqual({ shape: "rectangle", stencil: null });
    expect(cycleShape(shape("rectangle"), groups, true)).toEqual({
      shape: "cylinder",
      stencil: null,
    });
    expect(cycleShape(shape("decision"), groups)).toEqual({ shape: "process", stencil: null });
  });

  it("符号包里的符号只在同一个包里换", () => {
    expect(cycleShape({ shape: "rectangle", stencil: "networks/router" }, groups)).toEqual({
      shape: "rectangle",
      stencil: "networks/switch",
    });
    expect(cycleShape({ shape: "rectangle", stencil: "networks/switch" }, groups)).toEqual({
      shape: "rectangle",
      stencil: "networks/router",
    });
    expect(cycleShape({ shape: "rectangle", stencil: "networks/router" }, groups, true)).toEqual({
      shape: "rectangle",
      stencil: "networks/switch",
    });
  });

  it("不在目录里、分类里只有一个、没有形状：不接管 Tab", () => {
    expect(cycleShape(shape("unknown_shape"), groups)).toBeNull();
    expect(cycleShape({ shape: "rectangle", stencil: "ghost/symbol" }, groups)).toBeNull();
    expect(cycleShape({ shape: "rectangle", stencil: "solo/only" }, groups)).toBeNull();
    expect(cycleShape({ shape: null, stencil: null }, groups)).toBeNull();
    expect(cycleShape(shape("rectangle"), [])).toBeNull();
  });
});
