//! 历史栈：撤销 / 重做。捕获语义对齐 excalidraw 的三档：
//!
//! - 立即入栈（[`History::commit`]）：普通命令——插入、删除、改属性；
//! - 手势不入栈：拖动 / 缩放的过渡帧直接改文档，[`History::end_gesture`] 时整页 diff 落成一步；
//! - 合并入栈（`commit` 带合并键）：连续小步修改（方向键微调）并成一步撤销——同键、
//!   同一页、同一选择集，且两次之间不超过 [`MERGE_WINDOW_MS`]；隔了一会儿再按就是新的一步。
//!
//! 每一步还记着「做了什么」（种类）与「涉及了几个元素」（[`history_kind`]）：历史下拉按
//! [`History::summary`] 出行，[`History::undo_to`] / [`History::redo_to`] 一次跳过多步。
//! 连续的同种操作照旧各自一步，合并规则不因为种类而变。

use super::dto::{HistoryEntry, HistorySummary};
use super::history_kind::{history_count, HistoryKind};
use super::model::{AppliedTheme, Document, DocumentSection, Element, Page};
use super::ops::{self, ChangeSet};
use crate::error::AppResult;

/// 撤销栈上限（参考软件的默认设置：60 步）。
pub const DEFAULT_HISTORY_LIMIT: usize = 60;
/// 连续小步修改并成一步撤销的时间窗（毫秒）：两次修改隔得比这久，就算新的一步。
pub const MERGE_WINDOW_MS: u128 = 1000;

/// 文档级的前后快照：文档记住的主题（[`Document::theme`]）。它不在 [`ChangeSet`] 里
/// （那是页面与元素的修改），而是随同一步修改一起入栈：套用主题时页面颜色与文档记的主题
/// 合成一步，撤销 / 重做一起回去。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ThemeChange {
    pub before: Option<AppliedTheme>,
    pub after: Option<AppliedTheme>,
}

/// 页面分节（[`Document::sections`]）的前后快照：分节列表的新增、改名、删除，与页面归属
/// （`Page.section_id`，在 [`ChangeSet`] 的页面快照里）合成一步撤销。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SectionsChange {
    pub before: Vec<DocumentSection>,
    pub after: Vec<DocumentSection>,
}

/// 一步连带的文档级修改（文档记住的主题、页面分节列表）。它们不在 [`ChangeSet`] 里
/// （那是页面与元素的修改），而是随同一步修改一起入栈：`after` 在入栈前写进文档，
/// 撤销 / 重做时按这份快照换回去——文档级改动的落点只有历史这一处，调用方不会忘了写。
#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct DocChange {
    pub theme: Option<ThemeChange>,
    pub sections: Option<SectionsChange>,
}

impl DocChange {
    pub fn theme(change: ThemeChange) -> Self {
        Self {
            theme: Some(change),
            sections: None,
        }
    }

    pub fn sections(change: SectionsChange) -> Self {
        Self {
            theme: None,
            sections: Some(change),
        }
    }

    fn is_changed(&self) -> bool {
        self.theme
            .as_ref()
            .is_some_and(|theme| theme.before != theme.after)
            || self
                .sections
                .as_ref()
                .is_some_and(|sections| sections.before != sections.after)
    }

    fn apply_after(&self, doc: &mut Document) {
        if let Some(theme) = &self.theme {
            doc.theme = theme.after.clone();
        }
        if let Some(sections) = &self.sections {
            doc.sections = sections.after.clone();
        }
    }

    fn apply_before(&self, doc: &mut Document) {
        if let Some(theme) = &self.theme {
            doc.theme = theme.before.clone();
        }
        if let Some(sections) = &self.sections {
            doc.sections = sections.before.clone();
        }
    }
}

#[derive(Debug, Clone)]
struct Entry {
    change: ChangeSet,
    /// 对齐的参照图形可能没有变更，扩页又会整体平移，单靠差异无法还原参与操作的选择集。
    arrangement: Option<Box<[String]>>,
    /// 连续合并键：同键的下一次提交（时间窗内）会并入这一条。
    merge_key: Option<String>,
    /// 最近一次并入的时间戳（毫秒）：时间窗从这时算起。
    merged_at: u128,
    /// 这一步连带的文档级修改（文档记住的主题、页面分节列表）；一般的修改没有。
    doc: Option<DocChange>,
    /// 这一步做了什么、涉及几个元素：入栈时算好记下，历史下拉只读这两个字段（不碰快照）。
    kind: HistoryKind,
    count: u32,
}

impl Entry {
    /// 搬到另一条栈上用的同一条目：重做回去之后不再参与合并（合并键只对「连续的同类新修改」
    /// 有意义），种类与数量原样带着走。
    fn carry(self, now: u128) -> Self {
        Self {
            merge_key: None,
            merged_at: now,
            ..self
        }
    }
}

/// 进行中的手势：开始时的整页元素快照。
#[derive(Debug)]
struct Gesture {
    page_id: String,
    before: Vec<Element>,
    single: Option<usize>,
    /// 手势的种类（拖动 / 缩放 / 旋转……）：命令层在手势开始后记下，结束时那一步按它归类；
    /// 没记就按整页 diff 的内容判定。
    kind: Option<HistoryKind>,
}

/// 与撤销合并无关，每次变更按实际写入的页和下标记录。
#[derive(Debug)]
pub(crate) enum Revision {
    Document,
    Page(String),
    Elements(String, Vec<usize>),
}

impl Revision {
    fn of(change: &ChangeSet) -> Self {
        if let [p] = change.pages.as_slice() {
            if p.before.is_some() && p.after.is_some() && p.before_index == p.after_index {
                return Self::Page(p.id.clone());
            }
        }
        let Some(id) = &change.page_id else {
            return Self::Document;
        };
        if !change.pages.is_empty() {
            return Self::Document;
        }
        if change.elements.len()<=256 && change.elements.iter().all(|e|
            e.before.is_some() && e.after.is_some() && e.after_index.is_some() && e.before_index==e.after_index
            && !matches!((&e.before,&e.after),(Some(Element::Image(a)),Some(Element::Image(b))) if a.asset_id!=b.asset_id)
        ){
            Self::Elements(id.clone(),change.elements.iter().filter_map(|e|e.after_index).collect())
        }else{Self::Page(id.clone())}
    }
}

