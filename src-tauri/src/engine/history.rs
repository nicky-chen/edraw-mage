//! 历史栈：撤销 / 重做。捕获语义对齐 excalidraw 的三档：
//!
//! - 立即入栈（[`History::commit`]）：普通命令——插入、删除、改属性；
//! - 手势不入栈：拖动 / 缩放的过渡帧直接改文档，[`History::end_gesture`] 时整页 diff 落成一步；
//! - 合并入栈（`commit` 带合并键）：连续小步修改（方向键微调）并成一步撤销——同键、
//!   同一页、同一选择集，且两次之间不超过 [`MERGE_WINDOW_MS`]；隔了一会儿再按就是新的一步。

use super::model::{Document, Element, Page};
use super::ops::{self, ChangeSet};
use crate::error::AppResult;

/// 撤销栈上限（参考软件的默认设置：60 步）。
pub const DEFAULT_HISTORY_LIMIT: usize = 60;
/// 连续小步修改并成一步撤销的时间窗（毫秒）：两次修改隔得比这久，就算新的一步。
pub const MERGE_WINDOW_MS: u128 = 1000;

#[derive(Debug, Clone)]
struct Entry {
    change: ChangeSet,
    /// 连续合并键：同键的下一次提交（时间窗内）会并入这一条。
    merge_key: Option<String>,
    /// 最近一次并入的时间戳（毫秒）：时间窗从这时算起。
    merged_at: u128,
}

/// 进行中的手势：开始时的整页元素快照。
#[derive(Debug)]
struct Gesture {
    page_id: String,
    before: Vec<Element>,
}

#[derive(Debug, Default)]
pub struct History {
    undo: Vec<Entry>,
    redo: Vec<Entry>,
    gesture: Option<Gesture>,
    limit: usize,
    /// 时钟（毫秒；合并时间窗用）。`None` 用系统时间，测试可以注入。
    clock: Option<fn() -> u128>,
}

fn system_millis() -> u128 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|passed| passed.as_millis())
        .unwrap_or(0)
}

impl History {
    pub fn new() -> Self {
        Self {
            undo: Vec::new(),
            redo: Vec::new(),
            gesture: None,
            limit: DEFAULT_HISTORY_LIMIT,
            clock: None,
        }
    }

    /// 指定时钟（测试注入，决定合并时间窗怎么走）。
    #[cfg(test)]
    pub fn with_clock(mut self, clock: fn() -> u128) -> Self {
        self.clock = Some(clock);
        self
    }

    fn now(&self) -> u128 {
        (self.clock.unwrap_or(system_millis))()
    }

    /// 调整撤销步数上限（0 表示不留历史）。
    pub fn with_limit(mut self, limit: usize) -> Self {
        self.set_limit(limit);
        self
    }

    /// 撤销步数上限（0 表示不留历史）。
    pub fn limit(&self) -> usize {
        self.limit
    }

    /// 就地调整撤销步数上限：栈里多出来的旧步骤立即丢掉，之后的新步数也按新上限截断。
    /// 「选项」里的撤销层数改了，已经打开的文档马上按新值走。
    pub fn set_limit(&mut self, limit: usize) {
        self.limit = limit;
        // 与入栈时的淘汰规则一致：丢的是最旧的几步（`truncate` 留的是最旧的，不能用）
        let excess = self.undo.len().saturating_sub(limit);
        self.undo.drain(..excess);
    }

    pub fn can_undo(&self) -> bool {
        !self.undo.is_empty()
    }

    pub fn can_redo(&self) -> bool {
        !self.redo.is_empty()
    }

    /// 已入栈的步数（进行中的手势不算：它还没落成一步）。
    pub fn depth(&self) -> usize {
        self.undo.len()
    }

