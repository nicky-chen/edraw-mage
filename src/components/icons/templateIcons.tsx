import type { IconDraw } from "./customIcons";

/**
 * 首页模板目录的小图标：「全部」、子分类卡片左侧的插图（20 号）与没登记过的子分类的兜底图。
 * 与首页分类图标（customIcons 的 cat*）同族：24×24 网格、1.8 描边的双色面性图标，只用 icon-* 令牌色——
 * 蓝色实心是主角（起点、中心、被强调的那个节点），浅蓝带描边是普通节点，黄色只做点睛。
 * 20 号下细线和小于 4 格的节点都糊成一团，所以每个图标只放三四块撑得住的大形状。
 * 每个图标是一个返回 SVG 子节点的函数，由 Icon 组件包进 <svg viewBox="0 0 24 24">；
 * 子分类标识 → 图标的映射在 src/start/subcategoryIcons.ts，这里只管画。
 */

/** 节点的填色：实心蓝 / 浅蓝带描边 / 白底带描边 / 黄。 */
type Tone = "solid" | "light" | "white" | "yellow";

const TONE: Record<Tone, string> = {
  solid: "fill-icon-blue",
  light: "fill-icon-blue-light stroke-icon-blue",
  white: "fill-white stroke-icon-blue",
  yellow: "fill-icon-yellow",
};
const LINE = "stroke-icon-blue";

/** 圆角矩形节点。 */
function box(x: number, y: number, w: number, h: number, tone: Tone = "light", rx = 1.2) {
  return <rect x={x} y={y} width={w} height={h} rx={rx} className={TONE[tone]} />;
}

/** 圆节点。 */
function dot(cx: number, cy: number, r: number, tone: Tone = "solid") {
  return <circle cx={cx} cy={cy} r={r} className={TONE[tone]} />;
}

/** 连线：一条路径里可以写几段。 */
function line(d: string) {
  return <path d={d} className={LINE} />;
}

/** 四角星：精选推荐里的子分类图标都在右上角带一颗，表示「精选里的那一份」。 */
function spark(cx: number, cy: number, r = 2.7) {
  const center = `${cx} ${cy}`;
  return (
    <path
      d={`M${cx} ${cy - r}Q${center} ${cx + r} ${cy}Q${center} ${cx} ${cy + r}Q${center} ${cx - r} ${cy}Q${center} ${cx} ${cy - r}Z`}
      className={TONE.yellow}
    />
  );
}

/** 上级连到一排下级的树线：竖干、横总线、每条向下的短竖线。 */
function treeLines(x: number, from: number, bus: number, to: number, children: number[]) {
  // 减法会带出浮点尾数（15 - 13.2），取两位小数
  const n = (value: number) => Math.round(value * 100) / 100;
  const [first, last] = [children[0], children[children.length - 1]];
  const drops = children.map((cx) => `M${cx} ${bus}v${n(to - bus)}`).join("");
  return line(`M${x} ${from}v${n(bus - from)}M${first} ${bus}h${n(last - first)}${drops}`);
}

