import type { ReactNode } from "react";

/**
 * 自绘双色图标：24×24 网格、1.8 描边，与线性图标同一套视觉规格。
 * 只用 icon-* 令牌色；蓝色 + 浅蓝填充表达「绘图工具」，个别带黄色点缀。
 * 每个图标是一个返回 SVG 子节点的函数，由 Icon 组件包进 <svg viewBox="0 0 24 24">。
 */

export type IconDraw = () => ReactNode;

const BOX = "stroke-icon-blue";
const INK = "stroke-icon-ink";

function rect(x: number, y: number, w: number, h: number, cls: string, rx = 1.5) {
  return <rect x={x} y={y} width={w} height={h} rx={rx} className={cls} />;
}

function dot(cx: number, cy: number, r: number, cls = "fill-icon-blue") {
  return <circle cx={cx} cy={cy} r={r} className={cls} />;
}

export const customIcons = {
  /** 仅本视图隐藏：一块带斜杠的屏幕（文档级的眼睛开关另管显隐）。 */
  viewOnly: () => (
    <>
      <rect x="3" y="4" width="18" height="13" rx="2" className={`fill-none ${INK}`} />
      <path d="M9 21h6M12 17v4" className={INK} strokeLinecap="round" />
      <path d="m8 8 8 6M16 8l-8 6" className={BOX} strokeLinecap="round" />
    </>
  ),
  /** 演示的激光笔：红点 + 四周散开的光晕。 */
  laser: () => (
    <>
      <circle cx="12" cy="12" r="2.8" className="fill-icon-red stroke-icon-red" />
      <path
        d="M5 6c1.4-1.4 2.8-2.1 4.3-2.5M19 6c-1.4-1.4-2.8-2.1-4.3-2.5M4 13c.5 1.8 1.5 3.2 2.8 4.3M20 13c-.5 1.8-1.5 3.2-2.8 4.3"
        className={INK}
        strokeLinecap="round"
      />
    </>
  ),
  customizeQuick: () => <path d="M6 7h12M6 12l6 6 6-6" stroke="currentColor" strokeWidth={2} />,
  fileRecovery: () => (
    <path stroke="currentColor" strokeWidth={2.3} d="M20 5v6h-6M20 11a8 8 0 1 0-1 6" />
  ),
  fileEncrypt: () => (
    <path
      stroke="currentColor"
      strokeWidth={2.2}
      d="M4 10h16v11H4z M8 10V7a4 4 0 0 1 8 0v3m-4 4v3"
    />
  ),
  find: () => (
    <path
      stroke="currentColor"
      strokeWidth={2.2}
      d="M10 21H3V3h17v6M7 8h9M7 13h2m10 3a4 4 0 1 1-8 0 4 4 0 0 1 8 0Zm-1 3 3 2"
    />
  ),
  dataShapes: () => (
    <path stroke="currentColor" strokeWidth={2.2} d="M10 20H4V4h16v5m-7 3h7m-7 4h7m-7 4h7" />
  ),
  propertySheet: () => (
    <path stroke="currentColor" strokeWidth={2} d="M4 2h12l4 4v16H4zM8 10h.2m3 0h5M8 15h.2m3 0h5" />
  ),
  statistics: () => (
    <path stroke="currentColor" strokeWidth={2.2} d="M9 20H4V4h16v5m-8 11v-5m4 5v-9m4 9v-3" />
  ),
  screenshot: () => (
    <path stroke="currentColor" strokeWidth={2.2} d="M7 3v14h14M3 7h1m6 0h7v7m0 6v1" />
  ),
  insertPage: () => <path stroke="currentColor" d="M3.5 2h13l4 4v16h-17z" />,
  insertTable: () => (
    <path stroke="currentColor" d="M3 3.5h18v17H3zM3 9h18M3 15h18M9 9v11.5M15 9v11.5" />
  ),
  insertTemplate: () => <path stroke="currentColor" d="M2 3.5h20v17H2zM8 4v16M8 12h14" />,
  insertImage: () => (
    <g stroke="currentColor">
      <path d="M2 3h20v18H2z" />
      <circle cx="7" cy="8" r="1" />
      <path fill="currentColor" d="m3 18 4-4 3 2 6-6 5 5v5H3z" />
    </g>
  ),
  insertChart: () => (
    <path
      stroke="currentColor"
      d="M2 3v18h13M5 14l5-6 4-1 4 4M17 18h6m-3-3v6M4 13h2v2H4zM10 6h2v2h-2zM17 10h2v2h-2z"
    />
  ),
  insertTimeline: () => (
    <g stroke="currentColor">
      <path d="M5 2v20M10 6h12M10 12h8M10 18h10" />
      {[6, 12, 18].map((y) => (
        <circle key={y} cx="5" cy={y} r="1.3" fill="currentColor" />
      ))}
    </g>
  ),
  insertMap: () => (
    <g stroke="currentColor">
      <path d="M20 9q0 5-8 11Q4 14 4 9a8 8 0 1 1 16 0ZM5 18l-3 4h20l-3-4" />
      <circle cx="12" cy="9" r="2" />
    </g>
  ),
  insertMermaid: () => (
    <path stroke="currentColor" d="M2 4q6 0 10 6 4-6 10-6-1 6-6 9-2 2-2 7h-4q0-5-2-7Q3 10 2 4Z" />
  ),
  insertContainer: () => <path stroke="currentColor" d="M2 3h20v18H2zM6 9h12v7H6zM6 12h12" />,
  insertShape: () => <path stroke="currentColor" d="M2 10h12v12H2zM8 10A7 7 0 1 1 14 16" />,
  insertVector: () => (
    <path stroke="currentColor" d="M1 22 10 2h4l9 20h-5l-2-4H8l-2 4zM10 14h4l-2-6z" />
  ),
  insertVertical: () => (
    <path
      stroke="currentColor"
      strokeWidth="2.4"
      d="M1 8V4h13v4M7.5 4v16M5 20h5M19 4v16m-3-3 3 3 3-3"
    />
  ),
  insertNumber: () => <path stroke="currentColor" d="M6 7h16v14H6zM2 17V3h16M12 12l2-2v8" />,
  insertDate: () => (
    <g stroke="currentColor">
      <path d="M10 19H2V4h19v7M2 9h19M7 1v5m9-5v5m1 9v3l2 1" />
      <circle cx="17" cy="17" r="5" />
    </g>
  ),
  insertNote: () => <path stroke="currentColor" d="M3 21h18M4 16l1-4L16 1l4 4L9 16zM14 4l3 3" />,
  fontUp: () => (
    <path stroke="currentColor" strokeWidth="3" d="M2 20 9 4l7 16M5 14h8M19 2v7m-3.5-3.5h7" />
  ),
  fontDown: () => <path stroke="currentColor" strokeWidth="3" d="M2 20 9 4l7 16M5 14h8M16 5.5h6" />,
  lineSpacing: () => (
    <g stroke="currentColor">
      <path d="M4 3v18M1 6l3-3 3 3m-6 12 3 3 3-3" strokeWidth="2" />
      <path d="M10 4h12M10 12h8M10 20h12" strokeWidth="2.8" />
    </g>
  ),
  bullets: () => (
    <path
      stroke="currentColor"
      strokeWidth="3"
      d="M2 4h.2M2 12h.2M2 20h.2M7 4h15M7 12h15M7 20h15"
    />
  ),
  galleryMore: () => <path fill="currentColor" d="M4 3h16v3H4zM4 11h16l-8 9z" />,
  menuTriangle: () => <path d="M4 8h16l-8 9z" fill="currentColor" />,
  copy: () => (
    <>
      {rect(3, 7, 14, 14, INK, 0.75)}
      <path d="M7 3h14v14" className={INK} />
    </>
  ),
  paste: () => (
    <>
      <path d="M7 5H3v16h18V5h-4" className={INK} />
      {rect(8, 2, 8, 6, INK, 1.5)}
    </>
  ),
  painter: () => (
    <g transform="rotate(45 12 12)" className="fill-icon-ink">
      <path d="M3 10H21V14H3Z M9.5 10V4a2.5 2.5 0 0 1 5 0v6z" />
      <path d="M3 15.5H21V21H3z" />
    </g>
  ),
  railTemplate: () => (
    <path stroke="currentColor" strokeWidth="2.3" d="M3.5 3.5h17v17h-17zM13 4 7 20m4-10h9" />
  ),
  railSymbols: () => (
    <g stroke="currentColor" strokeWidth="2.2">
      <path d="M8 9a6.5 6.5 0 1 1 7 7" />
      <rect x="3" y="9" width="12" height="12" rx="2" />
    </g>
  ),
  railText: () => (
    <path
      d="M3.5 3.5h17v17h-17zM8 10V8h8v2M12 8v8M10 16h4"
      stroke="currentColor"
      strokeWidth="2.3"
    />
  ),
  railImage: () => (
    <g stroke="currentColor" strokeWidth="2.2">
      <rect x="3" y="3.5" width="18" height="17" rx="2" />
      <path d="M3 10q7-1 13 10m-3-4q3-4 8-4" />
      <circle cx="15.5" cy="8.5" r="1.6" fill="currentColor" stroke="none" />
    </g>
  ),
  railIcon: () => (
    <g stroke="currentColor" strokeWidth="2.2">
      <rect x="3" y="3.5" width="18" height="17" rx="2" />
      <path d="m12 7 5 3.5-2 6H9l-2-6z" />
    </g>
  ),
  railSticker: () => (
    <g stroke="currentColor" strokeWidth="2.2">
      <path d="M12 21a9 9 0 1 1 9-9l-9 9Zm0 0a7 7 0 0 1 9-9M8 14l1.2 1" />
      <path d="M8.5 9.5h.1M14 9.5h.1" strokeWidth="3" />
    </g>
  ),
  railChart: () => <path stroke="currentColor" strokeWidth="2.3" d="M3 3v18h18M7 13l4-5 4 4 6-6" />,
  railComponent: () => (
    <path
      stroke="currentColor"
      strokeWidth="2.1"
      d="M3 7h5a3.5 3.5 0 1 1 6 0h3v4a3.5 3.5 0 1 1 0 6v4H3v-4a3 3 0 1 0 0-6z"
    />
  ),
  /** 空心指针，尖端与热点对齐。 */
  select: () => <path d="M3 3l18 6-8.6 3.4L9 21z" className={INK} />,
  /** 形状工具：方形与圆形交叠。 */
  shapes: () => (
    <>
      {rect(3.5, 4, 10.5, 10.5, `fill-icon-blue-light ${BOX}`)}
      <circle cx="16" cy="15.5" r="4.8" className={`fill-white ${BOX}`} />
    </>
  ),
  /** 文本工具：T 字。 */
  textTool: () => <path d="M5 6.5v-2h14v2M12 4.5V20M9 20h6" className={INK} />,
  /** 连接线：折线两端带连接点。 */
  connector: () => (
    <>
      <path d="M5 18.5h6.5v-11H19" className={INK} />
      {dot(5, 18.5, 1.8)}
      {dot(19, 7.5, 1.8)}
      {dot(11.5, 7.5, 1.5, "fill-icon-yellow")}
    </>
  ),
  /** 填充：油漆桶 + 颜料滴。 */
  fill: () => (
    <>
      <path
        d="m12.5 5 6.5 6.5-7.2 7.2a2 2 0 0 1-2.8 0l-4.2-4.2a2 2 0 0 1 0-2.8Z"
        className={`fill-icon-blue-light ${BOX}`}
      />
      <path d="m9.5 8 3-3" className={BOX} />
      <path
        d="M19.8 14.2s2 2.4 2 3.8a2 2 0 0 1-4 0c0-1.4 2-3.8 2-3.8Z"
        className="fill-icon-yellow"
      />
    </>
  ),
  /** 线条：钢笔尖。 */
  line: () => (
    <>
      <path
        d="m5 19 1.2-4.2L16.6 4.4a1.5 1.5 0 0 1 2.1 0l.9.9a1.5 1.5 0 0 1 0 2.1L9.2 17.8Z"
        className={`fill-icon-blue-light ${BOX}`}
      />
      <path d="m6.2 14.8 3 3" className={BOX} />
    </>
  ),
  /** 阴影：带投影的方块。 */
  shadow: () => (
    <>
      {rect(9, 9, 10.5, 10.5, "fill-icon-gray")}
      {rect(4.5, 4.5, 10.5, 10.5, `fill-white ${BOX}`)}
    </>
  ),
  /** 位置：垂直移动与叠放次序。 */
  position: () => (
    <>
      <path d="M4 4h16M12 7v7M9 10l3-3 3 3" className={INK} />
      {rect(4, 15, 16, 5, "fill-icon-ink", 0.5)}
    </>
  ),
  /** 组合：带四角控制点的选框。 */
  group: () => (
    <>
      {rect(3.5, 3.5, 17, 17, INK)}
      {rect(7, 7, 7, 7, "fill-icon-ink", 0.5)}
      {rect(10, 10, 7, 7, INK, 0.5)}
      {[
        [4, 4],
        [4, 20],
        [20, 4],
        [20, 20],
      ].map(([cx, cy]) => (
        <circle
          key={cx + "-" + cy}
          cx={cx}
          cy={cy}
          r="2.2"
          className="stroke-icon-ink fill-background"
        />
      ))}
    </>
  ),
  /** 翻转：镜像文字面板的双三角。 */
  flip: () => (
    <>
      <path d="M2 20 11 3v17Z" className="fill-icon-ink" />
      <path d="M22 20 13 3v17Z" className="fill-icon-ink opacity-70" />
    </>
  ),
  /** 对齐：左对齐线 + 两段长短条。 */
  align: () => (
    <>
      <path d="M4 3.5v17" className={BOX} />
      {rect(7, 6, 9, 4, "fill-icon-ink", 0.5)}
      {rect(7, 14, 14, 4, "fill-icon-ink", 0.5)}
    </>
  ),
  /** 大小：沿上边与左边标出宽高。 */
  size: () => (
    <>
      {rect(8, 8, 12, 12, INK, 0.5)}
      <path d="M8 4h12M8 3v2M20 3v2M4 8v12M3 8h2M3 20h2" className={INK} />
    </>
  ),
  lock: () => (
    <>
      {rect(5, 10.5, 14, 9.5, `fill-icon-blue-light ${BOX}`, 2)}
      <path d="M8 10.5V7.5a4 4 0 0 1 8 0v3" className={BOX} />
      {dot(12, 15.5, 1.5, "fill-icon-ink")}
    </>
  ),
  rotate: () => (
    <>
      {rect(3.5, 8, 12, 12, INK, 0.5)}
      <path d="M9 3h4a8 8 0 0 1 8 8v2m-3-3 3 3 2-3" className={INK} />
    </>
  ),
  /** 替换形状：方换圆 + 交换箭头。 */
  replaceShape: () => (
    <>
      {rect(3.5, 3.5, 8, 8, `fill-white ${BOX}`)}
      <circle cx="16.5" cy="16.5" r="4.2" className={`fill-icon-blue-light ${BOX}`} />
      <path d="M13.5 6.5H20M17.8 4l2.5 2.5-2.5 2.5" className={BOX} />
      <path d="M10.5 17.5H4M6.2 20 3.7 17.5 6.2 15" className={BOX} />
    </>
  ),
  /** 油漆桶沿用图标条前景色，选中时为白色。 */
  stylePanel: () => (
    <>
      <path d="m3 12 9-9 9 9-9 9zM7 3l6 6M3 12h18" stroke="currentColor" />
      <path d="M5 13h14l-7 7zM21 16q-4 6 0 6t0-6" fill="currentColor" />
    </>
  ),
  /** 文档标签上的小图标。 */
  doc: () => (
    <>
      <path d="M6.5 3h7.5l4 4v14h-11.5Z" className={`fill-icon-blue-light ${BOX}`} />
      <path d="M9 11h6M9 14.5h6M9 18h4" className={BOX} />
    </>
  ),
  /** 分组右下角的对话框启动器：带箭头的小框。 */
  launcher: () => <path d="M13 5h6v6M19 5l-8 8M18 14v5H5V6h5" className="stroke-icon-gray" />,
  /** 状态栏「页面」：两页纸。 */
  pages: () => (
    <>
      <path d="M7 4h8l3 3v13H7Z" className={`fill-white ${INK}`} />
      <path d="M4.5 7.5v13h9" className={INK} />
    </>
  ),

  // ---- 首页分类图标（白色圆底上的蓝色图形） ----
  catFeatured: () => (
    <path
      d="M12 3.5 14.3 9l5.7.6-4.3 3.9 1.2 5.6L12 16l-4.9 3.1 1.2-5.6L4 9.6 9.7 9Z"
      className="fill-icon-blue"
    />
  ),
  catFlowchart: () => (
    <>
      {rect(3, 9, 6, 6, "fill-icon-blue", 1)}
      {rect(15, 3, 6, 6, `fill-icon-blue-light ${BOX}`, 1)}
      {rect(15, 15, 6, 6, `fill-icon-blue-light ${BOX}`, 1)}
      <path d="M9 12h3M12 6v12M12 6h3M12 18h3" className={BOX} />
    </>
  ),
  catMindmap: () => (
    <>
      <path d="M12 12 5 5.5M12 12l7-6.5M12 12 5 18.5M12 12l7 6.5M12 12V3.5" className={BOX} />
      {dot(12, 12, 3)}
      {dot(5, 5.5, 2.2, "fill-icon-blue-light")}
      {dot(19, 5.5, 2.2, "fill-icon-blue-light")}
      {dot(5, 18.5, 2.2, "fill-icon-blue-light")}
      {dot(19, 18.5, 2.2, "fill-icon-blue-light")}
      {dot(12, 3.5, 2.2, "fill-icon-yellow")}
    </>
  ),
  catOrg: () => (
    <>
      {rect(9.5, 3.5, 5, 4, "fill-icon-blue", 1)}
      <path d="M12 7.5v4M5 15v-3.5h14V15" className={BOX} />
      {rect(2.5, 15, 5, 4, `fill-icon-blue-light ${BOX}`, 1)}
      {rect(9.5, 15, 5, 4, `fill-icon-blue-light ${BOX}`, 1)}
      {rect(16.5, 15, 5, 4, `fill-icon-blue-light ${BOX}`, 1)}
    </>
  ),
  catNetwork: () => (
    <>
      <path
        d="M5 5l14 4M5 5l3 14M19 9l-11 10M5 5l3 14M19 9l-14-4M8 19l11-10M5 5l3 14"
        className={BOX}
      />
      {dot(5, 5, 2.2)}
      {dot(19, 9, 2.2, "fill-icon-blue-light")}
      {dot(8, 19, 2.2, "fill-icon-blue-light")}
      {dot(13, 12.5, 2, "fill-icon-yellow")}
    </>
  ),
  catFloorplan: () => (
    <>
      <path d="M3.5 11 12 4l8.5 7v8.5h-17Z" className={`fill-icon-blue-light ${BOX}`} />
      <path d="M9.5 19.5v-6h5v6" className={BOX} />
    </>
  ),
  catArchitecture: () => (
    <>
      {rect(3, 13, 7, 7, `fill-icon-blue-light ${BOX}`)}
      {rect(14, 13, 7, 7, `fill-icon-blue-light ${BOX}`)}
      {rect(8.5, 4, 7, 7, "fill-icon-blue")}
    </>
  ),
  catCommon: () => (
    <>
      {rect(4, 4, 7, 7, "fill-icon-blue")}
      {rect(13, 4, 7, 7, `fill-icon-blue-light ${BOX}`)}
      {rect(4, 13, 7, 7, `fill-icon-blue-light ${BOX}`)}
      {rect(13, 13, 7, 7, "fill-icon-blue")}
    </>
  ),
  catChart: () => (
    <>
      {rect(4, 12, 4, 8, "fill-icon-blue-light")}
      {rect(10, 6, 4, 14, "fill-icon-blue")}
      {rect(16, 10, 4, 10, "fill-icon-yellow")}
    </>
  ),
  catMore: () => (
    <>
      {rect(4, 4, 7, 7, `fill-white ${BOX}`)}
      {rect(13, 4, 7, 7, `fill-white ${BOX}`)}
      {rect(4, 13, 7, 7, `fill-white ${BOX}`)}
      {rect(13, 13, 7, 7, `fill-white ${BOX}`)}
    </>
  ),

  // ---- 布尔操作：相同的两片轮廓，突出每项保留的区域 ----
  boolUnion: () => <path stroke="currentColor" d="M4 4h10v6h6v10H10v-6H4z" />,
  boolCombine: () => <path stroke="currentColor" d="M4 4h10v10H4zm6 6h10v10H10z" />,
  boolIntersect: () => (
    <g stroke="currentColor">
      <path opacity=".5" d="M4 4h10v10H4zm6 6h10v10H10z" />
      <path d="M10 10h4v4h-4z" fill="currentColor" />
    </g>
  ),
  boolSubtract: () => <path stroke="currentColor" d="M4 4h10v10H4zm13 6h3v10H10v-3h7z" />,
  boolSplit: () => (
    <path stroke="currentColor" d="M3 3h10v4H7v6H3zm7 7h3v3h-3zm7 0h4v11H10v-4h7z" />
  ),
  boolClip: () => <path stroke="currentColor" d="M10 10h10v10H10zM7 14H4V4h10v3H7z" />,
  /** 自由曲线：随手画的一条波浪线，两端带连接点。 */
  freehand: () => (
    <>
      <path
        d="M4.5 16.5c2.4-7 5.6-9.6 7.5-6.5 1.9 3.1 5.1 0.5 7.5-6"
        className={INK}
        strokeLinecap="round"
      />
      {dot(4.5, 16.5, 1.8)}
      {dot(19.5, 4, 1.8)}
    </>
  ),
  // ---- 视图 ----
  viewFirst: () => (
    <path stroke="currentColor" d="M2 4h20M4 4v13h16V4M7 21l4-4h2l4 4M10 8l5 2.5-5 2.5z" />
  ),
  viewCurrent: () => (
    <>
      <circle cx="12" cy="12" r="10" />
      <path d="M10 8l6 4-6 4z" />
    </>
  ),
  viewCustom: () => (
    <path d="M1 3h22M3 3v14h10M21 3v6M12 17v5m-4 0h8M10 7l5 3-5 3zM15 16l6-6 2 2-6 6-3 1z" />
  ),
  viewNormal: () => <path d="M4 2h11l5 5v15H4zM15 2v5h5M8 18v-6m4 6v-4m4 4V9" />,
  viewBackground: () => (
    <path d="M4 2h11l5 5v15H4zM4 11l9-9M4 17 17 4M5 22 20 7M11 22l9-9m-3 9 3-3" />
  ),
  viewPreview: () => (
    <>
      <path d="M10 21H3V3h18v10M16 16l6 6" />
      <circle cx="13" cy="13" r="4.5" />
    </>
  ),
  viewWidth: () => <path d="M2 3h20v18H2zM6 12h12m-9-3-3 3 3 3m6-6 3 3-3 3" />,
  viewPage: () => (
    <path d="M2 9V4q0-2 2-2h5m6 0h5q2 0 2 2v5m0 6v5q0 2-2 2h-5m-6 0H4q-2 0-2-2v-5M7 9h10v6H7z" />
  ),
  gridAndMargin: () => (
    <path
      stroke="currentColor"
      strokeWidth="1.9"
      strokeLinejoin="round"
      d="M4 2.5h11l5 5v14H4zM15 3v5h5M10 8v9m4-9v9M7.5 11h9m-9 4h9"
    />
  ),
  // ---- 画布角标：元素超链接 / 注释 ----
  /** 超链接角标：两个相扣的链环 + 中间的连线。 */
  linkBadge: () => (
    <>
      <path
        d="M10.5 6.8 12 5.3a3.6 3.6 0 0 1 5.1 5.1l-1.5 1.5"
        className={`fill-none ${BOX}`}
        strokeLinecap="round"
      />
      <path
        d="M13.5 17.2 12 18.7a3.6 3.6 0 0 1-5.1-5.1l1.5-1.5"
        className={`fill-none ${BOX}`}
        strokeLinecap="round"
      />
      <path d="m9.6 14.4 4.8-4.8" className={INK} strokeLinecap="round" />
    </>
  ),
  /** 注释角标：带折角的便签。 */
  noteBadge: () => (
    <>
      <path
        d="M5 5.2h14v9.6h-7.4L7.4 18.6v-3.8H5Z"
        className="fill-icon-yellow stroke-icon-ink"
        strokeLinejoin="round"
      />
      <path d="M8.2 8.6h7.6M8.2 11.4h5" className={INK} strokeLinecap="round" />
    </>
  ),
} satisfies Record<string, IconDraw>;
