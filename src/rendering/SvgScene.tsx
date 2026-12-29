import { memo } from "react";
import { useTranslation } from "react-i18next";
import { useImageAsset } from "@/lib/imageSources";
import { CardImage, ImageNode } from "./ImageNode";
import { ExpandedNotes, MetaBadges } from "./MetaBadges";
import type { PaintFrame } from "./paintFrame";
import type { RenderItem } from "@/lib/types/bindings/RenderItem";
// ---------------------------------------------------------------------------
// 场景渲染：几何全部由 Rust 算好（渲染项），这里只把字段设置到 SVG 节点上
// ---------------------------------------------------------------------------

/** 图形路径的变换（含镜像）；文字行不镜像，保持可读。页面导航器的缩略图也按它摆。 */
export function itemTransform(item: RenderItem, withFlip: boolean): string {
  return `translate(${item.x} ${item.y})${itemLocalTransform(item, withFlip)}`;
}

/** 元素框内的变换：绕中心旋转 + 镜像，不含位移。 */
function itemLocalTransform(item: RenderItem, withFlip: boolean): string {
  let transform = "";
  if (item.rotation !== 0) {
    transform += ` rotate(${item.rotation} ${item.width / 2} ${item.height / 2})`;
  }
  if (withFlip) {
    if (item.flip_h) transform += ` translate(${item.width} 0) scale(-1 1)`;
    if (item.flip_v) transform += ` translate(0 ${item.height}) scale(1 -1)`;
  }
  return transform;
}

/** 元素阴影滤镜的 id（同一页里每个带阴影的元素一个滤镜，定义在页面 `<defs>` 里）。 */
const shadowFilterId = (id: string) => `canvas-shadow-${id}`;

/** 元素图案 / 纹理填充的 id 与透视阴影淡出渐变的 id（同样定义在页面 `<defs>` 里）。 */
const patternIdOf = (id: string) => `canvas-pattern-${id}`;
const fadeIdOf = (id: string) => `canvas-fade-${id}`;

/**
 * 元素阴影的 SVG 滤镜，按种类三块（与引擎导出 `shadow_filter` 同一份结构，改那边要同步改这里）：
 * - 向外投影：轮廓副本单独偏移、模糊，滤镜区域按图形包围盒放宽（大阴影不被裁）。
 * - 内阴影：图形剪影模糊、朝偏移方向挪开，再用原图形减出贴内侧的一圈，染阴影色裁回去。
 * - 透视阴影：只做模糊（压扁与错开在副本的变换上）；区域按绝对坐标给，很扁的剪影按
 *   百分比会被裁掉。
 */
function ShadowFilter({ item }: { item: RenderItem }) {
  const shadow = item.shadow;
  if (!shadow) return null;
  const kind = shadow.shadow_kind ?? "outer";
  if (kind === "inner" && item.shadow_transform) {
    return (
      <>
        <filter id={shadowFilterId(item.id)} x="-100%" y="-100%" width="300%" height="300%">
          <feOffset dx={shadow.offset_x} dy={shadow.offset_y} />
          <feGaussianBlur stdDeviation={shadow.blur / 2} />
        </filter>
        <mask id={`rim-${item.id}`} maskUnits="userSpaceOnUse" x="-100%" y="-100%" width="300%" height="300%">
          <rect x="-100%" y="-100%" width="300%" height="300%" fill="white" />
          <g filter={`url(#${shadowFilterId(item.id)})`}>
            <path d={item.path ?? undefined} transform={item.shadow_transform + itemLocalTransform(item, true)} fill="black" />
          </g>
        </mask>
      </>
    );
  }
  if (kind === "inner") {
    return (
      <filter
        id={shadowFilterId(item.id)}
        x="-50%"
        y="-50%"
        width="200%"
        height="200%"
        colorInterpolationFilters="sRGB"
      >
        <feGaussianBlur in="SourceAlpha" stdDeviation={shadow.blur / 2} result="blur" />
        <feOffset in="blur" dx={shadow.offset_x} dy={shadow.offset_y} result="shift" />
        <feComposite
          in="SourceAlpha"
          in2="shift"
          operator="arithmetic"
          k1={0}
          k2={1}
          k3={-1}
          k4={0}
          result="rim"
        />
        <feFlood floodColor={shadow.color} floodOpacity={shadow.opacity} result="ink" />
        <feComposite in="ink" in2="rim" operator="in" result="shade" />
        <feComposite in="shade" in2="SourceGraphic" operator="over" />
      </filter>
    );
  }
  if (kind === "perspective") {
    // 算不出副本时（不该发生）退回一个足够大的区域，模糊至少不会被裁光
    const region = item.perspective?.region;
    const x = region?.min_x ?? -100;
    const y = region?.min_y ?? -100;
    const width = region ? region.max_x - region.min_x : item.width + 200;
    const height = region ? region.max_y - region.min_y : item.height + 200;
    return (
      <filter
        id={shadowFilterId(item.id)}
        filterUnits="userSpaceOnUse"
        x={x}
        y={y}
        width={width}
        height={height}
      >
        <feGaussianBlur stdDeviation={shadow.blur / 2} />
      </filter>
    );
  }
  return (
    <filter
      id={shadowFilterId(item.id)}
      // 滤镜区域默认只比图形大一成，大阴影会被裁掉：按图形包围盒放宽
      x="-100%"
      y="-100%"
      width="300%"
      height="300%"
    >
      <feOffset dx={shadow.offset_x} dy={shadow.offset_y} />
      <feGaussianBlur stdDeviation={shadow.blur / 2} />
    </filter>
  );
}