/// 只在新文本框第一次提交前保留。正常编辑会使这份取消凭据失效。
#[derive(Debug)]
struct TextDraft {
    id: String,
    prior_redo: Vec<Entry>,
    evicted: Option<Entry>,
    // 撤销上限为 0 时也要能恢复自动扩展前的页面。
    untracked: Option<ChangeSet>,
}

#[derive(Debug, Default)]
pub struct History {
    text_draft: Option<Box<TextDraft>>,
    pub(crate) revision: Option<Revision>,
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

/// 每步都按页面标识定位，让一次跳过多步与逐次点击落在同一页。
/// 整页快照也可能是一次页内修改（图层、参考线、扩页等），不能只看元素变更的 page_id。
fn apply_history_change(
    doc: &mut Document,
    change: &ChangeSet,
    kind: HistoryKind,
) -> AppResult<()> {
    use HistoryKind::{PageFields, PageMove, PageRename, SectionAdd, SectionAssign};
    let current = doc.active_page;
    let keep = || doc.pages.get(current).map(|page| page.id.clone());
    let target = match (kind, change.pages.as_slice()) {
        // 普通元素操作通常还在原页，避免给移动快路径增加分配和遍历。
        (_, []) => {
            if doc.pages.get(current).map(|p| &p.id) == change.page_id.as_ref() {
                return change.apply(doc);
            }
            change.page_id.clone()
        }
        // 排序只改变位置，改名和全局设置也不应切走当前画布；把别的页移进 / 移出分节同理。
        (PageMove | PageRename | PageFields | SectionAdd | SectionAssign, _) => keep(),
        (_, [page]) if page.after.is_some() => Some(page.id.clone()),
        // 一次恢复多页时显示第一张恢复的页面。
        (_, pages) => pages
            .iter()
            .find(|p| p.before.is_none())
            .map(|p| p.id.clone())
            .or_else(keep),
    };
    change.apply(doc)?;
    let Some(id) = target else { return Ok(()) };
    doc.active_page = doc
        .pages
        .iter()
        .position(|p| p.id == id)
        .unwrap_or_else(|| {
            // 当前页也被删掉时，停在尚存的左邻页，没有左邻则留在第一页。
            let removed = change
                .pages
                .iter()
                .filter(|p| p.after.is_none() && p.before_index.is_some_and(|i| i < current))
                .count();
            current.saturating_sub(removed + 1)
        });
    Ok(())
}

impl History {
    fn record_revision(&mut self, change: &ChangeSet) {
        self.text_draft = None;
        self.revision = Some(if self.revision.is_some() {
            Revision::Document
        } else {
            Revision::of(change)
        });
    }

