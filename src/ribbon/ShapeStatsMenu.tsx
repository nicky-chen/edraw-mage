import { useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import { useEditorActions } from "@/lib/editorActions";
import type { PageStats } from "@/lib/types/bindings/PageStats";

import { BigButtonTrigger, RibbonMenu } from "./RibbonMenu";

const EMPTY_TOTAL = { shapes: 0, connectors: 0, texts: 0, images: 0 };

/** 合计行：各页的图形 / 连接线 / 文本框 / 图片个数加起来。 */
function totalOf(stats: PageStats[]) {
  return stats.reduce(
    (total, page) => ({
      shapes: total.shapes + page.shapes,
      connectors: total.connectors + page.connectors,
      texts: total.texts + page.texts,
      images: total.images + page.images,
    }),
    EMPTY_TOTAL,
  );
}

/**
 * 高级选项卡的「形状统计」：小浮层列出每一页的图形 / 连接线 / 文字 / 图片数量与合计。
 * 计数在引擎里做（只读命令），每次打开浮层时现取。
 */
export function ShapeStatsMenu() {
  const { t } = useTranslation();
  const { pageStats } = useEditorActions();
  const [stats, setStats] = useState<PageStats[]>([]);
  // 连续开关时只认最后一次请求的结果
  const request = useRef(0);
  const s = (id: string) => t(`ribbon.stats.${id}`);
  const total = totalOf(stats);
  const cell = "px-2 py-1 text-right tabular-nums";
  return (
    <RibbonMenu
      icon="shapeCount"
      label={t("ribbon.shapeStats")}
      trigger={BigButtonTrigger}
      onOpen={() => {
        request.current += 1;
        const seq = request.current;
        void pageStats().then(
          (next) => {
            if (seq === request.current) setStats(next);
          },
          () => {
            if (seq === request.current) setStats([]);
          },
        );
      }}
    >
      <table className="w-full border-collapse text-xs text-foreground">
        <thead>
          <tr>
            {(["page", "shapes", "connectors", "texts"] as const).map((id) => (
              <th
                key={id}
                scope="col"
                className="px-2 py-1 text-right font-normal text-tertiary first:text-left"
              >
                {s(id)}
              </th>
            ))}
            <th scope="col" className="px-2 py-1 text-right font-normal text-tertiary">
              {t("image.stats")}
            </th>
          </tr>
        </thead>
        <tbody>
          {stats.map((page) => (
            <tr key={page.index}>
              <th scope="row" className="px-2 py-1 text-left font-normal">
                {page.name}
              </th>
              <td className={cell}>{page.shapes}</td>
              <td className={cell}>{page.connectors}</td>
              <td className={cell}>{page.texts}</td>
              <td className={cell}>{page.images}</td>
            </tr>
          ))}
          <tr className="border-t border-border">
            <th scope="row" className="px-2 py-1 text-left font-normal text-tertiary">
              {s("total")}
            </th>
            <td className={cell}>{total.shapes}</td>
            <td className={cell}>{total.connectors}</td>
            <td className={cell}>{total.texts}</td>
            <td className={cell}>{total.images}</td>
          </tr>
        </tbody>
      </table>
    </RibbonMenu>
  );
}