/** 元素渐变填充的 id（每个渐变填充的元素一份，定义在页面 `<defs>` 里）。 */
const gradientIdOf = (id: string) => `canvas-gradient-${id}`;

/** 渐变填充的 SVG 定义：端点是元素局部坐标（引擎按 CSS 线性渐变的规则算好），旋转 / 镜像跟着元素走。 */
function GradientDef({ item, line = false }: { item: RenderItem; line?: boolean }) {
  const gradient = line ? item.stroke_gradient : item.gradient;
  if (!gradient || (!line && item.fill === null)) return null;
  return (
    <linearGradient
      id={line ? `canvas-ink-${item.id}` : gradientIdOf(item.id)}
      gradientUnits="userSpaceOnUse"
      x1={gradient.x1}
      y1={gradient.y1}
      x2={gradient.x2}
      y2={gradient.y2}
    >
      <stop offset="0" stopColor={gradient.from} />
      <stop offset="1" stopColor={gradient.to} />
    </linearGradient>
  );
}

/** 图案 / 纹理填充的 SVG 定义（与引擎导出 `pattern_def` 同一份结构）：背景色铺一块矩形，
 *  前景的描边按线宽归并成几条路径、填充并成一条。单元是 `userSpaceOnUse`，跟着图形走。 */
function ImagePattern({ item }: { item: RenderItem }) {
  const pic = item.image_fill;
  const asset = useImageAsset(pic ? "asset:" + pic.asset_id : null);
  if (!pic || !asset || !item.image_fill_rect) return null;
  const [x,y,width,height] = item.image_fill_rect;
  return (
    <pattern id={patternIdOf(item.id)} patternUnits="userSpaceOnUse"
      width={pic.fit === "tile" ? width : item.width} height={pic.fit === "tile" ? height : item.height}>
      <image href={asset.data_url} x={x} y={y} width={width} height={height} preserveAspectRatio="none" />
    </pattern>
  );
}

function PatternDef({ item }: { item: RenderItem }) {
  const paint = item.pattern;
  if (!paint) return null;
  const fills: string[] = [];
  const strokes: Array<{ width: number; paths: string[] }> = [];
  for (const shape of paint.shapes) {
    if (shape.stroke === null) {
      fills.push(shape.d);
    } else {
      const group = strokes.find((candidate) => candidate.width === shape.stroke);
      if (group) group.paths.push(shape.d);
      else strokes.push({ width: shape.stroke, paths: [shape.d] });
    }
  }
  return (
    <pattern
      id={patternIdOf(item.id)}
      patternUnits="userSpaceOnUse"
      width={paint.width}
      height={paint.height}
    >
      <rect width={paint.width} height={paint.height} fill={paint.background} />
      {fills.length > 0 && <path d={fills.join("")} fill={paint.foreground} />}
      {strokes.map((group) => (
        <path
          key={group.width}
          d={group.paths.join("")}
          fill="none"
          stroke={paint.foreground}
          strokeWidth={group.width}
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      ))}
    </pattern>
  );
}

/** 透视阴影副本的淡出渐变：贴着图形的一端是阴影色（带不透明度），伸得远的一端透明
 *  （端点在副本自己的坐标系里，引擎算好）。 */