    pub fn new() -> Self {
        Self {
            text_draft: None,
            revision: None,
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
        if self.limit != limit {
            self.text_draft = None;
        }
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

    /// 立即入栈，种类与数量按变更内容判定。带相同合并键的下一次提交，只要还在时间窗内、
    /// 且能并进栈顶那一步（同一页的元素修改），就并入栈顶不另开一步；并不进去（换了页、
    /// 换了选择集、隔太久）就另立一步——修改绝不能丢。什么都没变的修改不入栈。
    pub fn commit(&mut self, change: ChangeSet, merge_key: Option<String>) {
        self.commit_with(change, merge_key, None, None, None);
    }

    /// 立即入栈，种类与数量由调用方给：变更内容看不出语义的时候用（粘贴与插入同形），
    /// 或者内容马上要被折成整页快照、事后判不出来的时候用（页面自动扩展）。
    pub fn commit_as(
        &mut self,
        change: ChangeSet,
        merge_key: Option<String>,
        kind: HistoryKind,
        count: u32,
    ) {
        self.commit_with(change, merge_key, Some((kind, count)), None, None);
    }

    pub(crate) fn commit_arrangement(
        &mut self,
        change: ChangeSet,
        merge_key: Option<String>,
        kind: HistoryKind,
        count: u32,
        ids: &[String],
    ) {
        self.commit_with(change, merge_key, Some((kind, count)), None, Some(ids));
    }

    /// 单步和多步操作均以刚移到另一侧栈顶的最后一步为准。
    pub(crate) fn restored_arrangement(&self, redo: bool) -> Option<&[String]> {
        let completed = if redo { &self.undo } else { &self.redo };
        completed.last()?.arrangement.as_deref()
    }

    /// 保留插入时会丢弃的历史。只移动条目，不为新建文本框复制整条重做栈。
    pub(crate) fn commit_text_draft(&mut self, change: ChangeSet, id: String) {
        let prior_redo = std::mem::take(&mut self.redo);
        let evicted =
            (self.limit > 0 && self.undo.len() == self.limit).then(|| self.undo.remove(0));
        let untracked = if self.limit == 0 {
            self.record_revision(&change);
            Some(change)
        } else {
            self.commit_arrangement(
                change,
                None,
                HistoryKind::Insert,
                1,
                std::slice::from_ref(&id),
            );
            None
        };
        self.text_draft = Some(Box::new(TextDraft {
            id,
            prior_redo,
            evicted,
            untracked,
        }));
    }

    /// 取消尚未输入的文本框。还原插入本身，包括页面扩展、整体平移和连线调整。
    pub(crate) fn cancel_text_draft(&mut self, doc: &mut Document, id: &str) -> AppResult<bool> {
        let Some(draft) = self.text_draft.as_ref().filter(|draft| draft.id == id) else {
            return Ok(false);
        };
        let Some(change) = draft
            .untracked
            .as_ref()
            .or_else(|| self.undo.last().map(|entry| &entry.change))
        else {
            return Ok(false);
        };
        let inverted = change.invert();
        inverted.apply(doc)?;
        let draft = self.text_draft.take().expect("上方已检查文本框");
        if draft.untracked.is_none() {
            self.undo.pop();
        }
        if let Some(entry) = draft.evicted {
            self.undo.insert(0, entry);
        }
        self.redo = draft.prior_redo;
        self.record_revision(&inverted);
        Ok(true)
    }

    /// 立即入栈，并连带一步文档级修改（文档记住的主题）：`after` 直接写进文档，撤销 / 重做时
    /// 由历史换回去——主题的落点只有历史这一处，调用方不会忘了写。页面上什么都没变时（空页
    /// 套主题）只要主题变了也算一步，两边都没变不入栈。带主题的修改不参与合并，总是另立一步。
    pub fn commit_with_theme(
        &mut self,
        doc: &mut Document,
        change: ChangeSet,
        merge_key: Option<String>,
        theme: Option<ThemeChange>,
    ) {
        self.commit_with_doc(
            doc,
            change,
            merge_key,
            Some(HistoryKind::ThemeApply),
            theme.map(DocChange::theme),
            None,
        );
    }

    /// 同 [`History::commit_with_theme`]，文档级修改还可带页面分节列表；`kind` 给定时那一步按它
    /// 归类（分节操作各是一种，内容判定看不出来）。页面上什么都没变（只改分节列表）也入栈。
    pub fn commit_with_doc(
        &mut self,
        doc: &mut Document,
        change: ChangeSet,
        merge_key: Option<String>,
        kind: Option<HistoryKind>,
        doc_change: Option<DocChange>,
        arrangement: Option<&[String]>,
    ) {
        let changed = doc_change.as_ref().is_some_and(DocChange::is_changed);
        if (change.is_empty() || change.is_noop()) && !changed {
            return;
        }
        if let Some(doc_change) = &doc_change {
            doc_change.apply_after(doc);
        }
        let count = history_count(&change);
        let label = kind.map(|kind| (kind, count));
        self.commit_with(change, merge_key, label, doc_change, arrangement);
    }

    fn commit_with(
        &mut self,
        mut change: ChangeSet,
        merge_key: Option<String>,
        label: Option<(HistoryKind, u32)>,
        doc_change: Option<DocChange>,
        arrangement: Option<&[String]>,
    ) {
        let doc_changed = doc_change.as_ref().is_some_and(DocChange::is_changed);
        if (change.is_empty() || change.is_noop()) && !doc_changed {
            return;
        }
        self.record_revision(&change);
        let (kind, count) =
            label.unwrap_or_else(|| (HistoryKind::of(&change), history_count(&change)));
        self.redo.clear();
        self.gesture = None;
        let now = self.now();
        if doc_change.is_none() {
            if let (Some(key), Some(top)) = (&merge_key, self.undo.last_mut()) {
                let within_window = now.saturating_sub(top.merged_at) <= MERGE_WINDOW_MS;
                if within_window
                    && top.merge_key.as_deref() == Some(key.as_str())
                    && top.arrangement.as_deref() == arrangement
                {
                    match top.change.merge(change) {
                        Ok(()) => {
                            top.merged_at = now;
                            // 连按相反方向回到原位时，不留一条没有效果的撤销。
                            if top.doc.is_none() && top.change.is_noop() {
                                self.undo.pop();
                                return;
                            }
                            // 并进来的是同一选择集的又一次微调：数量取两次里的那个大的
                            top.count = top.count.max(count);
                            return;
                        }
                        // 并不进去（换了页）：把修改拿回来，另立一步
                        Err(given_back) => change = given_back,
                    }
                }
            }
        }
        self.push(Entry {
            change,
            merge_key,
            merged_at: now,
            kind,
            count,
            doc: doc_change,
            arrangement: arrangement.map(Into::into),
        });
    }

    /// 会话式提交（对话框里「改动即时生效、整段算一步撤销」）：与 [`History::commit`] 的合并
    /// 提交一样并入栈顶，但不看时间窗——只要栈顶还是同一个键的会话步，隔多久都接着并。
    /// 与 `commit` 一样只管入栈：修改须由调用方先应用到文档。
    /// 整段结束由调用方收尾：确定就留着（成为普通的一步撤销），取消 / Esc 就撤销这一步。
    pub fn commit_session(&mut self, change: ChangeSet, merge_key: String) {
        if change.is_empty() || change.is_noop() {
            return;
        }
        self.redo.clear();
        self.gesture = None;
        let now = self.now();
        self.record_revision(&change);
        let (kind, count) = (HistoryKind::of(&change), history_count(&change));
        let mut pending = Some(change);
        if let Some(top) = self.undo.last_mut() {
            if top.merge_key.as_deref() == Some(merge_key.as_str()) {
                if let Some(change) = pending.take() {
                    match top.change.merge(change) {
                        Ok(()) => {
                            top.merged_at = now;
                            // 会话里连着改：数量取几次里的那个大的（与普通合并提交一致）
                            top.count = top.count.max(count);
                        }
                        // 并不进去（不该发生：会话期间是模态的，换不了页）：另立一步，修改不能丢
                        Err(given_back) => pending = Some(given_back),
                    }
                }
            }
        }
        if let Some(change) = pending {
            self.push(Entry {
                change,
                merge_key: Some(merge_key),
                merged_at: now,
                kind,
                count,
                doc: None,
                arrangement: None,
            });
        }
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
            single: None,
            before: page.elements.clone(),
            kind: None,
        });
    }

    /// 非复制、无依赖的单个图元移动不会改变次序，只保存这一项。
    pub(crate) fn begin_move(&mut self, page: &Page, index: usize) {
        self.gesture = Some(Gesture {
            page_id: page.id.clone(),
            single: Some(index),
            before: vec![page.elements[index].clone()],
            kind: None,
        });
    }
    /// 给进行中的手势记下种类（手势开始之后、结束之前）：手势结束落成的那一步按它归类。
    /// 手势 diff 出来的是「多了几个元素」时，是插入还是拖动复制只有命令层知道。没有手势就什么都不做。
    pub fn set_gesture_kind(&mut self, kind: HistoryKind) {
        if let Some(gesture) = &mut self.gesture {
            gesture.kind = Some(kind);
        }
    }

