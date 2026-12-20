//! 分层布局（Sugiyama 框架的精简版）：分层、层内排序（重心法，长边用虚拟节点穿过中间层）、
//! 坐标（优先级法：上下各扫一遍取平均）。
//!
//! 全部在「规范坐标」里算：横轴是层内方向，纵轴是流向（自上而下）。图的方向（上 / 下 / 左 / 右）
//! 由调用方把这里的框映射过去，本模块不关心。

/// 同一层里相邻成员之间的间距（pt）。
const NODE_GAP: f64 = 40.0;
/// 相邻两层之间的间距（pt）：连线标注放在这一段里，要比一行文字高。
const LAYER_GAP: f64 = 56.0;
/// 排序的扫描轮数（一轮 = 自上而下 + 自下而上），取交叉最少的那一次。
const SWEEPS: usize = 4;
/// 坐标松弛的轮数。
const RELAX_PASSES: usize = 2;

/// 分层布局的结果（规范坐标）。
pub(crate) struct Layered {
    /// 每个成员的框 `(x, y, w, h)`；没有边的成员也有一份。
    pub boxes: Vec<(f64, f64, f64, f64)>,
    /// 全部内容的外接尺寸。
    pub size: (f64, f64),
}

/// 给一个作用域里的成员排位置。`sizes[i]` 是第 i 个成员的 `(横向长度, 沿流向的长度)`；
/// `edges` 是成员之间的有向边（下标对），环与自环都能处理。
pub(crate) fn layered(sizes: &[(f64, f64)], edges: &[(usize, usize)]) -> Layered {
    layered_with_gap(sizes, edges, NODE_GAP, LAYER_GAP)
}
pub(crate) fn layered_with_gap(
    sizes: &[(f64, f64)],
    edges: &[(usize, usize)],
    gap: f64,
    layer_gap: f64,
) -> Layered {
    if sizes.is_empty() {
        return Layered {
            boxes: Vec::new(),
            size: (0.0, 0.0),
        };
    }
    let count = sizes.len();
    let ranks = assign_ranks(count, edges);

    // 顶点：前 count 个是真实成员，后面是长边穿过中间层时插进来的虚拟节点（尺寸为 0）
    let mut rank: Vec<usize> = ranks;
    let mut width: Vec<f64> = sizes.iter().map(|size| size.0).collect();
    let mut height: Vec<f64> = sizes.iter().map(|size| size.1).collect();
    let mut upper: Vec<Vec<usize>> = vec![Vec::new(); count];
    let mut lower: Vec<Vec<usize>> = vec![Vec::new(); count];
    // 层内最初的顺序：按出现先后（顶点编号）
    let mut sequence: Vec<usize> = (0..count).collect();
    // 只在相邻两层之间的连接（含经过虚拟节点的逐段）：数交叉用
    let mut spans: Vec<(usize, usize)> = Vec::new();
    for &(from, to) in edges {
        if from == to {
            continue;
        }
        // 回边（绕回去的连线）不插虚拟节点：它不顺着流向走
        if rank[to] > rank[from] + 1 {
            let mut prev = from;
            for level in rank[from] + 1..rank[to] {
                let dummy = rank.len();
                rank.push(level);
                width.push(0.0);
                height.push(0.0);
                upper.push(Vec::new());
                lower.push(Vec::new());
                sequence.push(dummy);
                link(&mut upper, &mut lower, prev, dummy);
                spans.push((prev, dummy));
                prev = dummy;
            }
            link(&mut upper, &mut lower, prev, to);
            spans.push((prev, to));
        } else if rank[to] == rank[from] + 1 {
            link(&mut upper, &mut lower, from, to);
            spans.push((from, to));
        } else {
            link(&mut upper, &mut lower, from, to);
        }
    }
    let levels = rank.iter().copied().max().unwrap_or(0) + 1;
    let mut layers: Vec<Vec<usize>> = vec![Vec::new(); levels];
    for v in 0..rank.len() {
        layers[rank[v]].push(v);
    }
    for layer in &mut layers {
        layer.sort_by_key(|&v| sequence[v]);
    }

    // 层内排序：重心法上下扫几轮，留交叉最少的那一份
    let mut best = layers.clone();
    let mut best_crossings = crossings(&layers, &spans, &rank);
    for _ in 0..SWEEPS {
        for downward in [true, false] {
            sweep(&mut layers, &rank, &upper, &lower, downward);
            let count = crossings(&layers, &spans, &rank);
            if count < best_crossings {
                best_crossings = count;
                best = layers.clone();
            }
        }
    }

    // 坐标
    let x = coordinates(&best, &width, &upper, &lower, gap);
    let mut y = vec![0.0; rank.len()];
    let mut top = 0.0;
    for (index, layer) in best.iter().enumerate() {
        let band = layer.iter().map(|&v| height[v]).fold(0.0, f64::max);
        for &v in layer {
            y[v] = top + (band - height[v]) / 2.0;
        }
        top += band;
        if index + 1 < best.len() {
            top += layer_gap;
        }
    }
    let right = (0..rank.len()).map(|v| x[v] + width[v]).fold(0.0, f64::max);
    Layered {
        boxes: (0..count)
            .map(|v| (x[v], y[v], width[v], height[v]))
            .collect(),
        size: (right, top),
    }
}