function FadeDef({ item }: { item: RenderItem }) {
  const perspective = item.perspective;
  const shadow = item.shadow;
  if (!perspective || !shadow) return null;
  return (
    <linearGradient
      id={fadeIdOf(item.id)}
      gradientUnits="userSpaceOnUse"
      x1={perspective.x1}
      y1={perspective.y1}
      x2={perspective.x2}
      y2={perspective.y2}
    >
      <stop offset="0" stopColor={shadow.color} stopOpacity={shadow.opacity} />
      <stop offset="1" stopColor={shadow.color} stopOpacity={0} />
    </linearGradient>
  );
}

/** 元素在页面 `<defs>` 里要的定义（阴影滤镜、渐变、淡出、图案）：画布与幻灯片演示共用一份。 */
export function ItemDefs({ item }: { item: RenderItem }) {
  return (
    <>
      <ShadowFilter item={item} />
      <GradientDef item={item} />
      {item.stroke_gradient && <GradientDef item={item} line />}
      <FadeDef item={item} />
      {item.image_fill ? <ImagePattern item={item} /> : <PatternDef item={item} />}
    </>
  );
}

/** 连接线的命中区宽度（屏幕 px）：线本身很细，垫一条透明宽线才好点中。 */
const CONNECTOR_HIT_WIDTH = 12;
/** 单个元素的渲染节点。`data-element-id` 是前端识别点中元素的唯一依据。
 *  `hideText`：双击编辑期间文字由 HTML 覆盖层显示，这里的文字行先藏起来。
 *  `hitInterior`：在节点内部垫一块透明的命中区（已选中且无填充的图形用）——外观不变，但能从图形内部按下、拖动。 */