    pub fn in_gesture(&self) -> bool {
        self.gesture.is_some()
    }

    /// 进行中的手势开始时的元素快照（只读）：收尾时判断「哪个点是这次手势新加的」用。
    pub(crate) fn gesture_snapshot(&self) -> Option<&[Element]> {
        self.gesture
            .as_ref()
            .map(|gesture| gesture.before.as_slice())
    }

    /// 手势结束：与快照 diff 出一步入栈，返回是否落成了一步（原地按下不动、或拖回起点
    /// 都不算修改）。页面对不上（比如手势中页面被删）就丢弃。
    #[cfg(test)]
    pub fn end_gesture(&mut self, page_after: &mut Page, page_index: usize) -> bool {
        self.end_gesture_with_selection(page_after, page_index, &[])
    }

    pub(crate) fn end_gesture_with_selection(
        &mut self,
        page_after: &mut Page,
        page_index: usize,
        selection: &[String],
    ) -> bool {
        let Some(gesture) = self.gesture.take() else {
            return false;
        };
        if gesture.page_id != page_after.id {
            return false;
        }
        let mut change = if let Some(index) = gesture.single {
            let before = &gesture.before[0];
            let Some(after) = page_after
                .elements
                .get(index)
                .filter(|e| e.base().id == before.base().id)
            else {
                return false;
            };
            if before == after {
                return false;
            }
            ChangeSet {
                page_id: Some(gesture.page_id),
                pages: vec![],
                elements: vec![ops::ElementChange {
                    id: before.base().id.clone(),
                    before: Some(before.clone()),
                    after: Some(after.clone()),
                    before_index: Some(index),
                    after_index: Some(index),
                }],
            }
        } else {
            ops::diff_elements(&gesture.page_id, &gesture.before, &page_after.elements)
        };
        if change.is_empty() {
            return false;
        }
        let count = history_count(&change);
        let kind = gesture.kind.unwrap_or_else(|| HistoryKind::of(&change));
        // 自动连接点是移动的结果，历史数量只统计用户实际操作的元素。
        if gesture.single.is_none() && super::flow_routing::settle(page_after, &change) {
            change = ops::diff_elements(&page_after.id, &gesture.before, &page_after.elements);
        }
        // 只由本次越界触发扩展。页内平移无需扫描或重新布线整幅大图。
        let may_grow = page_after.auto_expand
            && change
                .elements
                .iter()
                .filter_map(|entry| entry.after.as_ref())
                .any(|e| {
                    let bounds =
                        super::geom::element_bounds(&super::render::presented_base(page_after, e));
                    ops::expansion_bounds(page_after, bounds).is_some()
                });
        if let Some(expanded) = may_grow
            .then(|| ops::expand_page_to_content(page_after))
            .flatten()
        {
            let mut before = std::mem::replace(page_after, expanded);
            if let Some(index) = gesture.single {
                before.elements[index] = gesture.before[0].clone();
            } else {
                before.elements = gesture.before;
            }
            change.elements.clear();
            change.pages.push(ops::PageChange {
                id: page_after.id.clone(),
                before: Some(before),
                after: Some(page_after.clone()),
                before_index: Some(page_index),
                after_index: Some(page_index),
            });
        }
        self.record_revision(&change);
        self.redo.clear();
        // 变换会联动工作表、端口与路线，扩页还会折成整页快照。
        // 撤销和重做仍只选回手势的操作对象，保持主图形与选入顺序。
        let preserve_selection = matches!(
            kind,
            HistoryKind::Move | HistoryKind::Resize | HistoryKind::Rotate
        ) || !change.pages.is_empty();
        self.push(Entry {
            kind,
            count,
            change,
            merge_key: None,
            merged_at: self.now(),
            doc: None,
            arrangement: (preserve_selection && !selection.is_empty()).then(|| selection.into()),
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
        if let Some(index) = gesture.single {
            let Some(slot) = page
                .elements
                .get_mut(index)
                .filter(|e| e.base().id == gesture.before[0].base().id)
            else {
                return false;
            };
            *slot = gesture.before.into_iter().next().unwrap();
        } else {
            page.elements = gesture.before;
        }
        true
    }

    /// 提交前核对历史两侧确实只差坐标，避免向前端发送不完整的结构或样式更新。
    pub(crate) fn single_translation(&self, page: &Page, redo: bool) -> Option<usize> {
        let entry = if redo {
            self.redo.last()?
        } else {
            self.undo.last()?
        };
        if entry.doc.is_some()
            || !entry.change.pages.is_empty()
            || entry.change.page_id.as_ref() != Some(&page.id)
        {
            return None;
        }
        let [change] = entry.change.elements.as_slice() else {
            return None;
        };
        if entry
            .arrangement
            .as_deref()
            .is_some_and(|ids| ids != std::slice::from_ref(&change.id))
        {
            return None;
        }
        let i = change.before_index?;
        if Some(i) != change.after_index || page.elements.get(i)?.base().id != change.id {
            return None;
        }
        let mut before = change.before.clone()?;
        let after = change.after.as_ref()?;
        let b = super::protection::base_mut(&mut before);
        b.x = after.base().x;
        b.y = after.base().y;
        (&before == after).then_some(i)
    }

    /// 撤销一步，返回被应用（已反转）的变更，命令层据此生成补丁；无可撤销返回 `None`。
    /// 应用失败（文档与历史脱节）时把条目放回栈顶并报错，不吞掉现场。
    pub fn undo(&mut self, doc: &mut Document) -> AppResult<Option<ChangeSet>> {
        let Some(entry) = self.undo.pop() else {
            return Ok(None);
        };
        let inverted = entry.change.invert();
        if let Err(err) = apply_history_change(doc, &inverted, entry.kind) {
            self.undo.push(entry);
            return Err(err);
        }
        // 这一步连带改过文档级设置（主题 / 分节）：跟着回去（重做时再换回来）
        if let Some(change) = &entry.doc {
            change.apply_before(doc);
        }
        // 重做回去时不再参与合并：合并键只对「连续的同类新修改」有意义
        self.record_revision(&inverted);
        self.redo.push(entry.carry(self.now()));
        Ok(Some(inverted))
    }

    /// 重做一步，返回被应用的变更。
    pub fn redo(&mut self, doc: &mut Document) -> AppResult<Option<ChangeSet>> {
        let Some(entry) = self.redo.pop() else {
            return Ok(None);
        };
        if let Err(err) = apply_history_change(doc, &entry.change, entry.kind) {
            self.redo.push(entry);
            return Err(err);
        }
        if let Some(change) = &entry.doc {
            change.apply_after(doc);
        }
        self.record_revision(&entry.change);
        let applied = entry.change.clone();
        self.undo.push(entry.carry(self.now()));
        Ok(Some(applied))
    }

    /// 一次撤销至多 `steps` 步（历史下拉里点某一行）：逐步出栈、逐条搬去重做栈，先后次序
    /// 原样保留——之后既能一步一步重做回去，也能再一次跳回来，中间的步骤一条不丢。
    /// 返回最后应用的那一步（也就是最早被撤销的那一步），命令层按它收敛选择集；没有可撤销
    /// 的就是 `None`。中途应用失败立刻停下并报错：已经撤销的那几步留在重做栈里，失败的那一条
    /// 放回撤销栈（见 [`History::undo`]），现场不丢。
    pub fn undo_to(&mut self, doc: &mut Document, steps: usize) -> AppResult<Option<ChangeSet>> {
        let mut last = None;
        for _ in 0..steps {
            match self.undo(doc)? {
                Some(applied) => last = Some(applied),
                None => break,
            }
        }
        Ok(last)
    }

    /// 一次重做至多 `steps` 步（历史下拉里点某一行）：与 [`History::undo_to`] 对称，返回最后
    /// 应用（最远的那一步）的变更；没有可重做的就是 `None`。
    pub fn redo_to(&mut self, doc: &mut Document, steps: usize) -> AppResult<Option<ChangeSet>> {
        let mut last = None;
        for _ in 0..steps {
            match self.redo(doc)? {
                Some(applied) => last = Some(applied),
                None => break,
            }
        }
        Ok(last)
    }

    /// 历史摘要（随每次场景下发）：每一步的种类与数量。`undo` 从最近到最早，`redo` 从下一步
    /// 到最远，`limit` 是撤销步数上限。只是把条目上记好的两个小字段依次抄一遍——与历史长度
    /// 成正比，不碰快照、不序列化页面。
    pub fn summary(&self) -> HistorySummary {
        let row = |entry: &Entry| HistoryEntry {
            kind: entry.kind,
            count: entry.count,
        };
        HistorySummary {
            undo: self.undo.iter().rev().map(row).collect(),
            redo: self.redo.iter().rev().map(row).collect(),
            limit: self.limit as u32,
        }
    }

    /// 撤销栈顶那一步的种类与数量（摘要 `undo` 的第一行，也就是下一次撤销会退掉的那一步）；
    /// 栈空为 `None`。只读，命令层拿它核对调用方看到的是不是同一个栈顶（`expect_top`）。
    pub fn top(&self) -> Option<HistoryEntry> {
        self.undo.last().map(|entry| HistoryEntry {
            kind: entry.kind,
            count: entry.count,
        })
    }

    /// 撤销栈的深度（已入栈的步数，进行中的手势不算）：1 就是只有栈顶那一步。
    pub fn undo_depth(&self) -> u32 {
        self.undo.len() as u32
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
                    layer_id: None,
                    protection: Default::default(),
                    link: None,
                    note: None,
                    note_content: None,
                    shape_number: None,
                    attachments: None,
                    properties: None,
                    fold: None,
                    branch_hidden: false,
                    timeline: None,
                    container_id: None,
                    mermaid: None,
                    tooltip: None,
                },
                shape: ShapeKind::Rectangle,
                style: Default::default(),
                text: None,
                stencil: None,
                ports: Vec::new(),
                text_frame: None,
                outline: None,
                task: None,
                numbering: None,
                smart: None,
                table_cell: None,
                vertical_lane: None,
                topic_mark: None,
                photo: None,
                part: None,
                branch_restore: None,
                data_rule: None,
                map_part: None,
                floor: None,
                gantt_header: None,
                auto_members: None,
                sheet_formulas: None,
                child_layout: None,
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
    fn transform_history_preserves_selection_order_without_linked_followers() {
        for kind in [HistoryKind::Resize, HistoryKind::Rotate] {
            let mut doc = doc_with(&["a", "follower", "b"]);
            doc.pages[0].auto_expand = false;
            let mut history = History::new();
            let selected = ["b".to_string(), "a".to_string()];
            history.begin_gesture(&doc.pages[0]);
            history.set_gesture_kind(kind);
            for e in &mut doc.pages[0].elements {
                let Element::Shape(s) = e else { unreachable!() };
                if kind == HistoryKind::Resize {
                    s.base.width += 4.;
                } else {
                    s.base.rotation = 45.;
                }
            }
            assert!(history.end_gesture_with_selection(&mut doc.pages[0], 0, &selected));
            history.undo(&mut doc).unwrap().unwrap();
            assert_eq!(
                history.restored_arrangement(false),
                Some(selected.as_slice())
            );
            history.redo(&mut doc).unwrap().unwrap();
            assert_eq!(
                history.restored_arrangement(true),
                Some(selected.as_slice())
            );
        }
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

        history.end_gesture(&mut doc.pages[0], 0);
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
        history.end_gesture(&mut doc.pages[0], 0);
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

    #[test]
    fn a_theme_change_rides_with_its_step_through_undo_and_redo() {
        let mut doc = doc_with(&["a"]);
        let mut history = History::new();
        let theme = |id: &str, scheme: u32| {
            Some(AppliedTheme {
                id: id.to_string(),
                scheme,
            })
        };
        // 空页套主题：页面元素没变，只有文档记的主题变了——也算一步
        history.commit_with_theme(
            &mut doc,
            ChangeSet::default(),
            None,
            Some(ThemeChange {
                before: None,
                after: theme("business", 1),
            }),
        );
        assert_eq!(doc.theme, theme("business", 1), "提交时主题写进文档");
        assert_eq!(history.depth(), 1);
        // 主题没变、页面也没变：不入栈
        history.commit_with_theme(
            &mut doc,
            ChangeSet::default(),
            None,
            Some(ThemeChange {
                before: theme("business", 1),
                after: theme("business", 1),
            }),
        );
        assert_eq!(history.depth(), 1);

        // 带元素修改的一步：移动与换主题合成一步
        let mut moved = doc.pages[0].elements[0].clone();
        let Element::Shape(shape) = &mut moved else {
            unreachable!()
        };
        shape.base.x += 10.0;
        let change = ops::update_elements(&doc.pages[0], &[moved]).expect("变更");
        change.apply(&mut doc).expect("应用");
        history.commit_with_theme(
            &mut doc,
            change,
            None,
            Some(ThemeChange {
                before: theme("business", 1),
                after: theme("warm", 0),
            }),
        );
        assert_eq!(history.depth(), 2);
        assert_eq!(doc.theme, theme("warm", 0));

        // 撤销：位置与主题一起回去
        history.undo(&mut doc).expect("撤销").expect("一步");
        assert_eq!(x_of(&doc, "a"), 0.0);
        assert_eq!(doc.theme, theme("business", 1));
        history.undo(&mut doc).expect("撤销").expect("一步");
        assert_eq!(doc.theme, None);
        assert!(!history.can_undo());
        // 重做：两步都回来
        history.redo(&mut doc).expect("重做").expect("一步");
        assert_eq!(doc.theme, theme("business", 1));
        history.redo(&mut doc).expect("重做").expect("一步");
        assert_eq!(x_of(&doc, "a"), 10.0);
        assert_eq!(doc.theme, theme("warm", 0));
    }

    #[test]
    fn session_commits_merge_into_one_step_no_matter_how_long_between_them() {
        // 时钟拨得远远超出合并时间窗：会话提交照样并（对话框里改一阵才点下一下很正常）
        static TICK: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);
        fn tick() -> u128 {
            u128::from(TICK.load(std::sync::atomic::Ordering::Relaxed))
        }
        fn mock_clock(_base: u64) -> fn() -> u128 {
            tick
        }
        TICK.store(0, std::sync::atomic::Ordering::Relaxed);
        let mut history = History::new().with_clock(mock_clock(0));
        let mut doc = doc_with(&["a"]);
        commit_session_move(&mut history, &mut doc, 5.0);
        // 时钟走了很久（超过合并时间窗），普通合并提交会另立一步，会话提交不
        TICK.store(99_000, std::sync::atomic::Ordering::Relaxed);
        commit_session_move(&mut history, &mut doc, 7.0);
        commit_session_move(&mut history, &mut doc, 9.0);
        assert_eq!(history.depth(), 1, "对话框里的三次调整并成一步");
        assert_eq!(x_of(&doc, "a"), 21.0);
        history.undo(&mut doc).expect("撤销").expect("一步");
        assert_eq!(x_of(&doc, "a"), 0.0, "一步退回打开前的样子");

        // 会话结束后的普通修改不并进去：另立一步
        commit_session_move(&mut history, &mut doc, 4.0);
        commit_move(&mut history, &mut doc, 1.0, Some("nudge"));
        assert_eq!(history.depth(), 2);
    }

    #[test]
    fn a_new_session_key_starts_its_own_step() {
        let mut history = History::new();
        let mut doc = doc_with(&["a"]);
        commit_session_move(&mut history, &mut doc, 5.0);
        // 另一个对话框（别的键）：不并进上一个会话
        let change = {
            let mut element = doc.pages[0].elements[0].clone();
            if let Element::Shape(shape) = &mut element {
                shape.base.y += 3.0;
            }
            element
        };
        let change = ops::update_elements(&doc.pages[0], &[change]).expect("变更");
        change.apply(&mut doc).expect("应用");
        history.commit_session(change, "page.watermark".to_string());
        assert_eq!(history.depth(), 2);
    }

    /// 会话式提交一次移动（复用 `commit_move` 的形状，键固定）。
    fn commit_session_move(history: &mut History, doc: &mut Document, dx: f64) {
        let change = {
            let mut element = doc.pages[0].elements[0].clone();
            if let Element::Shape(shape) = &mut element {
                shape.base.x += dx;
            }
            element
        };
        let change = ops::update_elements(&doc.pages[0], &[change]).expect("变更");
        change.apply(doc).expect("应用");
        history.commit_session(change, "page.frame".to_string());
    }
}

#[cfg(test)]
mod summary_tests {
    use super::*;
    use crate::engine::model::{AutoFit, Element, ElementBase, ShapeElement, ShapeKind};

    /// 一页（id = p1）上一个矩形 a、一个文本框 t 的文档。
    fn doc_with_two() -> Document {
        let mut doc = Document::new("测试", crate::engine::model::PageSize::A4_LANDSCAPE);
        let page = doc.pages.last_mut().expect("默认页");
        page.id = "p1".to_string();
        let mut shape = ShapeElement::new(0.0, 0.0, 10.0, 10.0, ShapeKind::Rectangle);
        shape.base.id = "a".to_string();
        let mut text = crate::engine::model::TextElement {
            base: ElementBase::new(100.0, 0.0, 80.0, 20.0),
            style: Default::default(),
            text: crate::engine::model::TextProps {
                content: "开始".to_string(),
                style: Default::default(),
                auto_fit: AutoFit::None,
                wrap: true,
            },
        };
        text.base.id = "t".to_string();
        page.elements = vec![Element::Shape(shape), Element::Text(text)];
        doc
    }

    fn page(doc: &mut Document) -> &mut Page {
        doc.pages.first_mut().expect("页面")
    }

    fn page_of(doc: &Document) -> &Page {
        doc.pages.first().expect("页面")
    }

    /// 插入一个新矩形（依次叫 n1、n2…），落一步历史。
    fn insert(history: &mut History, doc: &mut Document, id: &str) {
        let mut element = ShapeElement::new(200.0, 200.0, 10.0, 10.0, ShapeKind::Rectangle);
        element.base.id = id.to_string();
        let change = ops::insert_elements(page(doc), &[Element::Shape(element)]);
        change.apply(doc).expect("应用");
        history.commit(change, None);
    }

    /// 把 a 右移 dx，落一步历史（`key` 是合并键）。
    fn r#move(history: &mut History, doc: &mut Document, dx: f64, key: Option<&str>) {
        let mut moved = page_of(doc).elements[0].clone();
        if let Element::Shape(shape) = &mut moved {
            shape.base.x += dx;
        }
        let change = ops::update_elements(page(doc), &[moved]).expect("变更");
        change.apply(doc).expect("应用");
        history.commit(change, key.map(str::to_string));
    }

    fn kinds(summary: &HistorySummary) -> (Vec<HistoryKind>, Vec<HistoryKind>) {
        (
            summary.undo.iter().map(|row| row.kind).collect(),
            summary.redo.iter().map(|row| row.kind).collect(),
        )
    }

    #[test]
    fn top_and_undo_depth_track_the_newest_step() {
        let mut doc = doc_with_two();
        let mut history = History::new();
        assert_eq!(history.top(), None, "空栈没有栈顶");
        assert_eq!(history.undo_depth(), 0);

        insert(&mut history, &mut doc, "n1");
        r#move(&mut history, &mut doc, 10.0, None);
        assert_eq!(history.undo_depth(), 2);
        let top = HistoryEntry {
            kind: HistoryKind::Move,
            count: 1,
        };
        assert_eq!(history.top(), Some(top), "栈顶是最近的一步");
        assert_eq!(
            history.top(),
            history.summary().undo.first().cloned(),
            "与摘要的第一行是同一步"
        );

        // 撤销一步：栈顶换成更早的那一步、深度减一；重做回来原样
        history.undo(&mut doc).expect("撤销").expect("一步");
        assert_eq!(history.undo_depth(), 1);
        assert_eq!(history.top().map(|top| top.kind), Some(HistoryKind::Insert));
        history.redo(&mut doc).expect("重做").expect("一步");
        assert_eq!(history.undo_depth(), 2);
        assert_eq!(history.top().map(|top| top.kind), Some(HistoryKind::Move));

        // 带合并键的微调并进栈顶：深度不变、栈顶还是那一步
        history.undo(&mut doc).expect("撤销").expect("一步");
        r#move(&mut history, &mut doc, 5.0, Some("nudge"));
        assert_eq!(history.undo_depth(), 2, "第一次带键的微调另立一步");
        r#move(&mut history, &mut doc, 2.0, Some("nudge"));
        assert_eq!(history.undo_depth(), 2, "同键的第二次并进栈顶");
        assert_eq!(
            history.top(),
            Some(HistoryEntry {
                kind: HistoryKind::Move,
                count: 1,
            })
        );
    }

    #[test]
    fn summary_lists_undo_newest_first_and_redo_next_first() {
        let mut doc = doc_with_two();
        let mut history = History::new();
        let (undo, redo) = kinds(&history.summary());
        assert!(undo.is_empty() && redo.is_empty(), "空历史");

        insert(&mut history, &mut doc, "n1");
        r#move(&mut history, &mut doc, 10.0, None);
        let deleted = ops::delete_elements(page_of(&doc), &["t"]).expect("删除");
        deleted.apply(&mut doc).expect("应用");
        history.commit(deleted, None);

        // 撤销栈：最近的（删除）在最上面，最早（插入）在最下面
        let summary = history.summary();
        let (undo, redo) = kinds(&summary);
        assert_eq!(
            undo,
            vec![HistoryKind::Delete, HistoryKind::Move, HistoryKind::Insert]
        );
        assert!(redo.is_empty());
        let counts: Vec<u32> = summary.undo.iter().map(|row| row.count).collect();
        assert_eq!(counts, vec![1, 1, 1]);
        assert_eq!(summary.limit, DEFAULT_HISTORY_LIMIT as u32);

        // 撤销两步：这两步按「下一步在前」进重做栈
        history.undo(&mut doc).expect("撤销").expect("一步");
        history.undo(&mut doc).expect("撤销").expect("一步");
        let (undo, redo) = kinds(&history.summary());
        assert_eq!(undo, vec![HistoryKind::Insert]);
        assert_eq!(
            redo,
            vec![HistoryKind::Move, HistoryKind::Delete],
            "先撤销的那一步后重做，排在后面"
        );

        // 重做一步：回到撤销栈顶，种类不变
        history.redo(&mut doc).expect("重做").expect("一步");
        let (undo, redo) = kinds(&history.summary());
        assert_eq!(undo, vec![HistoryKind::Move, HistoryKind::Insert]);
        assert_eq!(redo, vec![HistoryKind::Delete]);
    }

    #[test]
    fn consecutive_steps_of_the_same_kind_stay_separate() {
        let mut doc = doc_with_two();
        let mut history = History::new();
        for dx in [1.0, 2.0, 3.0] {
            r#move(&mut history, &mut doc, dx, None);
        }
        assert_eq!(
            kinds(&history.summary()).0,
            vec![HistoryKind::Move, HistoryKind::Move, HistoryKind::Move]
        );
    }

    #[test]
    fn merged_nudges_are_a_single_row_with_the_element_count() {
        let mut doc = doc_with_two();
        let mut history = History::new();
        for dx in [1.0, 1.0, 1.0] {
            r#move(&mut history, &mut doc, dx, Some("nudge"));
        }
        let summary = history.summary();
        assert_eq!(summary.undo.len(), 1, "连续微调并成一步，列表里只有一行");
        assert_eq!(summary.undo[0].count, 1);
        assert_eq!(summary.undo[0].kind, HistoryKind::Move);
    }

    #[test]
    fn an_explicit_kind_wins_over_what_the_content_looks_like() {
        let mut doc = doc_with_two();
        let mut history = History::new();
        let mut element = ShapeElement::new(0.0, 50.0, 10.0, 10.0, ShapeKind::Rectangle);
        element.base.id = "n1".to_string();
        let change = ops::insert_elements(page_of(&doc), &[Element::Shape(element)]);
        change.apply(&mut doc).expect("应用");
        // 粘贴落下来的与插入同形：调用方说是粘贴就是粘贴
        history.commit_as(change, None, HistoryKind::Paste, 1);
        assert_eq!(kinds(&history.summary()).0, vec![HistoryKind::Paste]);
    }

    #[test]
    fn a_gesture_step_is_labelled_from_the_gesture_not_the_diff() {
        let mut doc = doc_with_two();
        let mut history = History::new();
        // 拖动复制：diff 出来只是「多了两个元素」，没有标注的话会被当成插入
        history.begin_gesture(page_of(&doc));
        history.set_gesture_kind(HistoryKind::Duplicate);
        let copies = page_of(&doc).elements.clone();
        page(&mut doc).elements.extend(copies);
        assert!(history.end_gesture(page(&mut doc), 0));
        let summary = history.summary();
        assert_eq!(kinds(&summary).0, vec![HistoryKind::Duplicate]);
        assert_eq!(summary.undo[0].count, 2);

        // 没标注的手势：按 diff 的内容判定
        history.begin_gesture(page_of(&doc));
        r#move(&mut history, &mut doc, 5.0, None);
        assert!(!history.in_gesture(), "提交会放弃手势，那次移动自己是一步");
        history.begin_gesture(page_of(&doc));
        if let Element::Shape(shape) = &mut page(&mut doc).elements[0] {
            shape.base.x += 7.0;
        }
        assert!(history.end_gesture(page(&mut doc), 0));
        let summary = history.summary();
        assert_eq!(
            kinds(&summary).0,
            vec![HistoryKind::Move, HistoryKind::Move, HistoryKind::Duplicate]
        );
    }

    #[test]
    fn jumping_back_and_forth_restores_the_stacks_exactly() {
        let mut doc = doc_with_two();
        let mut history = History::new();
        insert(&mut history, &mut doc, "n1");
        r#move(&mut history, &mut doc, 10.0, None);
        insert(&mut history, &mut doc, "n2");
        let deleted = ops::delete_elements(page_of(&doc), &["t"]).expect("删除");
        deleted.apply(&mut doc).expect("应用");
        history.commit(deleted, None);
        let before = doc.clone();
        let before_summary = history.summary();
        assert_eq!(before_summary.undo.len(), 4);

        // 一次撤销三步：回到「只插入过 n1」的现场；三条步骤原样进了重做栈
        let applied = history
            .undo_to(&mut doc, 3)
            .expect("撤销")
            .expect("有可撤销的");
        assert_eq!(
            applied.elements.len(),
            1,
            "返回的是最后（最早）撤销的那一步：删除 t"
        );
        assert!(
            page_of(&doc)
                .elements
                .iter()
                .any(|element| element.base().id == "t"),
            "t 回来了"
        );
        assert!(!page_of(&doc)
            .elements
            .iter()
            .any(|element| element.base().id == "n2"));
        assert_eq!(page_of(&doc).elements[0].base().x, 0.0, "移动退回去了");
        let (undo, redo) = kinds(&history.summary());
        assert_eq!(undo, vec![HistoryKind::Insert]);
        assert_eq!(
            redo,
            // 最晚撤销的（移动）最先重做，排在最前
            vec![HistoryKind::Move, HistoryKind::Insert, HistoryKind::Delete]
        );

        // 一次重做三步：文档与两个栈都回到跳转前
        history
            .redo_to(&mut doc, 3)
            .expect("重做")
            .expect("有可重做的");
        assert_eq!(doc, before, "场景与跳转前一致");
        assert_eq!(
            history.summary(),
            before_summary,
            "撤销栈原样回来，重做栈清空"
        );

        // 再一次跳过去、一步一步走回来：也回到同一处
        history.undo_to(&mut doc, 3).expect("撤销").expect("一步");
        for _ in 0..3 {
            history.redo(&mut doc).expect("重做").expect("一步");
        }
        assert_eq!(doc, before);
        assert_eq!(history.summary(), before_summary);
    }

    #[test]
    fn jumping_past_the_end_stops_there_and_is_harmless() {
        let mut doc = doc_with_two();
        let start = doc.clone();
        let mut history = History::new();
        insert(&mut history, &mut doc, "n1");
        // 比栈里的步数多：到头为止
        assert!(history.undo_to(&mut doc, 100).expect("撤销").is_some());
        assert_eq!(doc, start);
        assert!(!history.can_undo());
        assert_eq!(history.summary().undo.len(), 0);
        assert_eq!(history.summary().redo.len(), 1);
        // 没有可跳的：什么都不做，也不报错
        assert!(history.undo_to(&mut doc, 5).expect("撤销").is_none());
        assert!(
            history.undo_to(&mut doc, 0).expect("撤销").is_none(),
            "零步是空操作"
        );
        assert_eq!(doc, start);
        // 零步不消耗重做栈
        assert_eq!(history.summary().redo.len(), 1);
        // 重做过头同理
        assert!(history.redo_to(&mut doc, 100).expect("重做").is_some());
        assert!(page_of(&doc)
            .elements
            .iter()
            .any(|element| element.base().id == "n1"));
        assert!(history.redo_to(&mut doc, 1).expect("重做").is_none());
    }

    #[test]
    fn summary_reports_the_limit_in_force() {
        let mut doc = doc_with_two();
        let mut history = History::new();
        assert_eq!(history.summary().limit, DEFAULT_HISTORY_LIMIT as u32);
        history.set_limit(7);
        assert_eq!(history.summary().limit, 7);
        // 撤销层数降到比已有的步数少：摘要只剩留得下的那几步
        let mut limited = History::new().with_limit(2);
        for id in ["n1", "n2", "n3"] {
            insert(&mut limited, &mut doc, id);
        }
        let summary = limited.summary();
        assert_eq!(summary.limit, 2);
        assert_eq!(
            summary.undo.len(),
            2,
            "最旧的那一步按上限淘汰，摘要里也没有它"
        );
    }
}