fn link(upper: &mut [Vec<usize>], lower: &mut [Vec<usize>], from: usize, to: usize) {
    upper[to].push(from);
    lower[from].push(to);
}

/// 分层：先按深度优先拆掉回边成有向无环图，再取到每个点的最长路径的长度当层号（0 起）。
fn assign_ranks(count: usize, edges: &[(usize, usize)]) -> Vec<usize> {
    let mut out: Vec<Vec<usize>> = vec![Vec::new(); count];
    for &(from, to) in edges {
        if from != to && !out[from].contains(&to) {
            out[from].push(to);
        }
    }
    // 深度优先：指向栈上的点（还在走着的路径上）的边是回边，拆掉
    let mut state = vec![0u8; count]; // 0 没访问、1 在栈上、2 走完
    let mut removed: Vec<(usize, usize)> = Vec::new();
    let mut order: Vec<usize> = Vec::with_capacity(count);
    fn visit(
        v: usize,
        out: &[Vec<usize>],
        state: &mut [u8],
        removed: &mut Vec<(usize, usize)>,
        order: &mut Vec<usize>,
    ) {
        state[v] = 1;
        for &next in &out[v] {
            match state[next] {
                1 => removed.push((v, next)),
                0 => visit(next, out, state, removed, order),
                _ => {}
            }
        }
        state[v] = 2;
        order.push(v);
    }
    for v in 0..count {
        if state[v] == 0 {
            visit(v, &out, &mut state, &mut removed, &mut order);
        }
    }
    // `order` 是后序：反过来就是拓扑序
    let mut ranks = vec![0usize; count];
    for &v in order.iter().rev() {
        for &next in &out[v] {
            if removed.contains(&(v, next)) {
                continue;
            }
            ranks[next] = ranks[next].max(ranks[v] + 1);
        }
    }
    ranks
}

/// 一轮排序：自上而下时每个点按上一层邻居的平均位置排，自下而上时按下一层的。
/// 最外面那一层没有那一侧的邻居，就按另一侧的排。没有邻居的点留在原地（相对顺序不变）。
fn sweep(
    layers: &mut [Vec<usize>],
    rank: &[usize],
    upper: &[Vec<usize>],
    lower: &[Vec<usize>],
    downward: bool,
) {
    let mut position = vec![0usize; rank.len()];
    for layer in layers.iter() {
        for (index, &v) in layer.iter().enumerate() {
            position[v] = index;
        }
    }
    let range: Vec<usize> = if downward {
        (0..layers.len()).collect()
    } else {
        (0..layers.len()).rev().collect()
    };
    for r in range {
        // 看哪一侧的邻居：顺着扫描方向刚排过的那一层；到头了（第一层往下扫 / 最后一层往上扫）换另一侧
        let use_upper = if downward {
            r > 0
        } else {
            r + 1 < layers.len()
        };
        let key = |v: usize| -> f64 {
            let neighbors = if use_upper { &upper[v] } else { &lower[v] };
            if neighbors.is_empty() {
                position[v] as f64
            } else {
                neighbors.iter().map(|&u| position[u] as f64).sum::<f64>() / neighbors.len() as f64
            }
        };
        let mut keyed: Vec<(f64, usize, usize)> = layers[r]
            .iter()
            .map(|&v| (key(v), position[v], v))
            .collect();
        keyed.sort_by(|a, b| a.0.partial_cmp(&b.0).unwrap_or(std::cmp::Ordering::Equal));
        layers[r] = keyed.iter().map(|&(_, _, v)| v).collect();
        for (index, &v) in layers[r].iter().enumerate() {
            position[v] = index;
        }
    }
}

