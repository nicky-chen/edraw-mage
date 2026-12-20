import { useCallback, useEffect, useRef, useState } from "react";

import { templateCatalog } from "@/lib/ipc";
import type { TemplateCatalog } from "@/lib/types/bindings/TemplateCatalog";
import type { TemplateSummary } from "@/lib/types/bindings/TemplateSummary";

/** 模板缩略图卡片（DESIGN.md 第七节：216×136）。 */
const THUMB = { width: 216, height: 136 };
/** 默认页面（A4 横向）的尺寸（pt）。 */
const DEFAULT_PAGE = { width: 842, height: 595 };

/**
 * 取目录时给引擎的缩略图显示比例：一页默认大小的模板等比放进缩略图卡片时，
 * 每 1pt 页面坐标在卡片里占多少像素。引擎按它决定缩略图里线与文字的粗细。
 */
const CATALOG_ZOOM = Math.min(THUMB.width / DEFAULT_PAGE.width, THUMB.height / DEFAULT_PAGE.height);

/**
 * 目录里的条目只留结构完整的：哪一项缺字段都不会让首页崩，只是少显示一张卡片。
 * 一条完整的分类都没有（命令没接上、返回的不是目录）就当作没拿到目录。
 */
function normalize(raw: unknown): TemplateCatalog | null {
  if (typeof raw !== "object" || raw === null) return null;
  const categories = (raw as { categories?: unknown }).categories;
  if (!Array.isArray(categories)) return null;
  const isRecord = (value: unknown): value is Record<string, unknown> =>
    typeof value === "object" && value !== null;
  const positive = (value: unknown) =>
    typeof value === "number" && Number.isFinite(value) && value > 0;
  const groups = categories.flatMap((group) => {
    if (!isRecord(group) || typeof group.id !== "string") return [];
    if (!Array.isArray(group.subcategories)) return [];
    const subcategories = group.subcategories.flatMap((sub) => {
      if (!isRecord(sub) || typeof sub.id !== "string" || !Array.isArray(sub.templates)) return [];
      const templates = sub.templates.filter(
        (item): item is TemplateSummary =>
          isRecord(item) &&
          typeof item.id === "string" &&
          typeof item.thumbnail === "string" &&
          positive(item.width) &&
          positive(item.height),
      );
      return [{ id: sub.id, templates }];
    });
    return [{ id: group.id, subcategories }];
  });
  return groups.length > 0 ? { categories: groups } : null;
}

export interface TemplateCatalogState {
  /** 内置模板目录；还没拿到（加载中 / 拉取失败）时为 null，页面照常显示静态占位。 */
  catalog: TemplateCatalog | null;
  /** 最近一次拉取是否失败。 */
  failed: boolean;
  /** 再取一次。 */
  retry: () => void;
}

/**
 * 首页的模板目录：进入首页时取一次。
 * 取不到不算错误：`catalog` 留空、`failed` 置真，页面继续显示静态占位并给出可重试的提示。
 */
export function useTemplateCatalog(): TemplateCatalogState {
  const [catalog, setCatalog] = useState<TemplateCatalog | null>(null);
  const [failed, setFailed] = useState(false);
  /** 请求序号：只在回调里读写。只认最新一次请求的结果，卸载或重试之后迟到的响应不落地。 */
  const request = useRef(0);

  const load = useCallback(() => {
    const id = ++request.current;
    templateCatalog({ zoom: CATALOG_ZOOM })
      .then((result: TemplateCatalog) => {
        if (id !== request.current) return;
        const next = normalize(result);
        if (next) {
          setCatalog(next);
          setFailed(false);
        } else {
          setFailed(true);
        }
      })
      .catch(() => {
        if (id === request.current) setFailed(true);
      });
  }, []);

  useEffect(() => {
    load();
    return () => {
      request.current += 1;
    };
  }, [load]);

  const retry = useCallback(() => {
    setFailed(false);
    load();
  }, [load]);

  return { catalog, failed, retry };
}
