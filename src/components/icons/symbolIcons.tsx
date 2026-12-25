import type { IconDraw } from "./customIcons";

// 符号页使用同一笔宽的单色线稿。锚点和钢笔工具共用笔尖，避免和连接点的标记混淆。
function tip(mark?: string) {
  return (
    <g stroke="currentColor" strokeWidth={2.2}>
      <path d="M9 4 3 12l2.5 6h8L16 12zM9 5v7M5.5 22h8" />
      {mark && <path d={mark} />}
    </g>
  );
}
function folders(mark: string) {
  return (
    <g stroke="currentColor" strokeWidth={2}>
      <path d="M4 8V4h6l2 2h7v3M14 20H2V9h7l2 2h3" />
      <path d={mark} />
    </g>
  );
}
export const symbolIcons = {
  drawRectangle: () => <rect x={4} y={4} width={16} height={16} stroke="currentColor" strokeWidth={2.4} />,
  drawRoundRect: () => <rect x={4} y={4} width={16} height={16} rx={4} stroke="currentColor" strokeWidth={2.4} />,
  drawEllipse: () => <circle cx={12} cy={12} r={8} stroke="currentColor" strokeWidth={2.4} />,
  newLibrary: () => folders("M18 12v9m-4.5-4.5h9"),
  predefinedLibrary: () => folders("m12 17 3-5h7l-5 8h-7"),
  penTool: () => (
    <g stroke="currentColor">
      <path d="m4 20 3-10 9-7 5 5-7 9-10 3zm1-1 6-6m2-7 5 5" />
      <circle cx={11.5} cy={12.5} r={1.4} />
    </g>
  ),
  moveAnchor: () => (
    <g stroke="currentColor">
      <path d="M4 5v14h14M11 14l3-11 7 7-10 4z" />
      <rect x={2} y={17} width={4} height={4} className="fill-background" />
    </g>
  ),
  addAnchor: () => tip("M20 1v8m-4-4h7"),
  deleteAnchor: () => tip("M17 5h6"),
  convertAnchor: () => (
    <g stroke="currentColor">
      <path d="M2 19C5 4 19 4 22 19" />
      <path d="M3 8h18" strokeWidth="1.3" />
      <circle cx={12} cy={8} r={3.6} className="fill-background" />
      <path d="M1 7h2v2H1zm20 0h2v2h-2z" strokeWidth={1.2} />
    </g>
  ),
  portTool: () => (
    <g stroke="currentColor">
      <path d="M3 6h3m12 0h3M7 20l5-8 5 8-5-2z" />
      <circle cx={12} cy={6} r={3} />
    </g>
  ),
  smartShape: () => (
    <g stroke="currentColor">
      {[
        [12, 3],
        [3, 10],
        [21, 10],
        [12, 12],
        [6, 20],
        [18, 20],
      ].map(([cx, cy]) => (
        <circle key={cx + "-" + cy} cx={cx} cy={cy} r={2.3} />
      ))}
    </g>
  ),
} satisfies Record<string, IconDraw>;
