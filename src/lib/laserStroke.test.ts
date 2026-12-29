import { describe, expect, it } from "vitest";

import {
  LASER_BANDS,
  LASER_FADE_MS,
  LASER_MAX_POINTS,
  appendLaserPoint,
  aliveLaserPoints,
  laserBands,
  laserChunks,
} from "./laserStroke";

describe("激光笔轨迹（纯函数）", () => {
  it("贴得太近的点不加；超过上限丢最旧的", () => {
    let points = appendLaserPoint([], 10, 10, 0);
    expect(points).toHaveLength(1);
    // 同一个位置再点一下不算
    expect(appendLaserPoint(points, 10.5, 10.2, 5)).toBe(points);
    points = appendLaserPoint(points, 20, 10, 10);
    expect(points).toHaveLength(2);
    let many: ReturnType<typeof appendLaserPoint> = [];
    for (let i = 0; i < LASER_MAX_POINTS + 20; i++) {
      many = appendLaserPoint(many, i * 5, 0, i);
    }
    expect(many).toHaveLength(LASER_MAX_POINTS);
    expect(many[0].x).toBe(20 * 5);
  });

  it("过了 1.2 秒的点淡完被丢掉", () => {
    const points = [
      { x: 0, y: 0, t: 100 },
      { x: 50, y: 0, t: 500 },
      { x: 100, y: 0, t: 900 },
    ];
    // 第 100 毫秒的点寿命到 1300 毫秒
    expect(aliveLaserPoints(points, LASER_FADE_MS + 100 - 1)).toHaveLength(3);
    expect(aliveLaserPoints(points, LASER_FADE_MS + 100)).toHaveLength(2);
    expect(aliveLaserPoints(points, LASER_FADE_MS + 900)).toHaveLength(0);
    expect(laserChunks(points, LASER_FADE_MS + 900)).toEqual([]);
  });

  it("越旧的点越透明，中间的段是平滑的二次曲线", () => {
    const points = [
      { x: 0, y: 0, t: 0 },
      { x: 40, y: 20, t: 300 },
      { x: 80, y: 0, t: 600 },
    ];
    const chunks = laserChunks(points, 600);
    expect(chunks).toHaveLength(3);
    // 最旧的最淡、最新的最亮
    expect(chunks[0].opacity).toBeLessThan(chunks[1].opacity);
    expect(chunks[1].opacity).toBeLessThan(chunks[2].opacity);
    expect(chunks[2].opacity).toBe(1);
    // 中间那段从 (0,0) 与 (40,20) 的中点开始，经 (40,20)，弯到 (40,20) 与 (80,0) 的中点
    expect(chunks[1].d).toBe("M20 10Q40 20 60 10");
    // 首尾是直线段
    expect(chunks[0].d.startsWith("M0 0L20 10")).toBe(true);
    expect(chunks[2].d.startsWith("M60 10L80 0")).toBe(true);
  });

  it("单个点是带一小段线头的圆点", () => {
    const chunks = laserChunks([{ x: 30, y: 40, t: 0 }], 0);
    expect(chunks).toHaveLength(1);
    expect(chunks[0].d).toBe("M30 40L30.5 40");
    expect(chunks[0].opacity).toBe(1);
  });

  it("分档合并：整条轨迹最多 LASER_BANDS 条路径，不透明度从旧到新单调上升，没活点返回空", () => {
    // 160 个点横跨 1.1 秒：逐点画是 160 个片段，分档后最多 LASER_BANDS 个
    const points = Array.from({ length: 160 }, (_, i) => ({ x: i * 5, y: 0, t: i * 7 }));
    const now = 159 * 7;
    expect(laserChunks(points, now).length).toBeGreaterThan(LASER_BANDS);
    const bands = laserBands(points, now);
    expect(bands.length).toBeLessThanOrEqual(LASER_BANDS);
    expect(bands.length).toBeGreaterThan(1);
    for (let i = 1; i < bands.length; i++) {
      expect(bands[i].opacity).toBeGreaterThan(bands[i - 1].opacity);
    }
    // 同一档的片段首尾相接拼成一条路径：整条轨迹从第一个点画到最后一个点
    expect(bands[0].d.startsWith("M0 0")).toBe(true);
    expect(bands.at(-1)?.d.endsWith("L795 0")).toBe(true);
    // 每档的不透明度取档的中间值（最新的那一档接近 1）
    expect(bands.at(-1)?.opacity).toBeCloseTo(0.96875, 5);
    expect(laserBands([], now)).toEqual([]);
    expect(laserBands(points, now + LASER_FADE_MS + 7)).toEqual([]);
  });
});