export function ItemNode({
  item,
  zoom,
  hideText,
  hitInterior = false,
  showMeta = false,
  showNote = true,
}: {
  item: RenderItem;
  zoom: number;
  hideText: boolean;
  hitInterior?: boolean;
  /** 画链接 / 注释角标（只有编辑器画布要；幻灯片演示不画）。 */
  showMeta?: boolean;
  showNote?: boolean;
}) {
  const { t } = useTranslation();
  const shapeTransform = itemTransform(item, true);
  const textTransform = itemTransform(item, false);
  // 填充：单色是色值，渐变 / 图案指向 <defs> 里的定义（图案时 `fill` 是背景色，整块引用单元）；
  // 填充 / 线条的透明度不是 1 时才写属性
  const fillPaint = item.pattern || item.image_fill
    ? `url(#${patternIdOf(item.id)})`
    : item.gradient && item.fill !== null
      ? `url(#${gradientIdOf(item.id)})`
      : (item.fill ?? "none");
  const fillOpacity = item.fill_opacity !== 1 ? item.fill_opacity : undefined;
  const strokeOpacity = item.stroke_opacity !== 1 ? item.stroke_opacity : undefined;
  const ink = item.stroke_gradient ? `url(#canvas-ink-${item.id})` : item.stroke;
  const border = item.stroke_outline ? "transparent" : ink;
  const outline = (transform:string) => item.stroke_outline && (
    <path d={item.stroke_outline} transform={transform} fill={ink} fillRule="evenodd" fillOpacity={strokeOpacity} stroke="none" />
  );
  const pathProps = {
    d: item.path ?? undefined,
    fill: fillPaint,
    fillOpacity,
    stroke: border,
    strokeOpacity,
    strokeWidth: item.stroke_width,
    strokeDasharray: item.stroke_dasharray ?? undefined,
    strokeLinejoin: "round" as const,
    strokeLinecap: item.line_cap ?? ("round" as const),
  };
  // 只对投影副本做模糊。图片本身保持清晰，剪影不参与拾取。
  const inner = item.shadow?.shadow_kind === "inner" && !item.shadow_transform;
  const rim = item.path && item.shadow?.shadow_kind === "inner" && item.shadow_transform && (
    <g pointerEvents="none" transform={`translate(${item.x} ${item.y})`} mask={`url(#rim-${item.id})`}>
      <path d={item.path} transform={itemLocalTransform(item,true)} fill={item.shadow.color} fillOpacity={item.shadow.opacity} />
    </g>
  );
  const projection = item.path && item.shadow && !inner && !rim && (item.perspective ? (
    <g
      pointerEvents="none"
      transform={`translate(${item.x} ${item.y})`}
      filter={`url(#${shadowFilterId(item.id)})`}
    >
      <g transform={`matrix(${item.perspective.matrix})`}>
        <path
          d={item.path}
          fill={`url(#${fadeIdOf(item.id)})`}
          stroke={`url(#${fadeIdOf(item.id)})`}
          strokeWidth={item.stroke_width}
          strokeLinejoin="round"
          strokeLinecap="round"
          transform={itemLocalTransform(item, true)}
        />
      </g>
    </g>
  ) : (
    <g
      pointerEvents="none"
      transform={`translate(${item.x} ${item.y})`}
      filter={`url(#${shadowFilterId(item.id)})`}
    >
      <path d={item.path} fill={item.shadow.color} fillOpacity={item.shadow.opacity}
        stroke="none" transform={(item.shadow_transform ?? "") + itemLocalTransform(item, true)} />
    </g>
  ));
  if (item.kind === "image") {
    // 图片：位图 + 边框（没有填充、没有文字），见 ImageNode
    return (
      <g data-element-id={item.id}>
        {projection}
        <ImageNode
          ink={ink}
          item={item}
          shapeTransform={shapeTransform}
          localTransform={itemLocalTransform(item, true)}
          shadowFilter={inner ? shadowFilterId(item.id) : null}
        />
        {rim}
        {showMeta && <MetaBadges item={item} zoom={zoom} showNote={showNote} />}
      </g>
    );
  }
  // 文本框的底与边框：没有填充时垫一块透明的（放大命中区），有线就照画
  const boxStroke = item.stroke_width > 0 && item.stroke_opacity > 0;
  const boxProps = {
    x: 0,
    y: 0,
    width: item.width,
    height: item.height,
    transform: textTransform,
    fill: item.fill === null ? "transparent" : fillPaint,
    fillOpacity,
    stroke: boxStroke ? border : "none",
    strokeOpacity,
    strokeWidth: boxStroke ? item.stroke_width : undefined,
    strokeLinecap: item.line_cap,
    strokeDasharray: boxStroke ? (item.stroke_dasharray ?? undefined) : undefined,
  };
  return (
    <g data-element-id={item.id}>
      {/* 已选中且无填充的图形：轮廓以内垫一块透明命中区。没填充时内部点不中（引擎也只认描边），
          从图形里面就拖不动它；这块不描边、全透明，除了能点中什么都没画出来 */}
      {(hitInterior || item.table_cell) && item.path && (
        <path
          data-hit="interior"
          d={item.path}
          transform={shapeTransform}
          fill="transparent"
          stroke="none"
          pointerEvents="all"
        />
      )}
      {/* 连接线很细：垫一条透明的宽线放大命中区；文本框同理垫一块透明底 */}
      {item.path && item.kind === "connector" && (
        <path
          d={item.path}
          transform={shapeTransform}
          fill="none"
          stroke="transparent"
          strokeWidth={CONNECTOR_HIT_WIDTH / zoom}
        />
      )}
      {item.kind === "text" && <rect data-text-box {...boxProps} />}
      {projection}
      {item.path && inner && (
        // 内阴影：滤镜挂在外层组上（坐标系只平移、不旋转），投影方向不随图形旋转
        <g transform={`translate(${item.x} ${item.y})`} filter={`url(#${shadowFilterId(item.id)})`}>
          <path {...pathProps} transform={itemLocalTransform(item, true)} />
          {outline(itemLocalTransform(item, true))}
        </g>
      )}
      {item.path && !inner && (
        // 没有阴影，或阴影已经画在投影副本上：图形自己照常画（位移写在路径上）
        <path {...pathProps} transform={shapeTransform} />
      )}
      {rim}
      {(!inner || !item.path) && outline(item.kind === "text" ? textTransform : shapeTransform)}
      {/* 形状的细节线（分隔线、折角）：只描边，跟随图形的位移、旋转与镜像 */}
      {item.photo_rect && <CardImage item={item} transform={shapeTransform} />}
      {item.detail_path && (
        <path
          d={item.detail_path}
          transform={shapeTransform}
          fill="none"
          stroke={ink}
          strokeOpacity={strokeOpacity}
          strokeWidth={item.stroke_width}
          strokeDasharray={item.stroke_dasharray ?? undefined}
          strokeLinejoin="round"
          strokeLinecap={item.line_cap ?? "round"}
        />
      )}
      {item.marker_path && (
        <path
          d={item.marker_path}
          transform={shapeTransform}
          fill={ink}
          fillOpacity={strokeOpacity}
          stroke="none"
        />
      )}
      {!hideText && renderItemText(item,textTransform)}
      {/* 折叠组的占位框：标签按界面语言写（引擎只给组与数量），只在编辑器画布画——演示、打印、
          导出里只有那个中性的虚线框，不带界面文字 */}
      {showMeta && item.placeholder && (
        <text
          data-placeholder-label
          x={item.width / 2}
          y={item.height / 2}
          transform={shapeTransform}
          textAnchor="middle"
          dominantBaseline="central"
          fontSize={12}
          className="fill-muted-foreground"
          pointerEvents="none"
        >
          {t("editor.groupPlaceholder", { count: item.placeholder.count })}
        </text>
      )}
      {/* 链接 / 注释角标：画在元素组里，点角标等于点元素 */}
      {showMeta && <MetaBadges item={item} zoom={zoom} showNote={showNote} />}
    </g>
  );
}