/// 相邻两层之间的交叉数：两条连线在上一层的先后与在下一层的先后相反就算一次。
fn crossings(layers: &[Vec<usize>], spans: &[(usize, usize)], rank: &[usize]) -> usize {
    let mut position = vec![0usize; rank.len()];
    for layer in layers {
        for (index, &v) in layer.iter().enumerate() {
            position[v] = index;
        }
    }
    let mut total = 0;
    // 按上一层的层号分组，组内两两比较
    let mut by_level: Vec<Vec<(usize, usize)>> = vec![Vec::new(); rank.len()];
    for &(from, to) in spans {
        by_level[rank[from]].push((from, to));
    }
    for group in by_level {
        for i in 0..group.len() {
            for j in i + 1..group.len() {
                let (a, b) = group[i];
                let (c, d) = group[j];
                if (position[a] < position[c]) != (position[b] < position[d]) {
                    total += 1;
                }
            }
        }
    }
    total
}

/// 横向坐标（左边线）：自上而下扫一遍（每个点对齐上一层邻居的中位位置），再自下而上扫一遍，
/// 两份取平均后把挤在一起的排开；重复几轮。最后整体平移到最左从 0 开始。
fn coordinates(
    layers: &[Vec<usize>],
    width: &[f64],
    upper: &[Vec<usize>],
    lower: &[Vec<usize>],
    gap: f64,
) -> Vec<f64> {
    let mut x = vec![0.0; width.len()];
    for layer in layers {
        let mut right = f64::NEG_INFINITY;
        for &v in layer {
            x[v] = if right.is_finite() { right + gap } else { 0.0 };
            right = x[v] + width[v];
        }
    }
    for _ in 0..RELAX_PASSES {
        let down = relax(layers, &x, width, upper, true, gap);
        let up = relax(layers, &down, width, lower, false, gap);
        for v in 0..x.len() {
            x[v] = (down[v] + up[v]) / 2.0;
        }
        for layer in layers {
            let mut right = f64::NEG_INFINITY;
            for &v in layer {
                if right.is_finite() {
                    x[v] = x[v].max(right + gap);
                }
                right = x[v] + width[v];
            }
        }
    }
    let min = x.iter().copied().fold(f64::INFINITY, f64::min);
    if min.is_finite() {
        for value in &mut x {
            *value -= min;
        }
    }
    x
}

/// 一个方向的扫描：按扫描顺序逐层把每个点挪到「邻层邻居的中位位置」，同一层里以期望位置为中心
/// 摊开（左压一遍、右压一遍取平均，整块不往一边漂）。没有邻居的点沿用进来的位置。
fn relax(
    layers: &[Vec<usize>],
    x: &[f64],
    width: &[f64],
    neighbors: &[Vec<usize>],
    downward: bool,
    gap: f64,
) -> Vec<f64> {
    let mut next = x.to_vec();
    let range: Vec<usize> = if downward {
        (0..layers.len()).collect()
    } else {
        (0..layers.len()).rev().collect()
    };
    for r in range {
        let layer = &layers[r];
        let count = layer.len();
        // 每个点的期望左边线：邻层邻居的中位位置 − 自己的半边
        let mut desired = vec![0.0; count];
        for (index, &v) in layer.iter().enumerate() {
            let mut centers: Vec<f64> = neighbors[v]
                .iter()
                .map(|&u| next[u] + width[u] / 2.0)
                .collect();
            centers.sort_by(|a, b| a.partial_cmp(b).unwrap_or(std::cmp::Ordering::Equal));
            let center = match centers.len() {
                0 => next[v] + width[v] / 2.0,
                n => centers[(n - 1) / 2] + (centers[n / 2] - centers[(n - 1) / 2]) / 2.0,
            };
            desired[index] = center - width[v] / 2.0;
        }
        // 左压：从左往右至少压住前一个；右压：从右往左至少压住后一个。两份取平均
        let mut left = desired.clone();
        for index in 1..count {
            let previous = layer[index - 1];
            let least = left[index - 1] + width[previous] + gap;
            left[index] = left[index].max(least);
        }
        let mut right = desired;
        for index in (0..count.saturating_sub(1)).rev() {
            let most = right[index + 1] - width[layer[index]] - gap;
            right[index] = right[index].min(most);
        }
        for (index, &v) in layer.iter().enumerate() {
            next[v] = (left[index] + right[index]) / 2.0;
        }
    }
    next
}

#[cfg(test)]
mod tests {
    use super::*;

    fn overlaps(a: (f64, f64, f64, f64), b: (f64, f64, f64, f64)) -> bool {
        let (ax, ay, aw, ah) = a;
        let (bx, by, bw, bh) = b;
        ax < bx + bw && bx < ax + aw && ay < by + bh && by < ay + ah
    }

    #[test]
    fn empty_scope_has_no_size() {
        let laid = layered(&[], &[]);
        assert_eq!(laid.size, (0.0, 0.0));
        assert!(laid.boxes.is_empty());
    }

