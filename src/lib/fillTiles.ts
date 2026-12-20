import { useEffect, useState } from "react";

import { fillTileCatalog } from "@/lib/ipc";
import type { Fill } from "@/lib/types/bindings/Fill";
import type { FillKind } from "@/lib/types/bindings/FillKind";
import type { TileStyle } from "@/lib/types/bindings/TileStyle";
import type { TileSummary } from "@/lib/types/bindings/TileSummary";

/**
 * 图案 / 纹理填充的前端辅助：样式目录的取用（进程内只算一次，带缓存）、填充请求体的拼装。
 * 目录是只读的静态数据（单元的画法在引擎里），界面第一次要用时取一次就够。
 */

/** 图案的默认样式（与引擎 `TileStyle::default_for` 一致）：从单色切到图案时起步用。 */
const DEFAULT_PATTERN_STYLE: TileStyle = "diagonal";
/** 纹理的默认样式（与引擎 `TileStyle::default_for` 一致）。 */
const DEFAULT_TEXTURE_STYLE: TileStyle = "weave";
/** 某个种类的默认样式。 */
export const defaultTileStyleOf = (kind: FillKind): TileStyle =>
  kind === "texture" ? DEFAULT_TEXTURE_STYLE : DEFAULT_PATTERN_STYLE;

/** 目录缓存：同一次会话里所有弹层 / 面板共用。 */
let cached: TileSummary[] | null = null;
/** 在途请求：并发打开多个弹层也只发一次。 */
let inflight: Promise<TileSummary[]> | null = null;

/** 取样式目录（缓存住；失败不缓存，下次还能再试）。 */
function tileCatalog(): Promise<TileSummary[]> {
  if (cached) return Promise.resolve(cached);
  inflight ??= fillTileCatalog().then(
    (catalog) => {
      cached = catalog;
      return catalog;
    },
    (error) => {
      inflight = null;
      throw error;
    },
  );
  return inflight;
}

/** 样式目录的 hook：还没取到时是空数组（网格先空着，取到即补上）。 */
export function useTileCatalog(): TileSummary[] {
  const [tiles, setTiles] = useState<TileSummary[]>(cached ?? []);
  useEffect(() => {
    let alive = true;
    tileCatalog().then(
      (catalog) => {
        if (alive) setTiles(catalog);
      },
      () => {
        /* 取不到目录（后端异常）：网格空着，其余填充功能照常 */
      },
    );
    return () => {
      alive = false;
    };
  }, []);
  return tiles;
}

/** 目录里属于这个种类的那几项（图案 / 纹理各八个，顺序即展示顺序）。 */
export function tilesOfKind(tiles: readonly TileSummary[], kind: FillKind): TileSummary[] {
  return tiles.filter((tile) => tile.kind === kind);
}

/** 图案 / 纹理填充的请求体：前景色在 `color` 上，样式与背景色在单元数据里。 */
export function tiledFill(
  kind: "pattern" | "texture",
  style: TileStyle,
  foreground: string,
  background: string,
): Fill {
  return { kind, color: foreground, opacity: 1, gradient: null, tile: { style, background } };
}