/** 文字使用引擎排版的局部坐标。固定标题时只移动视图，不创建第二份图形。 */
export function renderItemText(item: RenderItem, textTransform: string) {
  return item.text.map((line, index) => (
          <g
            key={index}
            transform={
              line.rotation == null
                ? undefined
                : `${textTransform} rotate(${line.rotation} ${line.x} ${line.y})`
            }
          >
            {/* 高光色块：垫在文字下面，跟着文字的位移与对齐 */}
            {line.highlight && (
              <rect
                data-text-highlight
                x={line.highlight.min_x}
                y={line.highlight.min_y}
                width={line.highlight.max_x - line.highlight.min_x}
                height={line.highlight.max_y - line.highlight.min_y}
                fill={line.style.highlight ?? "none"}
                transform={line.rotation == null ? textTransform : undefined}
              />
            )}
            <text
              x={line.x}
              y={line.y}
              // 上标 / 下标：基线位移向上为正，SVG 的 dy 向下为正
              dy={line.baseline_shift !== 0 ? -line.baseline_shift : undefined}
              transform={line.rotation == null ? textTransform : undefined}
              fontFamily={line.style.font_family}
              fontSize={line.style.font_size}
              fill={line.style.color}
              fontWeight={line.style.bold ? "bold" : undefined}
              fontStyle={line.style.italic ? "italic" : undefined}
              // 下划线与删除线可以同时有；都没有就不写（CSS 的 text-decoration 多个值用空格隔开）
              textDecoration={
                [
                  line.style.underline && "underline",
                  line.style.strike && "line-through",
                  line.style.overline && "overline",
                ]
                  .filter(Boolean)
                  .join(" ") || undefined
              }
              textAnchor="start"
              dominantBaseline="central"
            >
              {line.content}
            </text>
          </g>
        ));
}

const CanvasItem = memo(ItemNode);
const CanvasDefs = memo(ItemDefs);

export const SvgScene = memo(function SvgScene({ frame, metadataOnly, contentOnly }: { frame: PaintFrame; metadataOnly?: boolean; contentOnly?: boolean }) {
  const { visible, zoom, editing, selected, expandedNotes, dimmed, showNote } = frame;
  return (
    <>
      {!metadataOnly && <defs>
        {visible.map((item) =>
          item.shadow || item.gradient || item.stroke_gradient || item.image_fill || item.pattern || item.perspective ? (
            <CanvasDefs key={item.id} item={item} />
          ) : null,
        )}
      </defs>}
      <g data-canvas="content" className={dimmed ? "opacity-20" : undefined}>
        {metadataOnly ? visible.map((item) =>
          item.attachments?.length || item.link || (item.note && showNote) ? (
            <g key={item.id} data-element-id={item.id} transform={itemTransform(item, false)}>
              <MetaBadges item={item} zoom={zoom} showNote={showNote} />
            </g>
          ) : null
        ) : visible.map((item) => (
          <CanvasItem
            key={item.id}
            item={item}
            zoom={zoom}
            hideText={item.id === editing}
            hitInterior={item.kind === "shape" && item.fill === null && selected.has(item.id)}
            showMeta={!contentOnly}
            showNote={showNote}
          />
        ))}
        {!contentOnly && expandedNotes && <ExpandedNotes items={expandedNotes} zoom={zoom} />}
      </g>
    </>
  );
});