    #[test]
    fn chain_goes_down_one_layer_at_a_time_and_stays_aligned() {
        let sizes = [(100.0, 40.0), (80.0, 40.0), (120.0, 40.0)];
        let laid = layered(&sizes, &[(0, 1), (1, 2)]);
        assert_eq!(laid.boxes.len(), 3);
        // 后一个在前一个下面（隔一层的间距），并且中线对齐
        for pair in laid.boxes.windows(2) {
            let (a, b) = (pair[0], pair[1]);
            assert!(b.1 >= a.1 + a.3, "{pair:?}");
            assert!(
                (a.0 + a.2 / 2.0 - (b.0 + b.2 / 2.0)).abs() < 1.0,
                "{pair:?}"
            );
        }
        assert_eq!(laid.size, (120.0, 40.0 * 3.0 + LAYER_GAP * 2.0));
    }

    #[test]
    fn siblings_do_not_overlap_and_sit_under_their_parent() {
        // 一个父亲三个孩子：孩子并排，父亲对着孩子的中线
        let sizes = [(100.0, 40.0), (80.0, 40.0), (80.0, 40.0), (80.0, 40.0)];
        let laid = layered(&sizes, &[(0, 1), (0, 2), (0, 3)]);
        for pair in laid.boxes.windows(2) {
            assert!(!overlaps(pair[0], pair[1]), "{pair:?}");
        }
        let (root, kids) = (laid.boxes[0], &laid.boxes[1..]);
        let mid = |kid: (f64, f64, f64, f64)| kid.0 + kid.2 / 2.0;
        let kids_mid = (mid(kids[0]) + mid(kids[2])) / 2.0;
        assert!(
            (mid(root) - kids_mid).abs() < 1.0,
            "{:?} / {kids_mid}",
            mid(root)
        );
        assert!(kids[1].1 >= root.1 + root.3 + LAYER_GAP - 1.0);
    }

    #[test]
    fn a_long_edge_passes_between_the_other_nodes() {
        // 0 → 1 → 2 与 0 → 2（隔着中间层）：长边在中间层占一个虚拟位置，2 与 1 错开排列
        let sizes = [(80.0, 40.0), (80.0, 40.0), (80.0, 40.0)];
        let laid = layered(&sizes, &[(0, 1), (1, 2), (0, 2)]);
        let (a, b, c) = (laid.boxes[0], laid.boxes[1], laid.boxes[2]);
        assert!(b.1 >= a.1 + a.3 && c.1 >= b.1 + b.3, "{a:?} {b:?} {c:?}");
        assert!(!overlaps(a, b) && !overlaps(b, c) && !overlaps(a, c));
        assert!(
            (c.0 - b.0).abs() > 1.0,
            "2 不该和 1 叠在同一列: {b:?} {c:?}"
        );
    }

    #[test]
    fn cycles_and_self_loops_do_not_break_the_ranking() {
        let sizes = [(60.0, 40.0), (60.0, 40.0), (60.0, 40.0)];
        let laid = layered(&sizes, &[(0, 1), (1, 2), (2, 0), (1, 1)]);
        assert_eq!(laid.boxes.len(), 3);
        // 0 → 1 → 2 顺次往下，2 → 0 是回边
        assert!(laid.boxes[1].1 > laid.boxes[0].1 && laid.boxes[2].1 > laid.boxes[1].1);
        for i in 0..3 {
            for j in i + 1..3 {
                assert!(!overlaps(laid.boxes[i], laid.boxes[j]));
            }
        }
    }

    #[test]
    fn isolated_nodes_share_the_first_layer() {
        let sizes = [(60.0, 40.0), (60.0, 40.0)];
        let laid = layered(&sizes, &[]);
        assert_eq!(laid.boxes[0].1, laid.boxes[1].1);
        assert!(laid.boxes[1].0 >= laid.boxes[0].0 + laid.boxes[0].2 + NODE_GAP - 0.5);
    }

    #[test]
    fn layout_starts_at_the_origin() {
        let sizes = [(60.0, 40.0), (60.0, 40.0), (60.0, 40.0), (60.0, 40.0)];
        let laid = layered(&sizes, &[(0, 2), (1, 3)]);
        let min_x = laid.boxes.iter().map(|b| b.0).fold(f64::INFINITY, f64::min);
        assert_eq!(min_x, 0.0);
        assert_eq!(
            laid.boxes.iter().map(|b| b.1).fold(f64::INFINITY, f64::min),
            0.0
        );
        assert_eq!(
            laid.size.0,
            laid.boxes.iter().map(|b| b.0 + b.2).fold(0.0, f64::max)
        );
        assert_eq!(
            laid.size.1,
            laid.boxes.iter().map(|b| b.1 + b.3).fold(0.0, f64::max)
        );
    }
}
