//! 单次批量布线和求交使用的只读包围盒树。按原下标返回候选，
//! 保持等距障碍、跨线归属的优先级。长线和容器各存一份。
use super::Bounds;

#[derive(Debug)]
struct Node {
    area: Bounds,
    start: usize,
    end: usize,
    children: Option<[usize; 2]>,
}

#[derive(Debug)]
pub(crate) struct BoxIndex {
    entries: Vec<(usize, Bounds)>,
    nodes: Vec<Node>,
}

impl BoxIndex {
    pub fn new(entries: Vec<(usize, Bounds)>) -> Self {
        let mut tree = Self {
            entries,
            nodes: Vec::new(),
        };
        if !tree.entries.is_empty() {
            tree.split(0, tree.entries.len());
        }
        tree
    }

    fn split(&mut self, start: usize, end: usize) -> usize {
        let slice = &mut self.entries[start..end];
        let area = slice.iter().map(|e| e.1).reduce(Bounds::union).unwrap();
        let idx = self.nodes.len();
        self.nodes.push(Node {
            area,
            start,
            end,
            children: None,
        });
        if slice.len() > 8 {
            let mid = slice.len() / 2;
            let horizontal = area.width() >= area.height();
            let key = |b: Bounds| {
                if horizontal {
                    b.min_x + b.max_x
                } else {
                    b.min_y + b.max_y
                }
            };
            slice.select_nth_unstable_by(mid, |a, b| key(a.1).total_cmp(&key(b.1)));
            let left = self.split(start, start + mid);
            let right = self.split(start + mid, end);
            self.nodes[idx].children = Some([left, right]);
        }
        idx
    }

    pub fn query(&self, window: Bounds) -> Vec<(usize, Bounds)> {
        let mut results = Vec::new();
        if !self.nodes.is_empty() {
            self.visit(0, window, &mut results);
            results.sort_unstable_by_key(|e| e.0);
        }
        results
    }

    fn visit(&self, index: usize, window: Bounds, results: &mut Vec<(usize, Bounds)>) {
        let n = &self.nodes[index];
        if !n.area.intersects(window) {
            return;
        }
        if let Some(children) = n.children {
            for child in children {
                self.visit(child, window, results);
            }
        } else {
            results.extend(
                self.entries[n.start..n.end]
                    .iter()
                    .filter(|e| e.1.intersects(window))
                    .copied(),
            );
        }
    }
}

#[test]
fn ordered_candidates_match_scan_with_degenerate_and_long_segments() {
    let entries: Vec<_> = (0..300)
        .map(|i| {
            (
                i,
                Bounds::from_rect(
                    (i % 20) as f64 * 9.,
                    (i / 20) as f64 * 8.,
                    if i % 3 == 0 { 600. } else { 0. },
                    if i % 2 == 0 { 3. } else { 0. },
                ),
            )
        })
        .collect();
    let index = BoxIndex::new(entries.clone());
    for &(_, b) in &entries {
        let scan: Vec<_> = entries
            .iter()
            .filter(|e| e.1.intersects(b))
            .copied()
            .collect();
        assert_eq!(index.query(b), scan);
    }
}