    /// 立即入栈。带相同合并键的下一次提交，只要还在时间窗内、且能并进栈顶那一步
    /// （同一页的元素修改），就并入栈顶不另开一步；并不进去（换了页、换了选择集、隔太久）
    /// 就另立一步——修改绝不能丢。什么都没变的修改不入栈。
    pub fn commit(&mut self, mut change: ChangeSet, merge_key: Option<String>) {
        if change.is_empty() || change.is_noop() {
            return;
        }
        self.redo.clear();
        self.gesture = None;
        let now = self.now();
        if let (Some(key), Some(top)) = (&merge_key, self.undo.last_mut()) {
            let within_window = now.saturating_sub(top.merged_at) <= MERGE_WINDOW_MS;
            if within_window && top.merge_key.as_deref() == Some(key.as_str()) {
                match top.change.merge(change) {
                    Ok(()) => {
                        top.merged_at = now;
                        return;
                    }
                    // 并不进去（换了页）：把修改拿回来，另立一步
                    Err(given_back) => change = given_back,
                }
            }
        }
        self.push(Entry {
            change,
            merge_key,
            merged_at: now,
        });
    }

    fn push(&mut self, entry: Entry) {
        self.undo.push(entry);
        while self.undo.len() > self.limit {
            self.undo.remove(0);
        }
    }

    /// 手势开始：整页快照。手势期间的过渡修改直接改文档、不入栈。
    pub fn begin_gesture(&mut self, page: &Page) {
        self.gesture = Some(Gesture {
            page_id: page.id.clone(),
            before: page.elements.clone(),
        });
    }

    pub fn in_gesture(&self) -> bool {
        self.gesture.is_some()
    }

    /// 手势结束：与快照 diff 出一步入栈，返回是否落成了一步（原地按下不动、或拖回起点
    /// 都不算修改）。页面对不上（比如手势中页面被删）就丢弃。
    pub fn end_gesture(&mut self, page_after: &Page) -> bool {
        let Some(gesture) = self.gesture.take() else {
            return false;
        };
        if gesture.page_id != page_after.id {
            return false;
        }
        let change = ops::diff_elements(&gesture.page_id, &gesture.before, &page_after.elements);
        if change.is_empty() {
            return false;
        }
        self.redo.clear();
        self.push(Entry {
            change,
            merge_key: None,
            merged_at: self.now(),
        });
        true
    }

    /// 手势取消：丢掉快照（调用方自己负责把文档改回去）。没有进行中的手势就什么都不做。
    pub fn cancel_gesture(&mut self) {
        self.gesture = None;
    }

    /// 手势取消：把开始时的快照放回文档，这一步不入撤销栈。返回是否真的还原了
    /// （没有进行中的手势、或那一页已经不在了就什么都不做）。
    pub fn restore_gesture(&mut self, doc: &mut Document) -> bool {
        let Some(gesture) = self.gesture.take() else {
            return false;
        };
        let Some(page) = doc.pages.iter_mut().find(|page| page.id == gesture.page_id) else {
            return false;
        };
        page.elements = gesture.before;
        true
    }

    /// 撤销一步，返回被应用（已反转）的变更，命令层据此生成补丁；无可撤销返回 `None`。
    /// 应用失败（文档与历史脱节）时把条目放回栈顶并报错，不吞掉现场。
    pub fn undo(&mut self, doc: &mut Document) -> AppResult<Option<ChangeSet>> {
        let Some(entry) = self.undo.pop() else {
            return Ok(None);
        };
        let inverted = entry.change.invert();
        if let Err(err) = inverted.apply(doc) {
            self.undo.push(entry);
            return Err(err);
        }
        // 重做回去时不再参与合并：合并键只对「连续的同类新修改」有意义
        self.redo.push(Entry {
            change: entry.change,
            merge_key: None,
            merged_at: self.now(),
        });
        Ok(Some(inverted))
    }

