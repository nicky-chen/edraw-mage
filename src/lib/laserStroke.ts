/**
 * 演示激光笔的轨迹：屏幕上按时间记下一串点，画成一条跟着时间淡出的红色曲线。
 * 纯函数（时间由调用方给），单测直接喂带时间戳的点。
 */

export interface LaserPoint {
  x: number;
  y: number;
  /** 记下这个点的时刻（毫秒，`performance.now()`）。 */
  t: number;
}

/** 一个点从画下到淡完的时间（毫秒）。 */
export const LASER_FADE_MS = 1200;
/** 一次最多记这么多点：再多就丢最旧的（够画顺滑的一笔）。 */
export const LASER_MAX_POINTS = 160;
/** 相邻两个采样点至少要隔这么多屏幕像素。 */
const LASER_MIN_SPACING = 2;

/** 加一个采样点（与上一个贴得太近就不加）；超过上限丢最旧的。不改原数组。 */
export function appendLaserPoint(
  points: LaserPoint[],
  x: number,
  y: number,
  t: number,
): LaserPoint[] {
  const last = points[points.length - 1];
  if (last && Math.hypot(x - last.x, y - last.y) < LASER_MIN_SPACING) return points;
  const next = [...points, { x, y, t }];
  return next.length > LASER_MAX_POINTS ? next.slice(next.length - LASER_MAX_POINTS) : next;
}

/** 一段轨迹（平滑后的二次曲线片段）：`d` 是 SVG 路径，`opacity` 随年龄淡出。 */
export interface LaserChunk {
  d: string;
  opacity: number;
}

/** 还没淡完的点（去掉早于 `now - fadeMs` 的，以及还没到 `now` 的）。 */
export function aliveLaserPoints(
  points: readonly LaserPoint[],
  now: number,
  fadeMs = LASER_FADE_MS,
): LaserPoint[] {
  return points.filter((p) => p.t <= now && now - p.t < fadeMs);
}

/**
 * 把活着的点画成平滑片段：每段从「前一点与本点的中点」经本点弯到「本点与后一点的中点」
 * （端点用直线补）；不透明度按本点的年龄线性淡出。点按时间从旧到新。
 */
export function laserChunks(
  points: readonly LaserPoint[],
  now: number,
  fadeMs = LASER_FADE_MS,
): LaserChunk[] {
  const alive = aliveLaserPoints(points, now, fadeMs);
  if (!alive.length) return [];
  const round = (value: number) => Math.round(value * 10) / 10;
  const mid = (a: LaserPoint, b: LaserPoint) => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 });
  const chunks: LaserChunk[] = [];
  for (let i = 0; i < alive.length; i++) {
    const point = alive[i];
    const prev = alive[i - 1];
    const next = alive[i + 1];
    const opacity = Math.max(0, Math.min(1, 1 - (now - point.t) / fadeMs));
    if (opacity <= 0) continue;
    if (prev && next) {
      const from = mid(prev, point);
      const to = mid(point, next);
      chunks.push({
        d: `M${round(from.x)} ${round(from.y)}Q${round(point.x)} ${round(point.y)} ${round(to.x)} ${round(to.y)}`,
        opacity,
      });
    } else if (prev && !next) {
      const from = mid(prev, point);
      chunks.push({
        d: `M${round(from.x)} ${round(from.y)}L${round(point.x)} ${round(point.y)}`,
        opacity,
      });
    } else if (!prev && next) {
      const to = mid(point, next);
      chunks.push({
        d: `M${round(point.x)} ${round(point.y)}L${round(to.x)} ${round(to.y)}`,
        opacity,
      });
    } else {
      // 只有一个点：画一小段（圆头线帽）成一个圆点
      chunks.push({
        d: `M${round(point.x)} ${round(point.y)}L${round(point.x + 0.5)} ${round(point.y)}`,
        opacity,
      });
    }
  }
  return chunks;
}
