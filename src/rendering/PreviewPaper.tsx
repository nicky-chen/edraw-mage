import { useId, type ReactNode } from "react";

import type { PagePreview } from "@/lib/types/bindings/PagePreview";
import type { SlideRegion } from "@/lib/types/bindings/SlideRegion";
import { ItemDefs, ItemNode } from "./SvgScene";
import { PageBackground } from "./PageBackground";
import { PageDecorations } from "./Decorations";

/** 每个预览独占 SVG 定义的标识，避免与画布或演示窗口的渐变和阴影冲突。 */
export function PreviewPaper({
  page,
  region,
  children,
}: {
  page: PagePreview;
  region?: SlideRegion | null;
  children?: ReactNode;
}) {
  const box = region ?? { x: 0, y: 0, width: page.width, height: page.height };
  const prefix = useId();
  const items = page.items.map((item) => ({ ...item, id: prefix + item.id }));
  return (
    <svg
      aria-hidden="true"
      viewBox={[box.x, box.y, box.width, box.height].join(" ")}
      className="pointer-events-none max-h-full max-w-full bg-canvas-paper"
      style={{
        backgroundColor: page.background ?? undefined,
        aspectRatio: box.width / box.height,
      }}
    >
      <defs>
        {items.map((item) => (
          <ItemDefs key={item.id} item={item} />
        ))}
      </defs>
      <PageBackground image={page.background_image} width={page.width} height={page.height} />
      <PageDecorations decorations={page.decorations ?? []} />
      {items.map((item) => (
        <ItemNode key={item.id} item={item} zoom={1} hideText={false} />
      ))}
      {children}
    </svg>
  );
}