    /// 重做一步，返回被应用的变更。
    pub fn redo(&mut self, doc: &mut Document) -> AppResult<Option<ChangeSet>> {
        let Some(entry) = self.redo.pop() else {
            return Ok(None);
        };
        if let Err(err) = entry.change.apply(doc) {
            self.redo.push(entry);
            return Err(err);
        }
        let applied = entry.change.clone();
        self.undo.push(Entry {
            change: entry.change,
            merge_key: None,
            merged_at: self.now(),
        });
        Ok(Some(applied))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::engine::model::{Element, ElementBase, ShapeElement, ShapeKind};

    /// 造文档：一页（id = p1），元素 id 依次为给定的名字。
    fn doc_with(ids: &[&str]) -> Document {
        let mut doc = Document::new("测试", crate::engine::model::PageSize::A4_LANDSCAPE);
        let page = doc.pages.last_mut().expect("默认页");
        page.id = "p1".to_string();
        for (offset, id) in ids.iter().enumerate() {
            page.elements.push(Element::Shape(ShapeElement {
                base: ElementBase {
                    id: id.to_string(),
                    x: offset as f64 * 10.0,
                    y: 0.0,
                    width: 10.0,
                    height: 10.0,
                    rotation: 0.0,
                    locked: false,
                    flip_h: false,
                    flip_v: false,
                    group_id: None,
                },
                shape: ShapeKind::Rectangle,
                style: Default::default(),
                text: None,
                stencil: None,
            }));
        }
        doc
    }

    fn page(doc: &mut Document) -> &mut Page {
        doc.pages.first_mut().expect("页面")
    }

    /// 把 a 元素右移 dx 的更新提交进历史。
    fn commit_move(history: &mut History, doc: &mut Document, dx: f64, key: Option<&str>) {
        let current = doc.pages[0].elements.clone();
        let updated: Vec<Element> = current
            .iter()
            .map(|element| {
                let mut element = element.clone();
                if element.base().id == "a" {
                    let Element::Shape(shape) = &mut element else {
                        unreachable!()
                    };
                    shape.base.x += dx;
                }
                element
            })
            .collect();
        let change = ops::update_elements(&doc.pages[0], &updated).expect("变更");
        change.apply(doc).expect("应用");
        history.commit(change, key.map(str::to_string));
    }

    fn page_x(doc: &Document, index: usize) -> f64 {
        doc.pages[index].elements[0].base().x
    }

    fn x_of(doc: &Document, id: &str) -> f64 {
        doc.pages[0]
            .elements
            .iter()
            .find(|element| element.base().id == id)
            .expect("元素")
            .base()
            .x
    }

    #[test]
    fn commit_undo_redo_roundtrip() {
        let mut doc = doc_with(&["a"]);
        let mut history = History::new();
        assert!(!history.can_undo());
        commit_move(&mut history, &mut doc, 10.0, None);
        assert_eq!(x_of(&doc, "a"), 10.0);
        assert!(history.can_undo() && !history.can_redo());

        let undone = history.undo(&mut doc).expect("撤销").expect("一步");
        assert_eq!(x_of(&doc, "a"), 0.0);
        assert_eq!(undone.elements.len(), 1);
        assert!(!history.can_undo() && history.can_redo());

        let redone = history.redo(&mut doc).expect("重做").expect("一步");
        assert_eq!(x_of(&doc, "a"), 10.0);
        assert_eq!(redone.elements.len(), 1);
        assert!(history.can_undo() && !history.can_redo());
    }

    #[test]
    fn same_merge_key_collapses_into_one_step() {
        let mut doc = doc_with(&["a"]);
        let mut history = History::new();
        // 连续四次「输入」（同合并键）：一步撤销回起点
        for dx in [10.0, 10.0, 10.0, 10.0] {
            commit_move(&mut history, &mut doc, dx, Some("text:a"));
        }
        assert_eq!(history.depth(), 1);
        assert_eq!(x_of(&doc, "a"), 40.0);
        history.undo(&mut doc).expect("撤销").expect("一步");
        assert_eq!(x_of(&doc, "a"), 0.0);

        // 键一换就切新步
        commit_move(&mut history, &mut doc, 1.0, Some("text:a"));
        assert_eq!(history.depth(), 1);
        commit_move(&mut history, &mut doc, 1.0, Some("other"));
        assert_eq!(history.depth(), 2);
    }

    #[test]
    fn new_commit_clears_the_redo_stack() {
        let mut doc = doc_with(&["a"]);
        let mut history = History::new();
        commit_move(&mut history, &mut doc, 10.0, None);
        commit_move(&mut history, &mut doc, 10.0, None);
        history.undo(&mut doc).expect("撤销").expect("一步");
        assert!(history.can_redo());
        commit_move(&mut history, &mut doc, 1.0, None);
        assert!(!history.can_redo(), "新修改应清空重做栈");
        assert_eq!(x_of(&doc, "a"), 11.0);
    }

    #[test]
    fn history_is_capped_by_the_limit() {
        let mut doc = doc_with(&["a"]);
        let mut history = History::new().with_limit(2);
        for _ in 0..5 {
            commit_move(&mut history, &mut doc, 10.0, None);
        }
        assert_eq!(history.depth(), 2);
        // 只能退回 2 步：x 从 50 退到 30，再退到 10 之后到头
        history.undo(&mut doc).expect("撤销").expect("一步");
        assert_eq!(x_of(&doc, "a"), 40.0);
        history.undo(&mut doc).expect("撤销").expect("一步");
        assert_eq!(x_of(&doc, "a"), 30.0);
        assert!(!history.can_undo());
    }

    #[test]
    fn lowering_the_limit_drops_the_oldest_steps_right_away() {
        let mut doc = doc_with(&["a"]);
        let mut history = History::new().with_limit(5);
        for _ in 0..5 {
            commit_move(&mut history, &mut doc, 10.0, None);
        }
        assert_eq!(history.depth(), 5);
        assert_eq!(history.limit(), 5);

        // 上限从 5 降到 2：最旧的三步立刻丢掉，只剩最近的两步
        history.set_limit(2);
        assert_eq!(history.limit(), 2);
        assert_eq!(history.depth(), 2);
        // 再提交也只留 2 步
        commit_move(&mut history, &mut doc, 10.0, None);
        assert_eq!(history.depth(), 2);
        // 只能退回 2 步：x 从 60 退到 50，再退到 40 之后到头
        history.undo(&mut doc).expect("撤销").expect("一步");
        assert_eq!(x_of(&doc, "a"), 50.0);
        history.undo(&mut doc).expect("撤销").expect("一步");
        assert_eq!(x_of(&doc, "a"), 40.0);
        assert!(!history.can_undo());

        // 往上调不会把丢掉的步骤找回来，但之后能存更多
        history.set_limit(10);
        assert_eq!(history.depth(), 0);
        for _ in 0..6 {
            commit_move(&mut history, &mut doc, 1.0, None);
        }
        assert_eq!(history.depth(), 6);
    }

    #[test]
    fn gesture_collapses_into_one_step() {
        let mut doc = doc_with(&["a", "b"]);
        let mut history = History::new();
        history.begin_gesture(&doc.pages[0].clone());
        assert!(history.in_gesture());

        // 手势期间直接改文档（过渡帧），不入栈
        for dx in [1.0, 2.0, 3.0, 4.0] {
            let Element::Shape(shape) = &mut page(&mut doc).elements[0] else {
                unreachable!()
            };
            shape.base.x += dx;
        }
        assert_eq!(history.depth(), 0);

        history.end_gesture(&doc.pages[0]);
        assert_eq!(history.depth(), 1, "手势结束落成一步");
        assert_eq!(x_of(&doc, "a"), 10.0);
        history.undo(&mut doc).expect("撤销").expect("一步");
        assert_eq!(x_of(&doc, "a"), 0.0, "一次撤销回到手势起点");
    }

    #[test]
    fn cancelling_a_gesture_records_nothing() {
        let mut doc = doc_with(&["a"]);
        let mut history = History::new();
        history.begin_gesture(&doc.pages[0].clone());
        let Element::Shape(shape) = &mut page(&mut doc).elements[0] else {
            unreachable!()
        };
        shape.base.x += 5.0;
        history.cancel_gesture();
        // 取消：不落历史（调用方自己把文档改回去）
        assert!(!history.can_undo());
    }

    #[test]
    fn restore_puts_the_snapshot_back_and_records_nothing() {
        let mut history = History::new();
        let mut doc = doc_with(&["a", "b"]);
        history.begin_gesture(&doc.pages[0]);
        // 手势帧：把 a 挪走、再插一个 c
        let Element::Shape(shape) = &mut page(&mut doc).elements[0] else {
            unreachable!()
        };
        shape.base.x = 99.0;
        let extra = page(&mut doc).elements[1].clone();
        page(&mut doc).elements.push(extra);
        assert!(history.restore_gesture(&mut doc));
        assert_eq!(page(&mut doc).elements.len(), 2);
        assert_eq!(x_of(&doc, "a"), 0.0);
        // 快照已取走：没有手势在进行，也不入撤销栈
        assert!(!history.in_gesture());
        assert!(!history.restore_gesture(&mut doc));
        assert!(!history.can_undo());
    }

    #[test]
    fn commit_during_a_gesture_drops_the_gesture() {
        let mut doc = doc_with(&["a"]);
        let mut history = History::new();
        history.begin_gesture(&doc.pages[0].clone());
        commit_move(&mut history, &mut doc, 7.0, None);
        assert!(!history.in_gesture());
        assert_eq!(history.depth(), 1);
        // 之后 end_gesture 是空操作
        history.end_gesture(&doc.pages[0]);
        assert_eq!(history.depth(), 1);
    }

    #[test]
    fn empty_commits_are_ignored() {
        let mut history = History::new();
        history.commit(ChangeSet::default(), None);
        assert!(!history.can_undo());
    }

    #[test]
    fn noop_commits_are_ignored() {
        // 把元素「改成」原样：有变更记录，却什么都没变。撤销一步看不出变化，不该入栈
        let mut history = History::new();
        let doc = doc_with(&["a"]);
        let same =
            ops::update_elements(&doc.pages[0], &[doc.pages[0].elements[0].clone()]).expect("变更");
        assert!(!same.is_empty() && same.is_noop());
        history.commit(same, None);
        assert!(!history.can_undo());
    }

    #[test]
    fn merging_stops_at_the_time_window() {
        // 时钟由这条用例拨：合并只发生在很短的一串连续操作之间，隔了一会儿再按就是新的一步
        static TICK: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);
        fn tick() -> u128 {
            u128::from(TICK.load(std::sync::atomic::Ordering::Relaxed))
        }
        TICK.store(0, std::sync::atomic::Ordering::Relaxed);
        let mut history = History::new().with_clock(tick);
        let mut doc = doc_with(&["a"]);
        commit_move(&mut history, &mut doc, 1.0, Some("nudge"));
        TICK.store(500, std::sync::atomic::Ordering::Relaxed);
        commit_move(&mut history, &mut doc, 1.0, Some("nudge"));
        assert_eq!(history.depth(), 1, "半秒之后的第二次微调并进同一步");
        // 距上一次并入 1.1 秒：出了时间窗
        TICK.store(1600, std::sync::atomic::Ordering::Relaxed);
        commit_move(&mut history, &mut doc, 1.0, Some("nudge"));
        assert_eq!(history.depth(), 2, "隔久了另立一步");
        // 换了合并键：立刻另立一步
        commit_move(&mut history, &mut doc, 1.0, Some("other"));
        assert_eq!(history.depth(), 3);
    }

    #[test]
    fn merging_never_drops_a_change_from_another_page() {
        // 第一页上微调过（栈顶带着合并键），切到第二页再微调：两步分开，第二步不能被并丢
        let mut history = History::new();
        let mut doc = doc_with(&["a"]);
        doc.pages.push(Page {
            id: "p2".to_string(),
            ..doc.pages[0].clone()
        });
        commit_move(&mut history, &mut doc, 1.0, Some("nudge"));
        let moved = {
            let mut element = doc.pages[1].elements[0].clone();
            let Element::Shape(shape) = &mut element else {
                unreachable!()
            };
            shape.base.x += 30.0;
            element
        };
        let change = ops::update_elements(&doc.pages[1], &[moved]).expect("变更");
        change.apply(&mut doc).expect("应用");
        history.commit(change, Some("nudge".to_string()));
        assert_eq!(history.depth(), 2, "不同页的修改并不到一起，也不丢");
        // 撤销先退第二页的那一步
        history.undo(&mut doc).expect("撤销").expect("一步");
        assert_eq!(x_of(&doc, "a"), 1.0, "第一页的还在");
        assert_eq!(page_x(&doc, 1), 0.0, "第二页的退回去了");
    }
}