export const templateIcons = {
  // ---- 通用 ----
  /** 「全部」：四宫格里方、圆、菱、三角各一种——各种各样的图都在这里。 */
  subAll: () => (
    <>
      {box(3.5, 3.5, 7.4, 7.4, "solid", 1.3)}
      {dot(16.7, 7.2, 4, "light")}
      <path d="M7.2 13 11.2 17 7.2 21 3.2 17Z" className={TONE.light} />
      <path d="M16.7 12.4 20.8 20.4H12.6Z" className={TONE.yellow} />
    </>
  ),
  /** 目录里没登记过的子分类：虚线框里放着方与圆（一张泛指「图示」的图）。 */
  subOther: () => (
    <>
      <rect
        x="3.5"
        y="3.5"
        width="17"
        height="17"
        rx="2.5"
        className={LINE}
        strokeDasharray="2.4 2.4"
      />
      {box(6.4, 6.4, 5.6, 5.6, "solid", 0.8)}
      {dot(15.6, 15.6, 3.2, "light")}
    </>
  ),

  // ---- 精选推荐：跨分类的集合，图案取各分类的母题，右上角带一颗星 ----
  /** 基本流程图：起点 → 步骤 → 终点，横着排。 */
  subFeaturedFlow: () => (
    <>
      {line("M7.4 15.8h1.2M15.4 15.8h1.2")}
      {dot(4.6, 15.8, 2.8, "light")}
      {box(8.6, 13, 6.8, 5.6, "solid", 1.3)}
      {dot(19.4, 15.8, 2.8, "light")}
      {spark(18.6, 6.4)}
    </>
  ),
  /** 泳道图：竖着分道，表头一道横在顶上，流程在道间穿行。 */
  subFeaturedSwimlane: () => (
    <>
      {box(3, 3, 18, 18.5, "white", 1.5)}
      {box(3.9, 3.9, 16.2, 4.6, "light", 1.2)}
      {line("M9.33 8.5v13M14.67 8.5v13")}
      {line("M8.3 12.2h1.6M12 14.3v3.2h3.4")}
      {dot(6.2, 12.2, 2.1, "solid")}
      {dot(12, 12.2, 2.1, "light")}
      {dot(17.6, 17.5, 2.2, "yellow")}
      {spark(17.4, 6.2, 2.2)}
    </>
  ),
  /** 组织结构图：上下级的树。 */
  subFeaturedOrg: () => (
    <>
      {treeLines(12, 13.2, 15, 16.6, [4.5, 12, 19.5])}
      {box(8.5, 8.6, 7, 4.6, "solid", 1.2)}
      {box(1.6, 16.6, 5.8, 4.4, "light", 0.9)}
      {box(9.1, 16.6, 5.8, 4.4, "light", 0.9)}
      {box(16.6, 16.6, 5.8, 4.4, "light", 0.9)}
      {spark(19.6, 5.4)}
    </>
  ),
  /** 思维导图：中心向外弯曲伸展。 */
  subFeaturedMindmap: () => (
    <>
      {line(
        "M8 12.6C7.3 11.3 6.8 10 6.2 8.4M10.3 16.8c.4 1 .9 1.4 1.7 1.6M12.4 14.2c1.5-.7 2.6-1 4-1.2",
      )}
      {dot(9.6, 14.4, 2.8, "solid")}
      {box(2.2, 4.6, 5.6, 3.6, "light", 1.8)}
      {box(9.8, 18.2, 5.6, 3.6, "light", 1.8)}
      {box(16.4, 10.6, 5.6, 3.6, "yellow", 1.8)}
      {spark(19.2, 5)}
    </>
  ),
  /** 网络图：几个节点连成环。 */
  subFeaturedNetwork: () => (
    <>
      {line(
        "M7.4 16.8 10 18.5M14 18.5 16.6 16.8M16.9 13.9 13.7 11.5M10.3 11.5 7.3 13.8M7.8 15.4h8.4",
      )}
      {dot(5.2, 15.4, 2.6, "solid")}
      {dot(12, 19.8, 2.4, "light")}
      {dot(18.8, 15.4, 2.4, "light")}
      {dot(12, 10.2, 2.1, "yellow")}
      {spark(19.6, 5.2)}
    </>
  ),
  /** 数据流程图：数据存储 → 加工 → 外部实体。 */
  subFeaturedData: () => (
    <>
      {line("M3 4.4h8M3 8.6h8M3 4.4v4.2M7 8.6v2.5M12.4 15.1h3.2")}
      {dot(8, 15.4, 4.4, "solid")}
      {box(15.6, 12.6, 5.6, 5, "light", 1)}
      {spark(18.4, 6.2)}
    </>
  ),
  /** 事件流程图：一道事件触发了后面的步骤。 */
  subFeaturedEvent: () => (
    <>
      {line("M9.8 14.6h1")}
      <path d="M9.8 3.4 4.6 12h3.6l-1.3 6 5.3-8.4H8.9Z" className={TONE.yellow} />
      <path d="M13.6 11.8h6l2.6 2.8-2.6 2.8h-6l-2.6-2.8Z" className={TONE.solid} />
      {spark(19.4, 5.4)}
    </>
  ),

  // ---- 流程图 ----
  /** 基本流程图：起点 → 步骤 → 判断，竖着排。 */
  subBasicFlow: () => (
    <>
      {line("M12 7.2v1.6M12 13.8v1.4")}
      {box(8, 3, 8, 4.2, "solid", 2.1)}
      {box(7, 8.8, 10, 5, "light", 1)}
      <path d="M12 15.2 16.2 18.4 12 21.6 7.8 18.4Z" className={TONE.light} />
    </>
  ),
  /** 创意流程图：一个灯泡似的主意，引出后面的步骤。 */
  subCreativeFlow: () => (
    <>
      {line("M6.5 16h3.4M7 18.2h2.4M12.7 12c3 .3 1.5 4.4 3.9 4.4")}
      {dot(8.2, 10.4, 4.6, "light")}
      {box(16.6, 14, 5.4, 4.8, "solid", 1)}
      {dot(3.4, 5.8, 1.15, "yellow")}
      {dot(8.2, 3, 1.15, "yellow")}
      {dot(13, 5.4, 1.15, "yellow")}
    </>
  ),
  /** 数据流程图：矩形的外部实体、圆形的加工、开口的数据存储。 */
  subDataFlow: () => (
    <>
      {line("M8.6 7h2.7M15.6 11.3v3.4M5.8 9.5v5.5")}
      {line("M5 15h16M5 19.6h16M5 15v4.6")}
      {box(3, 4.5, 5.6, 5, "solid", 1)}
      {dot(15.6, 7, 4.3, "light")}
    </>
  ),
  /** 泳道图：横着分道，左边一道是表头，流程在道间穿行。 */
  subSwimlane: () => (
    <>
      {box(3, 4, 18, 16, "white", 1.5)}
      {box(3.9, 4.9, 4.8, 14.2, "light", 1.2)}
      {line("M8.7 9.33h12.3M8.7 14.67h12.3")}
      {line("M12 8.8v1.1M12 14.1v3.2h3.3")}
      {dot(12, 6.67, 2.1, "solid")}
      {dot(12, 12, 2.1, "light")}
      {dot(17.6, 17.33, 2.2, "yellow")}
    </>
  ),
  /** BPMN 流程图：开始事件 → 任务 → 带叉的网关 → 粗线的结束事件。 */
  subBpmn: () => (
    <>
      {line("M7.7 6.2h2.1M12 9v1.5h-4.4v1.9M11.8 16.6h2.4")}
      {dot(5, 6.2, 2.7, "yellow")}
      {box(9.8, 3.4, 11.2, 5.6, "light", 1)}
      <path d="M7.6 12.4 11.8 16.6 7.6 20.8 3.4 16.6Z" className={TONE.light} />
      {line("M5.9 14.9 9.3 18.3M9.3 14.9 5.9 18.3")}
      {dot(17.4, 16.6, 3.2, "solid")}
      <circle cx="17.4" cy="16.6" r="1.5" className="fill-white" />
    </>
  ),
  /** 事件流程图：事件（六边形）→ 连接符 → 功能。 */
  subEventFlow: () => (
    <>
      {line("M12 10.7v1.2M12 15.3v1.4")}
      <path d="M8.2 3.5h7.6l3.4 3.6-3.4 3.6H8.2L4.8 7.1Z" className={TONE.solid} />
      {dot(12, 13.6, 1.7, "yellow")}
      {box(7, 16.7, 10, 4.6, "light", 2.2)}
    </>
  ),
  /** IDEF 图：活动框，输入 / 输出 / 控制 / 机制四路箭头。 */
  subIdef: () => (
    <>
      {line("M3 12h2.6M18.4 12h2.6M12 3v2.6M12 18.4V21")}
      <path
        d="M8.4 12 5.6 10.2v3.6ZM15.6 12 18.4 10.2v3.6ZM12 15.6 10.2 18.4h3.6Z"
        className={TONE.solid}
      />
      <path d="M12 8.4 10.2 5.6h3.6Z" className={TONE.yellow} />
      {box(8.4, 8.4, 7.2, 7.2, "light", 1)}
    </>
  ),
  /** SDL 图：尖顶的起点符号 → 带竖线的保存符号。 */
  subSdl: () => (
    <>
      {line("M12 10.8v2")}
      <path d="M12 2.8 17.6 6.4v4.4H6.4V6.4Z" className={TONE.solid} />
      <path d="M12 12.8 16.8 17 12 21.2 7.2 17Z" className={TONE.light} />
      {line("M12 12.8v8.4")}
    </>
  ),
  /** 工作流程图：一件工作在两个人之间交接。 */
  subWorkflow: () => (
    <>
      {line("M10.3 14.6h3.2")}
      {line("M12.2 13.2 13.7 14.6 12.2 16")}
      <path d="M2.6 16.8a3.6 3.6 0 0 1 7.2 0Z" className={TONE.solid} />
      <path d="M14.2 16.8a3.6 3.6 0 0 1 7.2 0Z" className={TONE.light} />
      {dot(6.2, 9.9, 2.5, "solid")}
      {dot(17.8, 9.9, 2.5, "light")}
    </>
  ),
  /** 审计流程图：夹着记录的板子，配一只放大镜。 */
  subAudit: () => (
    <>
      {box(4.8, 4, 14.4, 17.5, "white", 2)}
      {box(8.8, 2.5, 6.4, 3.8, "solid", 1.2)}
      {line("M8.4 10.6h5.4M8.4 13.6h3")}
      {dot(15, 15.8, 3.8, "white")}
      {line("M17.8 18.6l2.8 2.8")}
    </>
  ),

  // ---- 思维导图 ----
  /** 经典思维导图：中心向四方弯曲伸展，末端是标签。 */
  subClassicMindmap: () => (
    <>
      {line(
        "M9.9 9.9C8.9 8.9 8.3 8.2 7.6 7.3M14.1 9.9c1-1 1.6-1.7 2.3-2.6M9.9 14.1c-1 1-1.6 1.7-2.3 2.6M14.1 14.1c1 1 1.6 1.7 2.3 2.6",
      )}
      {dot(12, 12, 3, "solid")}
      {box(2.4, 3.6, 5.4, 3.6, "light", 1.8)}
      {box(16.2, 3.6, 5.4, 3.6, "yellow", 1.8)}
      {box(2.4, 16.8, 5.4, 3.6, "light", 1.8)}
      {box(16.2, 16.8, 5.4, 3.6, "light", 1.8)}
    </>
  ),
  /** 树形思维导图：根在左，枝条斜着一级级分出去。 */
  subTreeMindmap: () => (
    <>
      {line(
        "M6.9 10.5 11.2 6.2M7.5 12h3.9M6.9 13.5 11.2 17.8M15.3 10.9 17.6 9.3M15.3 13.1 17.6 14.7",
      )}
      {dot(4.8, 12, 2.7, "solid")}
      {dot(12.7, 4.7, 2.1, "light")}
      {dot(13.6, 12, 2.1, "light")}
      {dot(12.7, 19.3, 2.1, "yellow")}
      {dot(19.1, 8.5, 1.7, "light")}
      {dot(19.1, 15.5, 1.7, "light")}
    </>
  ),
  /** 气泡图：大小不一的气泡连在一起。 */
  subBubble: () => (
    <>
      {line("M8.9 9.4 6.8 7.3M14.4 9.6l2.6-2.4M8.8 14.5l-2.2 2.2M14.6 14.4l2.6 2.4")}
      {dot(11.7, 12, 4, "light")}
      {dot(5.2, 5.6, 2.5, "white")}
      {dot(18.6, 6.2, 2.2, "solid")}
      {dot(5.2, 18.4, 2.2, "solid")}
      {dot(18.8, 18.4, 2.5, "white")}
    </>
  ),
  /** 逻辑图：自左向右的折线分叉，一块一块是结论。 */
  subLogic: () => (
    <>
      {line("M7.6 12h2M9.6 6.2v11.6M9.6 6.2h2.2M9.6 12h2.2M9.6 17.8h2.2")}
      {box(2.4, 9.6, 5.2, 4.8, "solid", 1.2)}
      {box(11.8, 3.8, 9, 4.8, "light", 1)}
      {box(11.8, 9.6, 9, 4.8, "yellow", 1)}
      {box(11.8, 15.4, 9, 4.8, "light", 1)}
    </>
  ),
  /** 括号图：一个花括号把主题分成几支。 */
  subBrace: () => (
    <>
      <path
        d="M12 3.4c-1.8 0-2.2.9-2.2 2.4v3.6c0 1.3-.6 2.1-1.8 2.6 1.2.5 1.8 1.3 1.8 2.6v3.6c0 1.5.4 2.4 2.2 2.4"
        className={LINE}
      />
      {dot(4.6, 12, 3, "solid")}
      {box(13.4, 3.4, 8.4, 4.4, "light", 2.2)}
      {box(13.4, 9.8, 8.4, 4.4, "light", 2.2)}
      {box(13.4, 16.2, 8.4, 4.4, "yellow", 2.2)}
    </>
  ),

  // ---- 组织结构图 ----
  /** 公司组织结构图：顶上是公司（一栋楼），下面两级是部门和小组。 */
  subCompany: () => (
    <>
      {treeLines(12, 7.2, 8.8, 10.4, [6.2, 17.8])}
      {treeLines(6.2, 14.4, 15.8, 17.2, [3.8, 8.6])}
      {line("M17.8 14.4v2.8")}
      {box(8.4, 3.2, 7.2, 4, "solid", 1)}
      {box(3.4, 10.4, 5.6, 4, "light", 0.9)}
      {box(15, 10.4, 5.6, 4, "light", 0.9)}
      {box(1.6, 17.2, 4.4, 3.4, "light", 0.7)}
      {box(6.4, 17.2, 4.4, 3.4, "light", 0.7)}
      {box(15.6, 17.2, 4.4, 3.4, "yellow", 0.7)}
      <circle cx="10.5" cy="4.5" r="0.62" className="fill-white" />
      <circle cx="13.5" cy="4.5" r="0.62" className="fill-white" />
      <circle cx="10.5" cy="5.9" r="0.62" className="fill-white" />
      <circle cx="13.5" cy="5.9" r="0.62" className="fill-white" />
    </>
  ),
  /** 部门组织结构图：上级之下，高亮一个部门和它的下级，旁边的部门只描个边。 */
  subDepartment: () => (
    <>
      {treeLines(12, 6.6, 8.2, 9.8, [4.2, 12, 19.8])}
      {treeLines(12, 14.2, 15.8, 17.4, [7.6, 16.4])}
      {box(9, 3, 6, 3.6, "white", 0.8)}
      {box(1.4, 9.8, 5.6, 4.2, "white", 0.8)}
      {box(17, 9.8, 5.6, 4.2, "white", 0.8)}
      {box(9.2, 9.8, 5.6, 4.4, "solid", 1)}
      {box(4.8, 17.4, 5.6, 4, "light", 0.8)}
      {box(13.6, 17.4, 5.6, 4, "light", 0.8)}
    </>
  ),
  /** 矩阵式组织结构图：上边是职能部门，左边是项目，交叉格里是归属。 */
  subMatrix: () => (
    <>
      {box(9.8, 3, 5.2, 4.4, "light", 0.8)}
      {box(16, 3, 5.2, 4.4, "light", 0.8)}
      {box(3, 9.8, 4.4, 5.2, "light", 0.8)}
      {box(3, 16, 4.4, 5.2, "light", 0.8)}
      {box(9.8, 9.8, 5.2, 5.2, "solid", 0.7)}
      {box(16, 9.8, 5.2, 5.2, "white", 0.7)}
      {box(9.8, 16, 5.2, 5.2, "white", 0.7)}
      {box(16, 16, 5.2, 5.2, "yellow", 0.7)}
    </>
  ),
  /** 项目型组织结构图：插着旗帜的项目，带着自己的项目组。 */
  subProject: () => (
    <>
      {line("M12 7.4V3")}
      <path d="M12 3h5.4l-1.6 1.8 1.6 1.8H12Z" className={TONE.yellow} />
      {treeLines(12, 11.6, 13.4, 15, [4.4, 12, 19.6])}
      {box(8.6, 7.4, 6.8, 4.2, "solid", 1)}
      {box(1.8, 15, 5.2, 4, "light", 0.8)}
      {box(9.4, 15, 5.2, 4, "light", 0.8)}
      {box(17, 15, 5.2, 4, "light", 0.8)}
    </>
  ),

  // ---- 网络图 ----
  /** 网络拓扑图：中心设备向四周辐射。 */
  subTopology: () => (
    <>
      {line("M9.6 10 6.6 7M14.4 10l2.8-2.8M9.6 14l-3 3M14.4 14l3.2 3.2")}
      {box(9, 9.6, 6, 4.8, "solid", 1)}
      {dot(5, 5.4, 2.2, "light")}
      {box(16.6, 3.4, 4.6, 3.8, "light", 0.7)}
      {box(2.8, 16.8, 4.6, 3.8, "light", 0.7)}
      {dot(19.2, 18.6, 2.2, "yellow")}
    </>
  ),
  /** 网络安全图：一面打了勾的盾牌，护着周围的节点。 */
  subSecurity: () => (
    <>
      {line("M4.9 6.8 6.4 8M4.9 17.6 7.2 15.8M19.6 17.6 17.6 15.8")}
      {dot(3.6, 6, 1.5, "solid")}
      {dot(3.6, 18.2, 1.5, "solid")}
      {dot(20.8, 18.4, 1.5, "yellow")}
      <path
        d="M12.6 3 19 5.4v5.2c0 4.2-2.6 7.2-6.4 9.4-3.8-2.2-6.4-5.2-6.4-9.4V5.4Z"
        className={TONE.light}
      />
      {line("M9.4 11l2.2 2.2 4.4-4.6")}
    </>
  ),
  /** 数据中心网络图：机架上的服务器接进网络。 */
  subDatacenter: () => (
    <>
      {line("M12.4 12h2.2")}
      {box(2.6, 3.4, 9.8, 4.2, "light", 0.8)}
      {box(2.6, 9.9, 9.8, 4.2, "light", 0.8)}
      {box(2.6, 16.4, 9.8, 4.2, "light", 0.8)}
      {dot(4.9, 5.5, 0.9)}
      {dot(4.9, 12, 0.9)}
      {dot(4.9, 18.5, 0.9)}
      {line("M7 5.5h3.6M7 12h3.6M7 18.5h3.6")}
      {dot(17.9, 12, 3.3, "yellow")}
    </>
  ),
  /** 无线网络图：信号波纹下的路由器，连着两台终端。 */
  subWireless: () => (
    <>
      {line("M5.6 7.6a9 9 0 0 1 12.8 0M8.4 10.6a5 5 0 0 1 7.2 0")}
      {line("M6.2 18h3M14.8 18h3")}
      {dot(12, 13.8, 1.6, "yellow")}
      {box(9.2, 16.2, 5.6, 3.6, "solid", 0.9)}
      {dot(4.2, 18, 2, "light")}
      {dot(19.8, 18, 2, "light")}
    </>
  ),

  // ---- 架构图 ----
  /** 系统架构图：带标题栏的系统边界，里面是连着的几个模块。 */
  subSystem: () => (
    <>
      {box(3, 4, 18, 16, "white", 1.5)}
      <path
        d="M4.5 4h15A1.5 1.5 0 0 1 21 5.5V8.2H3V5.5A1.5 1.5 0 0 1 4.5 4Z"
        className={TONE.light}
      />
      {line("M11.2 12.1h2.2M8.3 14.2v1H12v1M16.3 14.2v1H12")}
      {box(5.4, 10, 5.8, 4.2, "light", 0.8)}
      {box(13.4, 10, 5.8, 4.2, "light", 0.8)}
      {box(9.1, 16.2, 5.8, 3.2, "solid", 0.8)}
    </>
  ),
  /** 分层架构图：一层压着一层，最底下是地基。 */
  subLayered: () => (
    <>
      {box(4, 3.6, 16, 4.4, "light", 1)}
      {box(4, 9.8, 16, 4.4, "light", 1)}
      {box(4, 16, 16, 4.4, "solid", 1)}
      {line("M6.4 5.8h4M6.4 12h5.2")}
    </>
  ),
  /** 微服务架构图：一个入口，后面带一片小服务。 */
  subMicroservice: () => (
    <>
      {line("M7.6 12h2M9.6 7.2v9.6M9.6 7.2h1.6M9.6 16.8h1.6M15.8 7.2h1.4M15.8 16.8h1.4")}
      {box(2.6, 9.4, 5, 5.2, "solid", 1)}
      {box(11.2, 4.9, 4.6, 4.6, "light", 0.8)}
      {box(17.2, 4.9, 4.6, 4.6, "light", 0.8)}
      {box(11.2, 14.5, 4.6, 4.6, "light", 0.8)}
      {box(17.2, 14.5, 4.6, 4.6, "yellow", 0.8)}
    </>
  ),
  /** 部署架构图：立体的设备节点，里面装着制品；旁边的安装包正部署进去。 */
  subDeployment: () => (
    <>
      {line("M16.8 8.4h-2.2")}
      {line("M14.6 6.9 13 8.4 14.6 9.9")}
      <path d="M3.6 9.6 7 6.2h9.2l-3.4 3.4Z" className={TONE.light} />
      <path d="M12.8 9.6l3.4-3.4v9.2l-3.4 3.4Z" className={TONE.solid} />
      {box(3.6, 9.6, 9.2, 9.2, "white", 0.6)}
      {box(5.8, 12.4, 4.8, 3.6, "light", 0.5)}
      {box(17.2, 3.2, 4.4, 5.4, "light", 0.6)}
      {line("M18.4 5h2M18.4 7h1.4")}
    </>
  ),
  /** 云架构图：云里跑着两个服务。 */
  subCloud: () => (
    <>
      <path
        d="M6.6 19.6A4.4 4.4 0 0 0 5.8 10.87A6.2 6.2 0 1 1 18.2 10.87A4.4 4.4 0 0 1 17.4 19.6Z"
        className={TONE.light}
      />
      {box(8.2, 10.8, 3.2, 3.2, "solid", 0.6)}
      {box(12.8, 10.8, 3.2, 3.2, "yellow", 0.6)}
    </>
  ),

  // ---- 常用图示 ----
  /** 清单与表格：带表头的表格，左列是项目符号。 */
  subList: () => (
    <>
      {box(3, 4.5, 18, 16, "white", 1.2)}
      {line("M3 8.5h18M3 12.5h18M3 16.5h18M12.5 8.5v12")}
      <path
        d="M4.2 4.5h15.6a1.2 1.2 0 0 1 1.2 1.2v2.8H3V5.7a1.2 1.2 0 0 1 1.2-1.2Z"
        className={TONE.solid}
      />
      {dot(6.2, 10.5, 0.8)}
      {dot(6.2, 14.5, 0.8)}
      {dot(6.2, 18.5, 0.8, "yellow")}
      {line("M14.6 10.5h4.2M14.6 14.5h3M14.6 18.5h4.2")}
    </>
  ),
  /** 时间线：一根轴，里程碑上下交错。 */
  subTimeline: () => (
    <>
      {line("M2.8 12h18.4M6.4 9.9V7.8M17.6 14.1v2.1")}
      {box(3.6, 4.2, 5.6, 3.6, "light", 0.8)}
      {box(14.8, 16.2, 5.6, 3.6, "light", 0.8)}
      {dot(6.4, 12, 2.1, "solid")}
      {dot(12, 12, 2.1, "yellow")}
      {dot(17.6, 12, 2.1, "light")}
    </>
  ),
  /** 概念图：椭圆的概念一级级连下去。 */
  subConcept: () => (
    <>
      {line("M9.6 7.9 7.4 11M14.4 7.9 16.6 11M7.6 15.4 9.8 17.6M16.4 15.4 14.2 17.6")}
      <ellipse cx="12" cy="5.6" rx="4.8" ry="2.9" className={TONE.solid} />
      <ellipse cx="5.8" cy="13.4" rx="3.8" ry="2.6" className={TONE.light} />
      <ellipse cx="18.2" cy="13.4" rx="3.8" ry="2.6" className={TONE.light} />
      <ellipse cx="12" cy="19.6" rx="4.2" ry="2.5" className={TONE.yellow} />
    </>
  ),
  /** 金字塔图：三层的金字塔。 */
  subPyramid: () => (
    <>
      <path d="M12 3 15.4 9.6H8.6Z" className={TONE.yellow} />
      <path d="M8 10.8h8l3.1 4.2H4.9Z" className={TONE.light} />
      <path d="M5.3 16.2h13.4l2.5 4.8H2.8Z" className={TONE.solid} />
    </>
  ),
  /** 漏斗图：三段的漏斗。 */
  subFunnel: () => (
    <>
      <path d="M3.5 3.5h17l-5.6 7h-5.8Z" className={TONE.light} />
      <path d="M9.3 10.8h5.4l-1.2 4.8h-3Z" className={TONE.solid} />
      <path d="M10.9 16h2.2v5h-2.2Z" className={TONE.yellow} />
    </>
  ),
  /** 鱼骨图：一根脊柱，斜着的骨头指向它。 */
  subFishbone: () => (
    <>
      {line("M3 12.6h15.2")}
      {line("M6.4 12.6 9.8 5.8M11.2 12.6 14.6 5.8M7.6 12.6 11 19.4M12.4 12.6 15.8 19.4")}
      <path d="M17.6 8.6 22 12.6 17.6 16.6Z" className={TONE.solid} />
      {dot(3, 12.6, 1.6, "yellow")}
    </>
  ),
  /** 看板：三列，列里贴着卡片。 */
  subKanban: () => (
    <>
      {box(2.8, 3.6, 5.4, 17, "light", 1)}
      {box(9.4, 3.6, 5.4, 17, "light", 1)}
      {box(16, 3.6, 5.4, 17, "light", 1)}
      {box(4, 5.6, 3, 3.6, "solid", 0.5)}
      {box(10.6, 5.6, 3, 3.6, "white", 0.5)}
      {box(10.6, 10.4, 3, 3.6, "white", 0.5)}
      {box(17.2, 5.6, 3, 3.6, "yellow", 0.5)}
      {box(17.2, 10.4, 3, 3.6, "white", 0.5)}
    </>
  ),

  // ---- 图表 ----
  /** 柱状图：坐标轴上是分组的柱子。 */
  subBar: () => (
    <>
      {line("M4 3.5v17h17")}
      {box(5.8, 14.6, 2.6, 5.9, "light", 0.5)}
      {box(9.8, 10.2, 2.6, 10.3, "solid", 0.5)}
      {box(14.2, 12.4, 2.6, 8.1, "light", 0.5)}
      {box(18.2, 16, 2.6, 4.5, "yellow", 0.5)}
    </>
  ),
  /** 饼图：切出一角高亮。 */
  subPie: () => (
    <>
      <circle cx="12" cy="12" r="8.5" className={TONE.light} />
      <path d="M12 12V3.5A8.5 8.5 0 0 1 20.5 12Z" className={TONE.yellow} />
      {line("M12 3.5V12h8.5")}
    </>
  ),
  /** 折线图：坐标轴上两条折线，高的那条带着数据点。 */
  subLine: () => (
    <>
      {line("M4 3.5v17h16.5")}
      <path d="M6.6 18.2 10.4 15.6 13.8 17 20 13" className="stroke-icon-blue-light" />
      {line("M6.6 15.4 10.4 9.6 13.8 12.8 20 6.2")}
      {dot(6.6, 15.4, 1.4)}
      {dot(10.4, 9.6, 1.4, "yellow")}
      {dot(13.8, 12.8, 1.4)}
      {dot(20, 6.2, 1.4)}
    </>
  ),
  /** 甘特图：时间刻度下面是错开的任务条。 */
  subGantt: () => (
    <>
      {line("M3.5 5.5h17M8 4.4v2.2M12.5 4.4v2.2M17 4.4v2.2")}
      {box(3.5, 9, 7.5, 3.2, "solid", 0.8)}
      {box(8, 13.6, 9, 3.2, "light", 0.8)}
      {box(13.5, 18.2, 7, 3.2, "yellow", 0.8)}
    </>
  ),
  /** 对比图：一架天平。 */
  subCompare: () => (
    <>
      {line("M12 5v14.5M7.6 19.5h8.8M4.6 7.6h14.8")}
      {line("M4.6 7.6 12 5l7.4 2.6")}
      {line("M4.6 7.6 1.6 13.2M4.6 7.6 7.6 13.2M19.4 7.6 16.4 13.2M19.4 7.6 22.4 13.2")}
      <path d="M1.6 13.2a3 3 0 0 0 6 0Z" className={TONE.light} />
      <path d="M16.4 13.2a3 3 0 0 0 6 0Z" className={TONE.solid} />
      {dot(12, 4.6, 1.4, "yellow")}
    </>
  ),
} satisfies Record<string, IconDraw>;
