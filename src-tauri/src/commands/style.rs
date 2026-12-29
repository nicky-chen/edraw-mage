//! 样式与文字命令：样式提交（填充 / 线条 / 连接线线型与箭头 / 阴影 / 文字色）、文字样式与文字块属性
//! （自动换行 / 文本框大小随文字走）、文字内容提交、格式刷。全部返回场景快照；改到文档的
//! 命令随后自动保存草稿。
//!
//! 样式补丁只改给出的字段（`None` = 不改），作用对象是当前选择集，跳过隐藏、锁定与受保护的对象。
//! 形状吃填充（含渐变、透明度）、描边与阴影，文本框吃文字
//! 后面的底与边框（同一套填充 / 线条），连接线吃线条 / 箭头 / 线型。
//!
//! 保护清单（见 `engine::protection`）：锁了「样式」的元素，样式 / 文字样式 / 快速样式 / 格式刷
//! 都不生效；锁了「编辑文本」的元素文字样式与文字提交不生效。一次作用到多个元素时（多选、
//! 整组、格式刷一次刷多个）锁了「组合样式」的元素不生效、锁了「组合填充」的元素只有填充不生效；
//! 只选中它自己时照常。被保护的元素静默跳过，其余的照常改。
//! 界面下发的色值一律先校验（`#rrggbb` / `#aarrggbb`），不合法报 `invalid_input`。

use tauri::State;

use crate::commands::{
    active_page, commit_autosave, commit_change, commit_change_as, editor_of_mut, scene_snapshot,
};
use crate::engine::dto::{
    SceneDto, ShadowEdit, ShadowPatch, StyleCopyRequest, StyleRequest, TextCommitRequest,
    TextStylePatch, TextStyleRequest,
};
use crate::engine::geom::{rotate_vector, Point};
use crate::engine::history_kind::HistoryKind;
use crate::engine::layers;
use crate::engine::model::{
    AutoFit, Element, Fill, FillKind, LineStyle, Page, Shadow, ShapeElement, ShapeStyle, Stroke,
    TextProps, TextStyle, TileFill, TileStyle, VAlign,
};
use crate::engine::ops;
use crate::engine::protection::ProtectionAspect;
use crate::engine::render;
use crate::engine::shapes::shape_text_box;
use crate::engine::text::TextMeasurer;
use crate::engine::theme::validate_color;
use crate::error::{AppError, AppResult};
use crate::store::{Editor, EngineState, SharedState};

/// 排版输入发生变化时重新计算高度。着色、高光、装饰等操作不改文字框尺寸。
fn refits_text(req: &TextStyleRequest) -> bool {
    let style = &req.style;
    style.letter_spacing.is_some()
        || style.writing_mode.is_some()
        || req.wrap.is_some()
        || req.auto_fit.is_some()
        || style.font_size.is_some()
        || style.font_size_delta.is_some()
        || style.font_family.is_some()
        || style.western_font.is_some()
        || style.indent_left.is_some()
        || style.indent_right.is_some()
        || style.indent_first.is_some()
        || style.space_before.is_some()
        || style.space_after.is_some()
        || style.line_height.is_some()
        || style.script.is_some()
        || style.bold.is_some()
        || style.italic.is_some()
        || style.list.is_some()
        || style.list_format.is_some()
}

fn allows_auto_height(element: &Element) -> bool {
    let base = element.base();
    let dimension = if matches!(element, Element::Text(t) if t.text.style.vertical()) {
        ProtectionAspect::Width
    } else {
        ProtectionAspect::Height
    };
    !base.protects(dimension) && !base.protects(ProtectionAspect::Aspect)
}

/// 校验样式请求里的色值：填充（单色或渐变的两色）、线条、阴影、文字色。
fn validate_style_request(req: &StyleRequest) -> AppResult<()> {
    if let Some(fill) = &req.fill {
        for tone in [&fill.tone, &fill.end_tone].into_iter().flatten() {
            validate_color(&tone.base, "亮度基色")?;
        }
        match &fill.kind {
            FillKind::None | FillKind::Image => {}
            FillKind::Solid => {
                if let Some(color) = &fill.color {
                    validate_color(color, "填充颜色")?;
                }
            }
            FillKind::Gradient => {
                if let Some(color) = &fill.color {
                    validate_color(color, "渐变起始颜色")?;
                }
                if let Some(gradient) = &fill.gradient {
                    validate_color(&gradient.to, "渐变终止颜色")?;
                }
            }
            // 图案 / 纹理：前景色在 `color` 上，背景色在单元数据里
            FillKind::Pattern | FillKind::Texture => {
                let what = match fill.kind {
                    FillKind::Texture => "纹理",
                    _ => "图案",
                };
                if let Some(color) = &fill.color {
                    validate_color(color, &format!("{what}前景色"))?;
                }
                if let Some(background) = fill.tile.as_ref().map(|tile| tile.background.as_str()) {
                    validate_color(background, &format!("{what}背景色"))?;
                }
            }
        }
    }
    if let Some(stroke) = &req.stroke {
        if let Some(to) = &stroke.line_gradient_to {
            validate_color(to, "线条渐变终止色")?;
        }
        if stroke
            .line_gradient_angle
            .is_some_and(|angle| !angle.is_finite())
        {
            return Err(AppError::InvalidInput("渐变角度无效".into()));
        }
        if let Some(g) = &stroke.line_gradient {
            validate_color(&g.to, "线条渐变终止色")?;
            if !g.angle.is_finite() {
                return Err(AppError::InvalidInput("渐变角度无效".into()));
            }
        }
        if let Some(color) = &stroke.color {
            validate_color(color, "线条颜色")?;
        }
    }
    if let Some(ShadowPatch::Set(shadow)) = &req.shadow {
        validate_color(&shadow.color, "阴影颜色")?;
    }
    if let Some(ShadowEdit::Color(color)) = &req.shadow_edit {
        validate_color(color, "阴影颜色")?;
    }
    if let Some(color) = &req.text_color {
        validate_color(color, "文字颜色")?;
    }
    Ok(())
}

/// 这次样式命令是不是「一次作用到多个元素」（多选、整组、格式刷一次刷多个）：保护清单的
/// 「组合样式 / 组合填充」只在这种情况下拦（只选中它自己时照常）。`count` 是作用对象的个数。
fn applies_to_many(count: usize) -> bool {
    count > 1
}

/// 元素的样式命令被保护清单拦下：锁了「样式」；或者这是一次多选的套用而它锁了「组合样式」。
fn style_blocked(base: &crate::engine::model::ElementBase, many: bool) -> bool {
    base.protects(ProtectionAspect::Style) || (many && base.protection.group_style)
}

/// 多选套用时元素只拦填充的那一项（「组合填充」）。
fn fill_blocked(base: &crate::engine::model::ElementBase, many: bool) -> bool {
    many && base.protection.group_fill
}

/// 把 `target` 的填充换回 `original` 的（图形的填充、文本框的底；连接线没有填充）：格式刷整套
/// 套用之后，「组合填充」保护的元素把填充还原回去。
fn restore_fill(target: &mut Element, original: &Element) {
    match (target, original) {
        (Element::Shape(shape), Element::Shape(source)) => {
            shape.style.fill = source.style.fill.clone()
        }
        (Element::Text(text), Element::Text(source)) => text.style.fill = source.style.fill.clone(),
        _ => {}
    }
}

/// 批量换色只改匹配的色值。每个通道独立选择，保留原有渐变、图案和线型。
fn replace_colors(
    state: &mut EngineState,
    request: &crate::engine::dto::ColorReplacement,
    zoom: f64,
) -> AppResult<SceneDto> {
    use std::collections::HashSet;
    let target = validate_color(&request.target, "替换颜色")?;
    // 旧文档可能含 #aarrggbb。同一 RGB 共用色块，保留每个对象原有的 alpha。
    let rgb = |value: &str| crate::engine::theme::parse_color(value).map(|(r, g, b, _)| (r, g, b));
    let palette = |colors: &[String]| -> AppResult<HashSet<_>> {
        colors
            .iter()
            .map(|value| rgb(value).ok_or_else(|| AppError::InvalidInput("原始颜色不合法".into())))
            .collect()
    };
    let fills = palette(&request.fills)?;
    let strokes = palette(&request.strokes)?;
    let target_rgb = rgb(target);
    let replace = |value: &mut String, colors: &HashSet<_>| {
        let current = rgb(value);
        if current == target_rgb || !current.is_some_and(|color| colors.contains(&color)) {
            return false;
        }
        value.replace_range(value.len() - 6.., &target[target.len() - 6..]);
        true
    };
    let editor = editor_of_mut(state)?;
    super::edit::abandon_gesture(editor);
    let page = active_page(editor)?;
    if page.id != request.page_id {
        return Err(AppError::InvalidInput("换色页面已切换".into()));
    }
    let selected: HashSet<_> = editor.selection.iter().collect();
    let scope = |element: &&Element| {
        (!request.selection_only || selected.contains(&element.base().id))
            && !layers::is_hidden(page, element)
            && !layers::is_locked(page, element)
    };
    let many = page.elements.iter().filter(scope).take(2).count() > 1;
    let mut updated = Vec::new();
    for original in page.elements.iter().filter(scope) {
        if style_blocked(original.base(), many) {
            continue;
        }
        let mut element = original.clone();
        let (fill, color, width, gradient) = match &mut element {
            Element::Connector(c) => (
                None,
                &mut c.style.color,
                c.style.width,
                &mut c.style.line_gradient,
            ),
            other => {
                let (fill, stroke) = match other {
                    Element::Shape(s) => (
                        s.data_rule.is_none().then_some(&mut s.style.fill),
                        &mut s.style.stroke,
                    ),
                    Element::Text(t) => (Some(&mut t.style.fill), &mut t.style.stroke),
                    Element::Image(i) => (None, &mut i.style.stroke),
                    Element::Connector(_) => unreachable!(),
                };
                (
                    fill,
                    &mut stroke.color,
                    stroke.width,
                    &mut stroke.line_gradient,
                )
            }
        };
        if width > 0.0 {
            replace(color, &strokes);
            if let Some(end) = gradient {
                replace(&mut end.to, &strokes);
            }
        }
        if let Some(f) =
            fill.filter(|f| f.kind != FillKind::None && !fill_blocked(original.base(), many))
        {
            if f.color.as_mut().is_some_and(|color| replace(color, &fills)) {
                f.tone = None;
            }
            let end = match f.kind {
                FillKind::Gradient => f.gradient.as_mut().map(|g| &mut g.to),
                FillKind::Pattern | FillKind::Texture => f.tile.as_mut().map(|t| &mut t.background),
                _ => None,
            };
            if end.is_some_and(|color| replace(color, &fills)) {
                f.end_tone = None;
            }
        }
        if &element != original {
            updated.push(element);
        }
    }
    let change = ops::update_elements(page, &updated)?;
    commit_change_as(editor, change, None, HistoryKind::StyleSet)?;
    commit_autosave(state)?;
    scene_snapshot(state, zoom)
}

/// 对当前选择集改样式：形状吃填充 / 描边 / 阴影，文本框吃文字后面的底与边框，连接线吃线条 /
/// 箭头 / 线型（以及自动避障开关）；给了 `text_color` 时连文字色一起改（快速样式一步到位）。
pub fn handle_element_style_set(state: &mut EngineState, req: StyleRequest) -> AppResult<SceneDto> {
    if let Some(colors) = &req.replace_colors {
        return replace_colors(state, colors, req.zoom);
    }
    if let Some(fill) = req.fill.as_ref().filter(|f| f.kind == FillKind::Image) {
        let image = fill
            .image
            .as_ref()
            .ok_or_else(|| AppError::InvalidInput("缺少填充图片".into()))?;
        let (width, height) = image.pixel_size();
        if !image.valid_dimensions() || !state.db.matches_image(&image.asset_id, width, height)? {
            return Err(AppError::InvalidInput("填充图片无效".into()));
        }
    }
    let zoom = req.zoom;
    let text_defaults = state.settings.text.text_style();
    {
        let editor = editor_of_mut(state)?;
        let page = active_page(editor)?.clone();
        validate_style_request(&req)?;
        // 文字色走与文字样式命令同一条路：还没输入文字的图形也记下，之后输入就用它
        let text_patch = req.text_color.as_ref().map(|color| TextStylePatch {
            color: Some(color.clone()),
            ..Default::default()
        });
        let many = applies_to_many(
            page.elements
                .iter()
                .filter(|element| editor.selection.contains(&element.base().id))
                .count(),
        );
        let updated: Vec<Element> = page
            .elements
            .iter()
            .filter(|element| editor.selection.contains(&element.base().id))
            .filter(|element| {
                layers::allows_edit(&page, element) && !style_blocked(element.base(), many)
            })
            .map(|element| {
                // 「组合填充」：多选套用时填充这一项不生效（线条、阴影、文字照常）
                let request = if fill_blocked(element.base(), many) {
                    StyleRequest {
                        fill: None,
                        fill_opacity: None,
                        ..req.clone()
                    }
                } else {
                    req.clone()
                };
                let mut element = apply_style(element, &request, &page);
                // 文字色与文字样式命令同一条路：「阻止编辑文本」的元素不吃
                if let Some(patch) = &text_patch {
                    if !element.base().protects(ProtectionAspect::Text) {
                        if let Some(restyled) =
                            apply_text_style(&element, patch, &text_defaults, None, None)
                        {
                            element = restyled;
                        }
                    }
                }
                element
            })
            .collect();
        let change = ops::update_elements(&page, &updated)?;
        commit_change(editor, change, None)?;
    }
    commit_autosave(state)?;
    scene_snapshot(state, zoom)
}

/// 把界面下发的填充收进 0–1：不透明度越界按两端的值算，不是数字按不透明算。
/// 图案 / 纹理一定带着单元数据（样式与种类对不上族时按种类的默认样式；没给的颜色补默认值，
/// 给了的一般先经 `validate_style_request` 校验过），其余种类不带单元数据。
fn normalize_fill(mut fill: Fill) -> Fill {
    fill.opacity = if fill.opacity.is_finite() {
        fill.opacity.clamp(0.0, 1.0)
    } else {
        1.0
    };
    if fill.kind == FillKind::Image {
        return Fill {
            kind: FillKind::Image,
            image: fill.image,
            opacity: fill.opacity,
            ..Fill::none()
        };
    }
    fill.image = None;
    if fill.is_tiled() {
        let defaults = ShapeStyle::default();
        let style = fill
            .tile_style()
            .unwrap_or_else(|| TileStyle::default_for(fill.kind));
        let background = fill
            .tile
            .map(|tile| tile.background)
            .filter(|background| !background.is_empty())
            .unwrap_or_else(|| defaults.fill.flat_color().expect("默认填充色").to_string());
        if fill.color.as_deref().is_none_or(str::is_empty) {
            fill.color = Some(defaults.stroke.color);
        }
        fill.tile = Some(TileFill { style, background });
    } else {
        fill.tile = None;
    }
    let end = match fill.kind {
        FillKind::Gradient => fill.gradient.as_mut().map(|gradient| &mut gradient.to),
        FillKind::Pattern | FillKind::Texture => {
            fill.tile.as_mut().map(|tile| &mut tile.background)
        }
        _ => None,
    };
    for (channel, color) in [
        (&mut fill.tone, fill.color.as_mut()),
        (&mut fill.end_tone, end),
    ] {
        if let (Some(mut tone), Some(color)) = (channel.take(), color) {
            tone.percent = tone.percent.clamp(-100, 100);
            if tone.percent == 0 {
                *color = tone.base;
            } else if let Some(result) =
                crate::engine::theme::tint_shade(&tone.base, f64::from(tone.percent) / 100.0)
            {
                *color = result;
                *channel = Some(tone);
            }
        }
    }
    fill
}

fn patch_fill(fill: &mut Fill, req: &StyleRequest) {
    if let Some(next) = &req.fill {
        *fill = normalize_fill(next.clone());
    }
    if let Some(opacity) = req.fill_opacity {
        if fill.kind != FillKind::None {
            fill.opacity = opacity.clamp(0.0, 1.0);
        }
    }
}

fn patch_shadow(slot: &mut Option<Shadow>, req: &StyleRequest) {
    match &req.shadow {
        Some(ShadowPatch::None) => *slot = None,
        Some(ShadowPatch::Set(shadow)) => {
            *slot = Some(Shadow {
                opacity: shadow.opacity.clamp(0., 1.),
                blur: shadow.blur.max(0.),
                size: shadow.size.map(|s| s.clamp(1., 200.)),
                ..shadow.clone()
            });
        }
        None => {}
    }
    if let Some(size) = req.shadow_size.filter(|v| v.is_finite()) {
        slot.get_or_insert_with(Shadow::default).size = Some(size.clamp(1., 200.) as f32);
    }
    let Some(edit) = &req.shadow_edit else { return };
    if let ShadowEdit::Position(kind) = edit {
        slot.get_or_insert_with(Shadow::default).shadow_kind = *kind;
        return;
    }
    let Some(s) = slot else { return };
    use ShadowEdit::*;
    match edit {
        Color(value) => s.color.clone_from(value),
        Opacity(v) => s.opacity = v.clamp(0., 1.),
        Size(v) => s.size = Some(v.clamp(1., 200.) as f32),
        Blur(v) => s.blur = v.clamp(0., 100.),
        OffsetX(v) => s.offset_x = v.clamp(-200., 200.),
        OffsetY(v) => s.offset_y = v.clamp(-200., 200.),
        Angle(_) | Distance(_) => {
            let angle = if let Angle(v) = edit {
                v.to_radians()
            } else {
                s.offset_y.atan2(s.offset_x)
            };
            let distance = if let Distance(v) = edit {
                v.clamp(0., 200.)
            } else {
                s.offset_x.hypot(s.offset_y)
            };
            s.offset_x = distance * angle.cos();
            s.offset_y = distance * angle.sin();
        }
        Position(_) => unreachable!(),
    }
}

/// 给选中的元素套样式补丁。`page` 是它所在的页：换连接线线型时按现有路线重新采样 / 布线要用。
fn apply_style(element: &Element, req: &StyleRequest, page: &Page) -> Element {
    let mut element = element.clone();
    match &mut element {
        Element::Shape(shape) => {
            patch_fill(&mut shape.style.fill, req);
            if let Some(patch) = &req.stroke {
                patch_stroke(&mut shape.style.stroke, patch);
                if let Some(on) = patch.sketch {
                    shape.style.stroke.sketch = on.then_some(true);
                }
            }
            patch_shadow(&mut shape.style.shadow, req);
        }
        // 文本框的底与边框：与图形共用同一套填充 / 线条
        Element::Text(text) => {
            patch_fill(&mut text.style.fill, req);
            if let Some(patch) = &req.stroke {
                patch_stroke(&mut text.style.stroke, patch);
            }
        }
        Element::Image(image) => {
            // 图片吃边框（线条）与阴影，不吃填充
            if let Some(patch) = &req.stroke {
                patch_stroke(&mut image.style.stroke, patch);
            }
            patch_shadow(&mut image.style.shadow, req);
        }
        Element::Connector(connector) => {
            if let Some(patch) = &req.stroke {
                patch_line(&mut connector.style, patch);
            }
            // 线型互转：改成自由曲线按现有路线采样，从自由曲线改出去重新布线
            if let Some(kind) = req.connector_kind {
                crate::engine::freehand::change_kind(page, connector, kind);
            }
            if let Some(arrow) = req.begin_arrow {
                connector.style.begin_arrow = arrow;
            }
            if let Some(arrow) = req.end_arrow {
                connector.style.end_arrow = arrow;
            }
            if let Some(on) = req.flow_animation {
                connector.flow_animation = on.then_some(true);
            }
            if let Some(avoid) = req.avoid {
                if connector.connector == crate::engine::model::ConnectorKind::Orthogonal {
                    connector.detached_dirs = None;
                }
                connector.avoid = avoid;
            }
        }
    }
    element
}

/// 连接线线型的字段级补丁：线帽与描边共用，箭头倍率只给连接线。
fn patch_line(line: &mut LineStyle, patch: &crate::engine::dto::StrokePatch) {
    let mut stroke = Stroke {
        line_cap: line.line_cap,
        arrow_scale: line.arrow_scale,
        begin_arrow_scale: line.begin_arrow_scale,
        end_arrow_scale: line.end_arrow_scale,
        corner_radius: line.corner_radius,
        sketch: line.sketch,
        compound: line.compound,
        line_gradient: line.line_gradient.clone(),
        color: line.color.clone(),
        width: line.width,
        dash: line.dash,
        opacity: line.opacity,
    };
    patch_stroke(&mut stroke, patch);
    line.corner_radius = stroke.corner_radius;
    line.color = stroke.color;
    line.width = stroke.width;
    line.dash = stroke.dash;
    line.opacity = stroke.opacity;
    line.line_cap = stroke.line_cap;
    if let Some(on) = patch.sketch {
        line.sketch = on.then_some(true);
    }
    line.compound = stroke.compound;
    line.line_gradient = stroke.line_gradient;
    let valid = |value: Option<f64>| value.filter(|n| n.is_finite()).map(|n| n.clamp(0.5, 3.));
    let both = valid(patch.arrow_scale);
    let begin = valid(patch.begin_arrow_scale).or(both);
    let end = valid(patch.end_arrow_scale).or(both);
    if begin.is_some() || end.is_some() {
        let [a, b] = line.arrow_scales();
        let (a, b) = (begin.unwrap_or(a), end.unwrap_or(b));
        line.arrow_scale = (a == b && a != 1.).then_some(a);
        line.begin_arrow_scale = (a != b).then_some(a);
        line.end_arrow_scale = (a != b).then_some(b);
    }
}

/// 形状描边（与文本框边框）的字段级补丁：颜色 / 粗细 / 虚线 / 不透明度。
fn patch_stroke(stroke: &mut Stroke, patch: &crate::engine::dto::StrokePatch) {
    if let Some(value) = patch.corner_radius.filter(|n| n.is_finite()) {
        stroke.corner_radius = (value > 0.).then_some(value.min(1000.));
    }
    if let Some(compound) = patch.compound {
        stroke.compound = (compound != Default::default()).then_some(compound);
    }
    if patch.clear_line_gradient == Some(true) {
        stroke.line_gradient = None;
    } else if let Some(g) = &patch.line_gradient {
        stroke.line_gradient = Some(g.clone());
    } else if let Some(gradient) = &mut stroke.line_gradient {
        if let Some(angle) = patch.line_gradient_angle {
            gradient.angle = angle;
        }
        if let Some(to) = &patch.line_gradient_to {
            gradient.to.clone_from(to);
        }
    }
    if let Some(cap) = patch.line_cap {
        stroke.line_cap = (cap != Default::default()).then_some(cap);
    }
    if let Some(color) = &patch.color {
        stroke.color = color.clone();
    }
    if let Some(width) = patch.width {
        stroke.width = width.max(0.0);
    }
    if let Some(dash) = patch.dash {
        stroke.dash = dash;
    }
    if let Some(opacity) = patch.opacity {
        stroke.opacity = opacity.clamp(0.0, 1.0);
    }
}

/// 对当前选择集里带文字的元素改文字样式与文字块属性（图形里的文字、连接线标注、文本框）。
/// 改了自动换行或「文本框大小随文字走」的，随文字走的元素接着按新排版重新定高。
///
/// 保护清单：锁了「样式」或「编辑文本」的元素不生效；一次作用到多个元素时锁了「组合样式」的
/// 元素不生效（见模块头）。
pub fn handle_text_style_set(
    state: &mut EngineState,
    req: TextStyleRequest,
) -> AppResult<SceneDto> {
    let zoom = req.zoom;
    // 还没有文字的图形第一次设字体：没给的项以「默认文字」为底
    let text_defaults = state.settings.text.text_style();
    {
        let editor = editor_of_mut(state)?;
        let _page = active_page(editor)?;
        if let Some(color) = &req.style.color {
            validate_color(color, "文字颜色")?;
        }
        if let Some(color) = &req
            .style
            .highlight
            .as_ref()
            .and_then(|patch| patch.color.as_ref())
        {
            validate_color(color, "高光颜色")?;
        }
    }
    let mut updated: Vec<Element> = {
        let editor = editor_of_mut(state)?;
        let page = active_page(editor)?;
        // 输入框只改当前文字。输入对象已离开选区时忽略迟到请求，不能回退到整组。
        let targets: std::collections::HashSet<_> = editor
            .selection
            .iter()
            .filter(|id| req.editing_id.as_ref().is_none_or(|target| target == *id))
            .collect();
        let many = applies_to_many(targets.len());
        page.elements
            .iter()
            .filter(|element| targets.contains(&element.base().id))
            .filter(|element| {
                layers::allows_edit(page, element)
                    && !style_blocked(element.base(), many)
                    && !element.base().protects(ProtectionAspect::Text)
            })
            .filter_map(|element| {
                apply_text_style(element, &req.style, &text_defaults, req.wrap, req.auto_fit)
            })
            .collect()
    };
    let refit = refits_text(&req);
    {
        let (editor, fonts) = super::editor_with_fonts(state)?;
        let page = active_page(editor)?;
        if refit {
            fit_to_text(fonts, page, &mut updated);
        }
        let mut change = ops::update_elements(page, &updated)?;
        if refit {
            change = fit_table_rows(fonts, page, change);
        }
        super::commit_change_record(
            editor,
            change,
            None,
            Some(HistoryKind::TextStyle),
            req.editing_id.is_some() && editor.selection.len() > 1,
        )?;
    }
    commit_autosave(state)?;
    scene_snapshot(state, zoom)
}

/// 工具栏和格式刷都可以给尚无文字的图形、连接线预设文字样式。
fn editable_text<'a>(element: &'a mut Element, defaults: &TextStyle) -> Option<&'a mut TextProps> {
    let blank = || TextProps::new(String::new(), defaults.clone());
    match element {
        Element::Shape(shape) => Some(shape.text.get_or_insert_with(blank)),
        Element::Connector(connector) => Some(connector.text.get_or_insert_with(blank)),
        Element::Text(text) => Some(&mut text.text),
        Element::Image(_) => None,
    }
}

/// 给元素改文字样式与文字块属性。图形 / 连接线还没有文字时也记下这次改动：挂一段空文字
/// 带上改过的样式，之后输入的文字就用它（字体、字号不必等输了字再调）。三种元素都参与更新；
/// `wrap` / `auto_fit` 为 `None` 的那一项不改。
fn apply_text_style(
    element: &Element,
    patch: &TextStylePatch,
    text_defaults: &TextStyle,
    wrap: Option<bool>,
    auto_fit: Option<AutoFit>,
) -> Option<Element> {
    let mut element = element.clone();
    let props = editable_text(&mut element, text_defaults)?;
    let mut style = props.style.clone();
    patch_text_style(&mut style, patch);
    // 已达边界的成员不重新排版，也不为原本没有文字的图形或连接线写入空样式。
    if patch.font_size_delta.is_some()
        && style == props.style
        && wrap.is_none()
        && auto_fit.is_none()
    {
        return None;
    }
    props.style = style;
    if let Some(value) = wrap {
        props.wrap = value;
    }
    if let Some(value) = auto_fit {
        props.auto_fit = value;
    }
    Some(element)
}

/// 「根据文字调整文本框大小」的元素按当前文字重新定高（空文字不动）：
/// - 文本框：高度等于文字块的高——顶对齐顶边不动、底对齐底边不动、居中的中线不动；
/// - 图形：只在文字装不下时长高，同样的锚点；装得下不动。
pub(super) fn fit_to_text(measurer: &dyn TextMeasurer, page: &Page, updated: &mut [Element]) {
    for element in updated {
        if !allows_auto_height(element) {
            continue;
        }
        match element {
            // 图片没有文字，尺寸不跟着文字走
            Element::Image(_) => {}
            Element::Text(text) => {
                if text.text.auto_fit == AutoFit::ResizeShape
                    && !text.text.content.trim().is_empty()
                {
                    let extent = box_extent(measurer, &text.text, &text.base);
                    crate::engine::placement::fit_text_box(page, text, extent);
                }
            }
            // 表格在整批文字修改完成后统一调行高，不能改变单格的位置或高度。
            Element::Shape(shape) if shape.table_cell.is_some() => {}
            Element::Shape(shape) => {
                if let Some(height) = shape_height_for_text(measurer, shape) {
                    grow_shape(shape, height);
                }
            }
            Element::Connector(_) => {}
        }
    }
}

pub(super) fn fit_table_rows(
    measurer: &dyn TextMeasurer,
    page: &Page,
    change: ops::ChangeSet,
) -> ops::ChangeSet {
    crate::engine::table::fit_rows(page, change, |cell| shape_height_for_text(measurer, cell))
}

/// 图形开了「根据文字调整」、文字装不下时装下文字块所需的高度（pt）；不需要长高返回 `None`。
/// 文字排在形状的文字区里（椭圆、符号的文字区比图形本身小），上下留白按图形高与文字区高之差算。
fn shape_height_for_text(measurer: &dyn TextMeasurer, shape: &ShapeElement) -> Option<f64> {
    let text = shape.text.as_ref()?;
    if text.auto_fit != AutoFit::ResizeShape || text.content.trim().is_empty() {
        return None;
    }
    let base = &shape.base;
    let area = shape_text_box(shape);
    let (area_width, area_height) = (area.width(), area.height());
    let block = render::text_block_height(measurer, text, area_width);
    let needed = if shape.text_frame.is_some() && area_height > 0.0 {
        block * base.height / area_height
    } else if shape.table_cell.is_some() {
        // 文字区可能因零内边距而比单元格大，扣回排版默认留白。
        block + base.height - area_height
    } else {
        block + (base.height - area_height).max(0.0)
    };
    (needed > base.height + 0.5).then_some(needed)
}

/// 把图形的高改成 `height`：文字顶对齐时顶边不动，底对齐时底边不动，居中的中线不动
/// （在图形自己的坐标系里算，旋转过的图形照样朝自己的下方长）。
fn grow_shape(shape: &mut ShapeElement, height: f64) {
    let v_align = shape
        .text
        .as_ref()
        .map(|text| text.style.v_align)
        .unwrap_or(VAlign::Middle);
    let grown = height - shape.base.height;
    shape.base.height = height;
    let lift = match v_align {
        VAlign::Top => 0.0,
        VAlign::Middle => grown / 2.0,
        VAlign::Bottom => grown,
    };
    let offset = rotate_vector(Point::new(0.0, -lift), shape.base.rotation);
    shape.base.x += offset.x;
    shape.base.y += offset.y;
}

/// 把字段级补丁套到一份文字样式上（`None` 的字段不改）：改选中元素的文字样式与插入带预置样式的
/// 文本框（`text_insert`）共用，两处的取值范围（字号下限、行距范围）才是同一套。
pub(crate) fn patch_text_style(style: &mut TextStyle, patch: &TextStylePatch) {
    if let Some(distance) = patch.letter_spacing {
        style.letter_spacing =
            (distance.is_finite() && distance != 0.).then_some(distance.clamp(-20., 100.));
    }
    if let Some(path) = patch.text_path {
        style.text_path = (path != crate::engine::model::TextPath::Flat).then_some(path);
        if style.text_path.is_some() {
            style.writing_mode = None;
        }
    }
    if let Some(mode) = patch.writing_mode {
        style.text_path = None;
        style.writing_mode =
            (mode == crate::engine::model::WritingMode::VerticalRl).then_some(mode);
    }
    if let Some(font_family) = &patch.font_family {
        style.font_family = font_family.clone();
    }
    if let Some(family) = &patch.western_font {
        style.western_font = (!family.trim().is_empty()).then(|| family.trim().to_owned());
    }
    if let Some(enabled) = patch.overline {
        style.overline = enabled.then_some(true);
    }
    for (target, value, minimum) in [
        (&mut style.indent_left, patch.indent_left, 0.0),
        (&mut style.indent_right, patch.indent_right, 0.0),
        (&mut style.indent_first, patch.indent_first, -3000.0),
        (&mut style.space_before, patch.space_before, 0.0),
        (&mut style.space_after, patch.space_after, 0.0),
    ] {
        if let Some(value) = value {
            let value = value.clamp(minimum, 3000.0);
            *target = (value != 0.0).then_some(value);
        }
    }
    if let Some(font_size) = patch.font_size {
        style.font_size = font_size.max(1.0);
    } else if let Some(delta) = patch.font_size_delta.filter(|d| d.is_finite()) {
        let size = style.font_size;
        // 导入文档可能超过输入框范围，增大不能反而缩小已有文字。
        if delta > 0. && size < 400. {
            style.font_size = (size + delta).min(400.);
        } else if delta < 0. && size > 1. {
            style.font_size = (size + delta).max(1.);
        }
    }
    if let Some(color) = &patch.color {
        style.color = color.clone();
    }
    if let Some(bold) = patch.bold {
        style.bold = bold;
    }
    if let Some(italic) = patch.italic {
        style.italic = italic;
    }
    if let Some(underline) = patch.underline {
        style.underline = underline;
    }
    if let Some(strike) = patch.strike {
        style.strike = strike;
    }
    if let Some(align) = patch.align {
        style.align = align;
    }
    if let Some(v_align) = patch.v_align {
        style.v_align = v_align;
    }
    if let Some(line_height) = patch.line_height {
        style.line_height = line_height.clamp(0.5, 4.0);
    }
    if let Some(list) = patch.list {
        style.list = list;
    }
    if let Some(format) = patch.list_format {
        style.list_format = Some(format);
        // 只给了格式、没给种类：种类跟着格式走（选了「①」就是编号列表）
        if patch.list.is_none() {
            style.list = format.kind();
        }
    }
    if let Some(script) = patch.script {
        style.script = script;
    }
    if let Some(highlight) = &patch.highlight {
        style.highlight = highlight.color.clone();
    }
}

/// 格式刷：把 `source` 的样式套到 `targets`——形状套填充（含透明度 / 渐变）/ 线条 / 阴影与文字样式，
/// 连接线套线型 / 箭头 / 线条与文字样式，文本框套底 / 边框与文字样式；类型不同时套对得上号的
/// 部分（见 [`copy_style`]），自动适应的目标按排版调整高度。
///
/// 保护清单：锁了「样式」的目标不吃；一次刷多个时锁了「组合样式」的目标不吃、锁了「组合填充」
/// 的目标只把填充还原回去（见模块头）。
pub fn handle_style_copy(state: &mut EngineState, req: StyleCopyRequest) -> AppResult<SceneDto> {
    let zoom = req.zoom;
    {
        let (editor, fonts) = super::editor_with_fonts(state)?;
        let page = active_page(editor)?;
        let source = page
            .elements
            .iter()
            .find(|element| element.base().id == req.source)
            .ok_or_else(|| AppError::NotFound(format!("元素 {} 不存在", req.source)))?;
        let ids: std::collections::HashSet<_> = req.targets.iter().collect();
        let targets: Vec<_> = page
            .elements
            .iter()
            .filter(|e| ids.contains(&e.base().id))
            .collect();
        let many = applies_to_many(targets.len());
        let mut refit_cells = std::collections::HashSet::new();
        let mut updated = Vec::new();
        for element in targets {
            if !layers::allows_edit(page, element) || style_blocked(element.base(), many) {
                continue;
            }
            let mut styled = copy_style(page, element, source);
            if fill_blocked(element.base(), many) {
                restore_fill(&mut styled, element);
            }
            if styled == *element {
                continue;
            }
            // 只刷到边框、颜色或装饰时，保留手工调整过的文字框和表格行高。
            if brush_changes_layout(element, &styled) {
                if matches!(element, Element::Shape(s) if s.table_cell.is_some()) {
                    refit_cells.insert(element.base().id.as_str());
                } else {
                    fit_to_text(fonts, page, std::slice::from_mut(&mut styled));
                }
            }
            updated.push(styled);
        }
        let mut change = ops::update_elements(page, &updated)?;
        if !refit_cells.is_empty() {
            change = crate::engine::table::fit_rows(page, change, |cell| {
                if refit_cells.contains(cell.base.id.as_str()) {
                    shape_height_for_text(fonts, cell)
                } else {
                    None
                }
            });
        }
        // 格式刷与改样式同形（填充、线条、文字格式一起换）：种类由命令给
        commit_change_as(editor, change, None, HistoryKind::StyleCopy)?;
    }
    commit_autosave(state)?;
    scene_snapshot(state, zoom)
}

/// 图形的描边 → 连接线的线条（箭头不变）。
fn stroke_to_line(stroke: &Stroke, current: &LineStyle) -> LineStyle {
    LineStyle {
        color: stroke.color.clone(),
        width: stroke.width,
        dash: stroke.dash,
        opacity: stroke.opacity,
        line_cap: stroke.line_cap,
        compound: stroke.compound,
        corner_radius: stroke.corner_radius,
        sketch: stroke.sketch,
        line_gradient: stroke.line_gradient.clone(),
        ..current.clone()
    }
}

/// 连接线的线条 → 图形的描边。
fn line_to_stroke(line: &LineStyle) -> Stroke {
    Stroke {
        line_cap: line.line_cap,
        arrow_scale: None,
        begin_arrow_scale: None,
        end_arrow_scale: None,
        corner_radius: line.corner_radius,
        sketch: line.sketch,
        compound: line.compound,
        line_gradient: line.line_gradient.clone(),
        color: line.color.clone(),
        width: line.width,
        dash: line.dash,
        opacity: line.opacity,
    }
}

/// 格式刷只修改目标支持的属性。连接线的控制点来自目标的路线，不能照搬源线的几何。
fn copy_style(page: &Page, element: &Element, source: &Element) -> Element {
    let mut styled = element.clone();
    match (&mut styled, source) {
        (Element::Shape(shape), Element::Shape(src)) => shape.style = src.style.clone(),
        (Element::Connector(connector), Element::Connector(src)) => {
            crate::engine::freehand::change_kind(page, connector, src.connector);
            connector.style = src.style.clone();
            connector.flow_animation = src.flow_animation;
        }
        (Element::Text(text), Element::Text(src)) => text.style = src.style.clone(),
        (Element::Image(image), Element::Image(src)) => image.style = src.style.clone(),
        (Element::Connector(connector), Element::Shape(src)) => {
            connector.style = stroke_to_line(&src.style.stroke, &connector.style);
        }
        (Element::Shape(shape), Element::Connector(src)) => {
            shape.style.stroke = line_to_stroke(&src.style);
        }
        _ => {}
    }
    if element.base().protects(ProtectionAspect::Text) {
        return styled;
    }
    let source_text = match source {
        Element::Shape(s) => s.text.as_ref(),
        Element::Connector(c) => c.text.as_ref(),
        Element::Text(t) => Some(&t.text),
        Element::Image(_) => None,
    };
    if let Some(text) = source_text {
        let line = matches!(element, Element::Connector(_));
        if let Some(target) = editable_text(&mut styled, &text.style) {
            let mut style = text.style.clone();
            // 路径排版只在线与线之间复制。普通横排文字不取消目标原有的沿线排版。
            if !line {
                style.text_path = None;
            } else if !matches!(source, Element::Connector(_)) && !style.vertical() {
                style.text_path = target.style.text_path;
            }
            target.style = style;
        }
    }
    styled
}

fn brush_changes_layout(before: &Element, after: &Element) -> bool {
    fn label(element: &Element) -> Option<&TextProps> {
        match element {
            Element::Shape(shape) => shape.text.as_ref(),
            Element::Text(text) => Some(&text.text),
            _ => None,
        }
    }
    let (Some(old), Some(new)) = (label(before), label(after)) else {
        return false;
    };
    if new.auto_fit != AutoFit::ResizeShape || old.style == new.style {
        return false;
    }
    let mut style = old.style.clone();
    style.color.clone_from(&new.style.color);
    style.highlight.clone_from(&new.style.highlight);
    style.underline = new.style.underline;
    style.overline = new.style.overline;
    style.strike = new.style.strike;
    style.align = new.style.align;
    style.v_align = new.style.v_align;
    style != new.style
}

/// 提交文字内容（双击编辑后）。内容原样保存：编辑框里看到的空格、空行都算内容，
/// 只有结尾那个「回车之后没接着输入」留下的换行不算（浏览器把它读成结尾的 `\n`）。
///
/// - 图形 / 连接线：没有文字时新建一份（沿用「默认文字」的样式），清空则删掉文字；
/// - 文本框：清空就是删掉它；开了「根据文字调整文本框大小」的高度跟着内容走——顶对齐往下长、
///   底对齐往上长、居中的两边一起长（「不自动调整」的保持原样）；
/// - 图形：开了「根据文字调整」且文字装不下时长高。
pub fn handle_text_commit(state: &mut EngineState, req: TextCommitRequest) -> AppResult<SceneDto> {
    let zoom = req.zoom;
    // 只读查看模式：文字提交（含空内容收走草稿）一律不动
    if state.editor.as_ref().is_some_and(|editor| editor.read_only) {
        return scene_snapshot(state, zoom);
    }
    let content = req.content.strip_suffix('\n').unwrap_or(&req.content);
    let empty = content.trim().is_empty();
    // 图形 / 连接线第一次输入文字：新建的文字用「默认文字」的样式
    let text_defaults = state.settings.text.text_style();
    let find = |editor: &Editor| -> AppResult<Element> {
        active_page(editor)?
            .elements
            .iter()
            .find(|element| element.base().id == req.id)
            .cloned()
            .ok_or_else(|| AppError::NotFound(format!("元素 {} 不存在", req.id)))
    };
    // 保护清单的「阻止编辑文本」：文字提交不生效（界面不会让它进入编辑，这里是给程序调用的兜底）。
    // 折叠组的占位代表同理：渲染项的 id 是它，但双击占位框是展开整组，文字不能写进它
    if state
        .editor
        .as_ref()
        .and_then(|editor| active_page(editor).ok())
        .is_some_and(|page| {
            page.elements.iter().any(|element| {
                element.base().id == req.id
                    && (!layers::allows_edit(page, element)
                        || element.base().protects(ProtectionAspect::Text)
                        || crate::engine::groups::is_placeholder(page, element))
            })
        })
    {
        return scene_snapshot(state, zoom);
    }
    if empty {
        let editor = editor_of_mut(state)?;
        super::edit::abandon_gesture(editor);
        if matches!(find(editor)?, Element::Text(text)
            if text.text.content.is_empty() && !text.base.protects(ProtectionAspect::Delete))
            && editor.history.cancel_text_draft(&mut editor.doc, &req.id)?
        {
            // 取消草稿还原的是插入那一步的页面快照（扩过页时是整页），带着记下时的「仅本视图隐藏」
            // 集合：插入之后改过的视图隐藏会在这里被旧快照盖回去，按当前会话重新同步
            super::sync_view_hidden(editor);
            editor.selection.retain(|id| id != &req.id);
            commit_autosave(state)?;
            return scene_snapshot(state, zoom);
        }
    }
    {
        let (editor, fonts) = super::editor_with_fonts(state)?;
        let page = active_page(editor)?.clone();
        let element = find(editor)?;
        let change = if empty {
            match &element {
                // 空的文本框没有意义：点进去没输入就退出，把它收走，选择集里也不再有它。
                // 删不掉的（锁定、保护清单的「阻止删除」）留着一个空文本框
                Element::Text(text) if text.base.protects(ProtectionAspect::Delete) => {
                    let mut updated = element;
                    if let Element::Text(text) = &mut updated {
                        text.text.content = String::new();
                    }
                    ops::update_elements(&page, &[updated])?
                }
                Element::Text(_) => {
                    editor.selection.retain(|id| *id != req.id);
                    ops::delete_elements(&page, &[req.id.as_str()])?
                }
                _ => {
                    let mut updated = element;
                    match &mut updated {
                        Element::Shape(shape) => set_text(&mut shape.text, "", &text_defaults),
                        Element::Connector(connector) => {
                            set_text(&mut connector.text, "", &text_defaults)
                        }
                        Element::Text(_) => unreachable!("文本框在上面已经删掉"),
                        // 图片没有文字可清：到不了这里（空内容只会发给正在编辑文字的元素），原样放回
                        Element::Image(_) => {}
                    }
                    ops::update_elements(&page, &[updated])?
                }
            }
        } else {
            let mut updated = element;
            match &mut updated {
                Element::Shape(shape) => {
                    set_text(&mut shape.text, content, &text_defaults);
                }
                Element::Connector(connector) => {
                    set_text(&mut connector.text, content, &text_defaults)
                }
                Element::Text(text) => {
                    text.text.content = content.to_string();
                }
                Element::Image(_) => {}
            }
            fit_to_text(fonts, &page, std::slice::from_mut(&mut updated));
            fit_table_rows(fonts, &page, ops::update_elements(&page, &[updated])?)
        };
        // 编辑看板任务名、优先级等组合成员后，逐步撤销仍应保留整组工具栏。
        let keep_selection = editor.selection.len() > 1 && editor.selection.contains(&req.id);
        // 清空文本框会连带解开残留的连接端点，历史仍应记为删除文本框。
        let kind = change
            .elements
            .iter()
            .any(|c| c.after.is_none())
            .then_some(HistoryKind::Delete);
        super::commit_change_record(editor, change, None, kind, keep_selection)?;
    }
    commit_autosave(state)?;
    scene_snapshot(state, zoom)
}

/// 竖排文本框按列数定宽，横排文本框按行数定高。
fn box_extent(
    measurer: &dyn TextMeasurer,
    props: &TextProps,
    base: &crate::engine::model::ElementBase,
) -> f64 {
    if props.style.vertical() {
        render::vertical_width(props, base.height)
    } else {
        render::text_block_height(measurer, props, base.width)
    }
}
fn set_text(text: &mut Option<TextProps>, content: &str, text_defaults: &TextStyle) {
    if content.is_empty() {
        *text = None;
        return;
    }
    match text {
        Some(existing) => existing.content = content.to_string(),
        None => *text = Some(TextProps::new(content, text_defaults.clone())),
    }
}

// ---------------------------------------------------------------------------
// Tauri 命令薄封装
// ---------------------------------------------------------------------------

macro_rules! scene_command {
    ($command:ident, $handler:ident, $request:ty) => {
        #[tauri::command]
        pub fn $command(state: State<'_, SharedState>, req: $request) -> AppResult<SceneDto> {
            let mut guard = state.lock().map_err(|_| AppError::StateLock)?;
            $handler(&mut guard, req)
        }
    };
}

scene_command!(element_style_set, handle_element_style_set, StyleRequest);
scene_command!(text_style_set, handle_text_style_set, TextStyleRequest);
scene_command!(text_commit, handle_text_commit, TextCommitRequest);
scene_command!(style_copy, handle_style_copy, StyleCopyRequest);

#[cfg(test)]
mod tests {
    use super::*;
    use crate::commands::doc::handle_doc_new;
    use crate::commands::edit::{handle_element_insert, handle_text_insert};
    use crate::engine::dto::{
        InsertShapeRequest, NewDocRequest, SceneRequest, StrokePatch, TextInsertRequest,
    };

    use crate::engine::model::{
        Arrowhead, ConnectorKind, DashStyle, Fill, FillKind, ListFormat, ListStyle, ShapeKind,
        TextAlign,
    };

    /// 新建文档，插入一个居中的矩形并选中它。
    fn state_with_shape() -> EngineState {
        let mut state = EngineState::in_memory();
        handle_doc_new(&mut state, NewDocRequest::default()).expect("新建");
        handle_element_insert(
            &mut state,
            InsertShapeRequest {
                shape: ShapeKind::Rectangle,
                x: 100.0,
                y: 100.0,
                width: 100.0,
                height: 50.0,
                zoom: 1.0,
                stencil: None,
                within: None,
                exact: None,
                square: None,
                onto: None,
            },
        )
        .expect("插入");
        state
    }

    fn shape_style(state: &EngineState) -> (Fill, Stroke) {
        let page = &state.editor.as_ref().expect("编辑器").doc.pages[0];
        let Element::Shape(shape) = &page.elements[0] else {
            panic!("应是图形")
        };
        (shape.style.fill.clone(), shape.style.stroke.clone())
    }

    fn commit_text(state: &mut EngineState, content: &str) -> SceneDto {
        let id = state.editor.as_ref().expect("编辑器").doc.pages[0].elements[0]
            .base()
            .id
            .clone();
        handle_text_commit(
            state,
            TextCommitRequest {
                id,
                content: content.to_string(),
                zoom: 1.0,
            },
        )
        .expect("提交文字")
    }

    #[test]
    fn batch_color_replacement_keeps_gradients_and_undo() {
        let mut state = state_with_shape();
        let mut fill = Fill::gradient("#AaBbCC", "#70CCBBAA", 37.);
        fill.opacity = 0.45;
        let mut req = style_with(None);
        req.fill = Some(fill);
        let before = style(&mut state, req);
        let old = shape_style(&state);
        let mut patch = style_with(None);
        patch.replace_colors = Some(crate::engine::dto::ColorReplacement {
            page_id: before.page.id.clone(),
            selection_only: true,
            fills: vec!["#ccbbaa".into()],
            strokes: vec![old.1.color.clone()],
            target: "#123456".into(),
        });
        let after = style(&mut state, patch.clone());
        let (new_fill, new_stroke) = shape_style(&state);
        assert_eq!(new_fill.opacity, old.0.opacity);
        assert_eq!(new_fill.color, old.0.color);
        assert_eq!(new_fill.gradient.as_ref().unwrap().angle, 37.);
        assert_eq!(new_fill.gradient.as_ref().unwrap().to, "#70123456");
        assert_eq!(new_stroke.width, old.1.width);
        assert_eq!(new_stroke.color, "#123456");
        assert_eq!(
            after.history.as_ref().unwrap().undo.len(),
            before.history.as_ref().unwrap().undo.len() + 1
        );
        let repeated = style(&mut state, patch);
        assert_eq!(
            repeated.history.as_ref().unwrap().undo.len(),
            after.history.as_ref().unwrap().undo.len()
        );
        crate::commands::edit::handle_undo(&mut state, SceneRequest { zoom: 1. }).unwrap();
        assert_eq!(shape_style(&state), old);
    }

    #[test]
    fn batch_color_replacement_checks_page_scope_and_input_before_editing() {
        let mut state = state_with_shape();
        let mut req = style_with(None);
        req.fill = Some(Fill::solid("#aabbcc"));
        let before = style(&mut state, req);
        state.editor.as_mut().unwrap().selection.clear();
        let mut patch = style_with(None);
        patch.replace_colors = Some(crate::engine::dto::ColorReplacement {
            page_id: before.page.id,
            selection_only: true,
            fills: vec!["#AABBCC".into()],
            strokes: vec![],
            target: "#123456".into(),
        });
        assert_eq!(
            style(&mut state, patch.clone())
                .history
                .as_ref()
                .unwrap()
                .undo
                .len(),
            before.history.as_ref().unwrap().undo.len()
        );
        let colors = patch.replace_colors.as_mut().unwrap();
        colors.selection_only = false;
        for invalid in [
            crate::engine::dto::ColorReplacement {
                page_id: "missing".into(),
                ..colors.clone()
            },
            crate::engine::dto::ColorReplacement {
                target: "blue".into(),
                ..colors.clone()
            },
        ] {
            assert!(replace_colors(&mut state, &invalid, 1.).is_err());
        }
        assert_eq!(shape_style(&state).0.color.as_deref(), Some("#aabbcc"));
        let changed = style(&mut state, patch);
        assert_eq!(changed.items[0].fill.as_deref(), Some("#123456"));
        assert!(changed.selection.is_none());
    }

    #[test]
    fn partial_gradient_edits_do_not_replace_other_parameters() {
        use crate::engine::model::LinearGradientFill;
        let angle = serde_json::from_str(r#"{"line_gradient_angle":0}"#).unwrap();
        let color = serde_json::from_str(r##"{"line_gradient_to":"#876543"}"##).unwrap();
        let mut stroke = ShapeStyle::default().stroke;
        patch_stroke(&mut stroke, &angle);
        assert_eq!(stroke.line_gradient, None);
        for (to, degrees) in [("#123456", 45.), ("#abcdef", 120.)] {
            stroke.line_gradient = Some(LinearGradientFill {
                to: to.into(),
                angle: degrees,
            });
            let mut second = stroke.clone();
            patch_stroke(&mut stroke, &angle);
            let result = stroke.line_gradient.as_ref().unwrap();
            assert_eq!(result.to, to);
            assert_eq!(result.angle, 0.);
            patch_stroke(&mut second, &color);
            let result = second.line_gradient.unwrap();
            assert_eq!(result.to, "#876543");
            assert_eq!(result.angle, degrees);
        }
    }

    #[test]
    fn shadow_edits_keep_each_objects_other_properties() {
        use crate::engine::model::ShadowKind;
        let (mut state, _) = state_with_connector();
        let ids: Vec<_> = state.editor.as_ref().unwrap().doc.pages[0]
            .elements
            .iter()
            .map(|e| e.base().id.clone())
            .collect();
        let mut req = style_with(None);
        for (id, factor) in ids.iter().zip([1., 2.]) {
            state.editor.as_mut().unwrap().selection = vec![id.clone()];
            req.shadow = Some(ShadowPatch::Set(Shadow {
                offset_x: 3. * factor,
                offset_y: 4. * factor,
                blur: factor,
                opacity: factor / 4.,
                ..Shadow::default()
            }));
            style(&mut state, req.clone());
        }
        state.editor.as_mut().unwrap().selection = ids;
        req.shadow = None;
        req.shadow_edit = Some(ShadowEdit::Position(ShadowKind::Inner));
        let inner = style(&mut state, req.clone());
        req.shadow_edit = Some(ShadowEdit::Angle(90.));
        let turned = style(&mut state, req.clone());
        for (item, factor) in turned.items.iter().zip([1., 2.]) {
            let s = item.shadow.as_ref().unwrap();
            assert_eq!(s.shadow_kind, ShadowKind::Inner);
            assert_eq!(s.blur, factor);
            assert_eq!(s.opacity, factor / 4.);
            assert!(s.offset_x.abs() < 1e-8);
            assert_eq!(s.offset_y, 5. * factor);
        }
        assert!(turned.items[2].shadow.is_none());
        req.shadow_edit = Some(ShadowEdit::Color("bad".into()));
        assert!(handle_element_style_set(&mut state, req).is_err());
        let undo =
            crate::commands::edit::handle_undo(&mut state, SceneRequest { zoom: 1. }).unwrap();
        assert_eq!(undo.items, inner.items);
        let mut absent = None;
        let mut blur = style_with(None);
        blur.shadow_edit = Some(ShadowEdit::Blur(19.));
        patch_shadow(&mut absent, &blur);
        assert!(absent.is_none());
    }

    #[test]
    fn connector_flow_uses_stroke_history_and_keeps_the_route() {
        let (mut state, _) = state_with_connector();
        let mut req = style_with(None);
        let before = style(&mut state, req.clone());
        req.flow_animation = Some(true);
        let enabled = style(&mut state, req.clone());
        let mut expected = before.items.clone();
        expected[2].flow_animation = Some(true);
        assert_eq!(enabled.items, expected);
        assert_eq!(
            enabled.history.as_ref().unwrap().undo.len(),
            before.history.as_ref().unwrap().undo.len() + 1
        );
        let repeated = style(&mut state, req.clone());
        assert_eq!(
            repeated.history.as_ref().unwrap().undo.len(),
            enabled.history.as_ref().unwrap().undo.len()
        );
        req.flow_animation = Some(false);
        assert_eq!(style(&mut state, req).items, before.items);
        let undo =
            crate::commands::edit::handle_undo(&mut state, SceneRequest { zoom: 1. }).unwrap();
        assert_eq!(undo.items, expected);
    }

    #[test]
    fn rounded_shape_and_shadow_size_follow_history_and_export() {
        use crate::engine::{
            geom::{hit::shape_signed_distance, Point},
            render::page_to_svg,
            shapes::Geometry,
        };
        let mut state = state_with_shape();
        let mut req = fill_only(Fill::solid("#224466"));
        req.stroke = Some(serde_json::from_str(r#"{"corner_radius":60}"#).unwrap());
        req.shadow = Some(ShadowPatch::Set(Shadow {
            offset_x: 11.,
            blur: 4.,
            ..Shadow::default()
        }));
        let orig = style(&mut state, req.clone());
        assert_eq!(orig.items[0].corner_radius, Some(60.));
        assert!(orig.items[0].path.as_ref().unwrap().contains("A25"));
        let page = &state.editor.as_ref().unwrap().doc.pages[0];
        let Element::Shape(s) = &page.elements[0] else {
            unreachable!()
        };
        assert!(shape_signed_distance(Geometry::of(s), 100., 50., 0., Point::new(1., 1.)) > 5.);
        req.stroke = None;
        req.fill = None;
        req.shadow = None;
        req.shadow_size = Some(150.);
        let changed = style(&mut state, req);
        let item = &changed.items[0];
        assert_eq!(item.path, orig.items[0].path);
        assert_eq!(item.shadow.as_ref().unwrap().offset_x, 11.);
        assert_eq!(item.shadow.as_ref().unwrap().blur, 4.);
        assert!(item.paint_bounds.unwrap().width() > orig.items[0].paint_bounds.unwrap().width());
        let svg = page_to_svg(&state.editor.as_ref().unwrap().doc.pages[0], &state.fonts);
        assert!(svg.contains("scale(1.5)"));
        let undo =
            crate::commands::edit::handle_undo(&mut state, SceneRequest { zoom: 1. }).unwrap();
        assert_eq!(undo.items, orig.items);
    }

    #[test]
    fn style_patch_changes_only_the_given_fields() {
        let mut state = state_with_shape();
        let before = shape_style(&state).1;
        handle_element_style_set(
            &mut state,
            StyleRequest {
                shadow_size: None,
                flow_animation: None,
                shadow_edit: None,
                replace_colors: None,
                fill_opacity: None,
                fill: Some(Fill {
                    image: None,
                    kind: FillKind::None,
                    color: None,
                    opacity: 1.0,
                    gradient: None,
                    tone: None,
                    end_tone: None,
                    tile: None,
                }),
                stroke: Some(StrokePatch {
                    corner_radius: None,
                    line_cap: None,
                    arrow_scale: None,
                    begin_arrow_scale: None,
                    end_arrow_scale: None,
                    sketch: None,
                    compound: None,
                    line_gradient: None,
                    clear_line_gradient: None,
                    line_gradient_angle: None,
                    line_gradient_to: None,
                    color: Some("#ff0000".to_string()),
                    width: None,
                    dash: Some(DashStyle::Dash),
                    opacity: None,
                }),
                begin_arrow: None,
                end_arrow: None,
                connector_kind: None,
                avoid: None,
                shadow: None,
                text_color: None,
                zoom: 1.0,
            },
        )
        .expect("样式");
        let (fill, stroke) = shape_style(&state);
        assert_eq!(fill.kind, FillKind::None);
        assert_eq!(stroke.color, "#ff0000");
        assert_eq!(stroke.dash, DashStyle::Dash);
        assert_eq!(stroke.width, before.width, "没给的线宽字段保持原值");
    }

    #[test]
    fn empty_patch_and_empty_selection_are_noops() {
        let mut state = state_with_shape();
        let before = shape_style(&state);
        handle_element_style_set(
            &mut state,
            StyleRequest {
                shadow_size: None,
                flow_animation: None,
                shadow_edit: None,
                replace_colors: None,
                fill_opacity: None,
                fill: None,
                stroke: None,
                begin_arrow: None,
                end_arrow: None,
                connector_kind: None,
                avoid: None,
                shadow: None,
                text_color: None,
                zoom: 1.0,
            },
        )
        .expect("样式");
        assert_eq!(shape_style(&state), before);
        state.editor.as_mut().expect("编辑器").selection.clear();
        handle_element_style_set(
            &mut state,
            StyleRequest {
                shadow_size: None,
                flow_animation: None,
                shadow_edit: None,
                replace_colors: None,
                fill_opacity: None,
                fill: Some(Fill {
                    image: None,
                    kind: FillKind::None,
                    color: None,
                    opacity: 1.0,
                    gradient: None,
                    tone: None,
                    end_tone: None,
                    tile: None,
                }),
                stroke: None,
                begin_arrow: None,
                end_arrow: None,
                connector_kind: None,
                avoid: None,
                shadow: None,
                text_color: None,
                zoom: 1.0,
            },
        )
        .expect("样式");
        assert_eq!(shape_style(&state), before, "空选区不改任何东西");
    }

    #[test]
    fn connector_style_sets_line_arrows_and_kind() {
        let mut state = state_with_shape();
        handle_element_insert(
            &mut state,
            InsertShapeRequest {
                shape: ShapeKind::Ellipse,
                x: 300.0,
                y: 100.0,
                width: 100.0,
                height: 50.0,
                zoom: 1.0,
                stencil: None,
                within: None,
                exact: None,
                square: None,
                onto: None,
            },
        )
        .expect("插入");
        crate::commands::arrange::handle_connector_insert(
            &mut state,
            crate::engine::dto::ConnectorInsertRequest {
                start: crate::engine::geom::Point::new(150.0, 125.0),
                end: crate::engine::geom::Point::new(350.0, 125.0),
                connector: ConnectorKind::Straight,
                zoom: 1.0,
            },
        )
        .expect("连接线");
        let scene = handle_element_style_set(
            &mut state,
            StyleRequest {
                shadow_size: None,
                flow_animation: None,
                shadow_edit: None,
                replace_colors: None,
                fill_opacity: None,
                fill: None,
                stroke: Some(StrokePatch {
                    corner_radius: None,
                    line_cap: None,
                    arrow_scale: None,
                    begin_arrow_scale: None,
                    end_arrow_scale: None,
                    sketch: None,
                    compound: None,
                    line_gradient: None,
                    clear_line_gradient: None,
                    line_gradient_angle: None,
                    line_gradient_to: None,
                    color: Some("#00ff00".to_string()),
                    width: Some(3.0),
                    dash: None,
                    opacity: None,
                }),
                begin_arrow: Some(Arrowhead::Circle),
                end_arrow: Some(Arrowhead::None),
                connector_kind: Some(ConnectorKind::Curved),
                avoid: None,
                shadow: None,
                text_color: None,
                zoom: 1.0,
            },
        )
        .expect("样式");
        let item = scene
            .items
            .iter()
            .find(|item| item.kind == crate::engine::render::RenderItemKind::Connector)
            .expect("连接线渲染项");
        assert_eq!(item.stroke, "#00ff00");
        assert_eq!(item.stroke_width, 3.0);
        // 终点箭头去掉了，剩下的标记是起点的圆头箭头
        assert_eq!(
            item.marker_path.as_deref(),
            Some("M0 0 A4.5 4.5 0 1 1 9 0 A4.5 4.5 0 1 1 0 0 Z ")
        );
        assert!(
            item.path.as_deref().is_some_and(|path| path.contains('C')),
            "曲线"
        );
    }

    #[test]
    fn text_commit_creates_updates_and_clears_text() {
        let mut state = state_with_shape();
        let scene = commit_text(&mut state, "  开始  ");
        assert_eq!(scene.items[0].text.len(), 1);
        // 内容原样保存（行首的空格是用户敲的）；行尾空白不参与排版
        assert_eq!(scene.items[0].text[0].content, "  开始");
        assert_eq!(scene.items[0].raw_text.as_deref(), Some("  开始  "));

        // 改文字样式：加粗、左对齐
        let scene = handle_text_style_set(
            &mut state,
            TextStyleRequest {
                editing_id: None,
                style: TextStylePatch {
                    font_size: Some(14.0),
                    bold: Some(true),
                    align: Some(TextAlign::Left),
                    ..Default::default()
                },
                zoom: 1.0,
                wrap: None,
                auto_fit: None,
            },
        )
        .expect("文字样式");
        let line = &scene.items[0].text[0];
        assert!(line.style.bold);
        assert_eq!(line.style.font_size, 14.0);
        assert_eq!(line.style.align, TextAlign::Left);

        // 清空内容 = 删掉文字
        let scene = commit_text(&mut state, "");
        assert!(scene.items[0].text.is_empty());
    }

    #[test]
    fn cancel_text_draft_restores_redo_and_page_even_after_expansion() {
        use crate::commands::edit::{handle_redo, handle_text_insert, handle_undo};
        let mut state = state_with_shape();
        let original = handle_undo(&mut state, SceneRequest { zoom: 1. }).unwrap();
        let before = state.editor.as_ref().unwrap().doc.pages[0].clone();
        let draft = handle_text_insert(
            &mut state,
            TextInsertRequest {
                content: None,
                x: -200.,
                y: -170.,
                width: 230.,
                height: 45.,
                zoom: 1.,
                style: None,
                wrap: None,
                auto_fit: None,
            },
        )
        .unwrap();
        assert!(draft.page.width > before.size.width);
        assert!(!draft.doc.can_redo);
        let canceled = commit_text(&mut state, "   ");
        assert_eq!(canceled.history, original.history);
        assert!(canceled.selection.is_none());
        assert_eq!(state.editor.as_ref().unwrap().doc.pages[0], before);
        let again = handle_redo(&mut state, SceneRequest { zoom: 1. }).unwrap();
        assert_eq!(again.items.len(), 1);
        assert_eq!(again.items[0].shape, Some(ShapeKind::Rectangle));
    }

    #[test]
    fn cancel_text_draft_does_not_consume_the_oldest_undo_or_leave_a_stored_box() {
        for limit in [0, 1, 60] {
            let mut state = state_with_shape();
            state.editor.as_mut().unwrap().history.set_limit(limit);
            let prior = scene_snapshot(&state, 1.).unwrap();
            let id = insert_text_box(&mut state);
            let canceled = handle_text_commit(
                &mut state,
                TextCommitRequest {
                    id,
                    content: String::new(),
                    zoom: 1.,
                },
            )
            .unwrap();
            assert_eq!(canceled.items, prior.items);
            assert_eq!(canceled.history, prior.history);
            let reloaded = crate::commands::doc::handle_doc_restore(&mut state)
                .unwrap()
                .unwrap();
            assert_eq!(reloaded.items, prior.items);
        }
    }

    #[test]
    fn cancel_text_draft_expires_after_formatting_or_explicit_undo() {
        use crate::commands::edit::{handle_redo, handle_undo};
        for formatted in [false, true] {
            let mut state = EngineState::in_memory();
            handle_doc_new(&mut state, NewDocRequest::default()).unwrap();
            insert_text_box(&mut state);
            if formatted {
                style(&mut state, fill_only(Fill::solid("#336699")));
            } else {
                handle_undo(&mut state, SceneRequest { zoom: 1. }).unwrap();
                handle_redo(&mut state, SceneRequest { zoom: 1. }).unwrap();
            }
            let prior = scene_snapshot(&state, 1.).unwrap();
            let cleared = commit_text(&mut state, "");
            assert!(cleared.items.is_empty());
            let restored = handle_undo(&mut state, SceneRequest { zoom: 1. }).unwrap();
            assert_eq!(restored.items, prior.items);
        }
    }

    #[test]
    fn cancel_text_draft_does_not_swallow_a_real_edit_or_delete() {
        let mut state = EngineState::in_memory();
        handle_doc_new(&mut state, NewDocRequest::default()).unwrap();
        insert_text_box(&mut state);
        commit_text(&mut state, "keep");
        let cleared = commit_text(&mut state, "");
        assert_eq!(cleared.history.unwrap().undo.len(), 3);
        let undo =
            crate::commands::edit::handle_undo(&mut state, SceneRequest { zoom: 1. }).unwrap();
        assert_eq!(undo.items[0].raw_text.as_deref(), Some("keep"));
    }

    #[test]
    fn text_insert_then_commit_renders_lines() {
        let mut state = EngineState::in_memory();
        handle_doc_new(&mut state, NewDocRequest::default()).expect("新建");
        crate::commands::edit::handle_text_insert(
            &mut state,
            TextInsertRequest {
                content: None,
                wrap: None,
                auto_fit: None,
                x: 100.0,
                y: 100.0,
                width: 200.0,
                height: 40.0,
                zoom: 1.0,
                style: None,
            },
        )
        .expect("文本框");
        let scene = commit_text(&mut state, "你好\n世界");
        assert_eq!(scene.items[0].text.len(), 2);
        // 文本框清空 = 删掉它：点进去没输入就退出，不留一个空框
        let scene = commit_text(&mut state, "   ");
        assert!(scene.items.is_empty());
        assert!(state.editor.as_ref().expect("编辑器").selection.is_empty());

        let err = handle_text_commit(
            &mut state,
            TextCommitRequest {
                id: "nope".to_string(),
                content: "x".to_string(),
                zoom: 1.0,
            },
        )
        .expect_err("不存在的元素");
        assert_eq!(err.code(), "not_found");
    }

    /// 插一个文本框（200×40，在 (100, 100)），返回它的 id。
    fn insert_text_box(state: &mut EngineState) -> String {
        crate::commands::edit::handle_text_insert(
            state,
            TextInsertRequest {
                content: None,
                wrap: None,
                auto_fit: None,
                x: 100.0,
                y: 100.0,
                width: 200.0,
                height: 40.0,
                zoom: 1.0,
                style: None,
            },
        )
        .expect("文本框")
        .selection
        .expect("新文本框已选中")
        .ids[0]
            .clone()
    }

    fn commit_id(state: &mut EngineState, id: &str, content: &str) -> SceneDto {
        handle_text_commit(
            state,
            TextCommitRequest {
                id: id.to_string(),
                content: content.to_string(),
                zoom: 1.0,
            },
        )
        .expect("提交文字")
    }

    #[test]
    fn cancelling_an_empty_text_draft_keeps_the_view_hidden_layers_of_the_session() {
        use crate::commands::layers::{handle_layer_add, handle_layer_set};
        use crate::engine::dto::{LayerAddRequest, LayerSetRequest};
        // 草稿取消还原的是插入那一步的整页快照（越界插入会扩页），带着记下时的「仅本视图隐藏」集合：
        // 插入之后才隐藏的图层不能被旧快照放回来
        let mut state = state_with_shape();
        let layer_id = handle_layer_add(
            &mut state,
            LayerAddRequest {
                name: Some("视图层".to_string()),
                zoom: 1.0,
            },
        )
        .expect("新图层")
        .page
        .active_layer
        .expect("当前层");
        let hidden = handle_element_insert(
            &mut state,
            InsertShapeRequest {
                shape: ShapeKind::Rectangle,
                x: 100.0,
                y: 300.0,
                width: 80.0,
                height: 40.0,
                zoom: 1.0,
                stencil: None,
                within: None,
                exact: Some(true),
                square: None,
                onto: None,
            },
        )
        .expect("插入")
        .selection
        .expect("选中")
        .ids[0]
            .clone();
        // 当前层切回默认层：文本框不能落进马上要藏起来的层（藏起来的层里文字提交不生效）
        handle_layer_set(
            &mut state,
            LayerSetRequest {
                id: None,
                visible: None,
                locked: None,
                active: Some(true),
                zoom: 1.0,
                printable: None,
                view_only: None,
            },
        )
        .expect("当前层切回默认层");
        let before = scene_snapshot(&state, 1.0).expect("场景");
        assert_eq!(before.items.len(), 2);
        let history_before = before.history.clone().expect("历史");
        let width = before.page.width;

        // 越界的文本框：页面自动扩展把这一步折成整页快照（此刻还没有任何视图隐藏）
        let draft = handle_text_insert(
            &mut state,
            TextInsertRequest {
                content: None,
                wrap: None,
                auto_fit: None,
                x: width + 50.0,
                y: 100.0,
                width: 200.0,
                height: 40.0,
                zoom: 1.0,
                style: None,
            },
        )
        .expect("文本框")
        .selection
        .expect("新文本框已选中")
        .ids[0]
            .clone();
        let expanded = scene_snapshot(&state, 1.0).expect("场景");
        assert!(expanded.page.width > width, "页面撑大了");
        let draft_history = expanded.history.clone().expect("历史");
        assert_eq!(
            draft_history.undo.len(),
            history_before.undo.len() + 1,
            "草稿是栈顶那一步"
        );

        // 插入之后再把图层「仅本视图隐藏」：不进历史
        let hidden_scene = handle_layer_set(
            &mut state,
            LayerSetRequest {
                id: Some(layer_id.clone()),
                visible: None,
                locked: None,
                active: None,
                zoom: 1.0,
                printable: None,
                view_only: Some(true),
            },
        )
        .expect("仅本视图隐藏");
        assert!(hidden_scene.items.iter().all(|item| item.id != hidden));
        assert_eq!(
            hidden_scene.history.as_ref().expect("历史").undo,
            draft_history.undo
        );

        // 点进去没输入就退出：草稿取消，文本框收走、页面缩回，历史与插入前一致
        let cancelled = commit_id(&mut state, &draft, "");
        assert!(cancelled.items.iter().all(|item| item.id != draft));
        assert_eq!(cancelled.page.width, width, "页面缩回去");
        assert_eq!(
            cancelled.history.as_ref().expect("历史").undo,
            history_before.undo
        );
        // 藏起来的那层还藏着：场景里没有它的图形，页面上的视图隐藏集合仍是会话里的那一层
        assert!(
            cancelled.items.iter().all(|item| item.id != hidden),
            "视图隐藏被旧快照盖回去了：{:?}",
            cancelled
                .items
                .iter()
                .map(|item| item.id.clone())
                .collect::<Vec<_>>()
        );
        let page = &state.editor.as_ref().expect("编辑器").doc.pages[0];
        assert!(
            page.view_hidden_layers
                .iter()
                .any(|id| id.as_deref() == Some(layer_id.as_str())),
            "{:?}",
            page.view_hidden_layers
        );
        assert!(cancelled
            .page
            .layers
            .iter()
            .any(|layer| { layer.id.as_deref() == Some(layer_id.as_str()) && layer.view_hidden }));
        // 取消隐藏后它照常回来
        handle_layer_set(
            &mut state,
            LayerSetRequest {
                id: Some(layer_id.clone()),
                visible: None,
                locked: None,
                active: None,
                zoom: 1.0,
                printable: None,
                view_only: Some(false),
            },
        )
        .expect("取消隐藏");
        assert_eq!(
            scene_snapshot(&state, 1.0).expect("场景").items.len(),
            2,
            "藏起来的图形回来了（草稿已收走）"
        );
    }

    #[test]
    fn text_commit_without_edits_leaves_the_content_intact() {
        // 双击进入编辑、什么都没改就退出：内容一个字都不能变。编辑框拿的是原始文字，
        // 折行只是排版结果，不能被写成真实换行
        let mut state = EngineState::in_memory();
        handle_doc_new(&mut state, NewDocRequest::default()).expect("新建");
        let id = insert_text_box(&mut state);
        let original = "这是一个放在矩形里的比较长的句子用来测试折行";
        let scene = commit_id(&mut state, &id, original);
        let item = &scene.items[0];
        assert!(item.text.len() > 1, "装不下要折行：{:?}", item.text);
        let lines = item.text.len();
        // 模拟编辑框「不改直接退出」：把它显示的原始文字再提交一遍（结尾带回车留下的换行）
        let again = commit_id(
            &mut state,
            &id,
            &format!("{}\n", item.raw_text.clone().unwrap()),
        );
        let item = &again.items[0];
        assert_eq!(item.raw_text.as_deref(), Some(original));
        assert_eq!(item.text.len(), lines);
        // 折出来的行拼起来（去掉折行）就是原文：没有多出换行
        assert_eq!(
            item.text
                .iter()
                .map(|line| line.content.as_str())
                .collect::<String>(),
            original
        );
    }

    #[test]
    fn copying_text_format_refits_the_target_and_undo_restores_it() {
        let mut state = EngineState::in_memory();
        handle_doc_new(&mut state, NewDocRequest::default()).unwrap();
        let source = insert_text_box(&mut state);
        commit_id(&mut state, &source, "source");
        let mut patch = empty_patch();
        patch.line_height = Some(2.0);
        set_text_style(&mut state, patch);
        let target = insert_text_box(&mut state);
        let before = commit_id(&mut state, &target, "a\nb");
        let after = handle_style_copy(
            &mut state,
            StyleCopyRequest {
                source,
                targets: vec![target],
                zoom: 1.0,
            },
        )
        .unwrap();
        assert!(after.items[1].height > before.items[1].height);
        let undo =
            crate::commands::edit::handle_undo(&mut state, SceneRequest { zoom: 1.0 }).unwrap();
        assert_eq!(undo.items[1].height, before.items[1].height);
    }

    #[test]
    fn paragraph_and_font_changes_refit_with_one_undo() {
        let mut state = EngineState::in_memory();
        handle_doc_new(&mut state, NewDocRequest::default()).unwrap();
        let id = insert_text_box(&mut state);
        let before = commit_id(&mut state, &id, "a\nb");
        let first = &before.items[0];
        assert_eq!(first.text[0].style.font_size, 10.5);
        let mut patch = empty_patch();
        patch.line_height = Some(1.75);
        let after = set_text_style(&mut state, patch);
        let item = &after.items[0];
        assert!((item.height - (first.height - 8.0) * 1.75 - 8.0).abs() < 1e-8);
        assert!((item.y + item.height / 2.0 - 120.0).abs() < 1e-8);
        let undo =
            crate::commands::edit::handle_undo(&mut state, SceneRequest { zoom: 1. }).unwrap();
        assert_eq!(undo.items[0].height, first.height);
        assert_eq!(undo.items[0].text[0].style.line_height, 1.0);
        let mut patch = empty_patch();
        patch.font_size = Some(21.);
        let large = set_text_style(&mut state, patch);
        assert!(large.items[0].height > first.height);
        handle_text_style_set(&mut state, text_props(None, Some(AutoFit::None))).unwrap();
        let mut patch = empty_patch();
        patch.font_size = Some(9.);
        let fixed = set_text_style(&mut state, patch);
        assert_eq!(large.items[0].height, fixed.items[0].height);
    }

    #[test]
    fn fixed_page_text_boxes_grow_inward_and_keep_their_contents() {
        use crate::commands::edit::{handle_redo, handle_undo};
        use crate::engine::geom::element_bounds;
        use crate::engine::model::WritingMode;
        for vertical in [false, true] {
            let mut state = EngineState::in_memory();
            handle_doc_new(&mut state, NewDocRequest::default()).unwrap();
            let page = &mut state.editor.as_mut().unwrap().doc.pages[0];
            page.auto_expand = false;
            let size = page.size;
            let (w, h) = if vertical { (40., 160.) } else { (160., 40.) };
            let draft = handle_text_insert(
                &mut state,
                TextInsertRequest {
                    content: None,
                    wrap: None,
                    auto_fit: None,
                    x: size.width - 7.,
                    y: size.height - 5.,
                    width: w,
                    height: h,
                    zoom: 1.,
                    style: Some(TextStylePatch {
                        writing_mode: vertical.then_some(WritingMode::VerticalRl),
                        ..Default::default()
                    }),
                },
            )
            .unwrap();
            assert_eq!(draft.items[0].x + w, size.width);
            assert_eq!(draft.items[0].y + h, size.height);
            let saved = commit_text(&mut state, "一\n二\n三\n四\n五\n六");
            let item = &saved.items[0];
            assert!(item.width > w || item.height > h);
            assert!((item.x + item.width - size.width).abs() < 1e-8);
            assert!((item.y + item.height - size.height).abs() < 1e-8);
            let undo = handle_undo(&mut state, SceneRequest { zoom: 1. }).unwrap();
            assert_eq!(undo.items, draft.items);
            let redo = handle_redo(&mut state, SceneRequest { zoom: 1. }).unwrap();
            assert_eq!(redo.items, saved.items);

            let long = "文字\n".repeat(200) + "尾行";
            commit_text(&mut state, &long);
            let page = &state.editor.as_ref().unwrap().doc.pages[0];
            let Element::Text(text) = &page.elements[0] else {
                unreachable!()
            };
            assert_eq!(text.text.content, long);
            let b = element_bounds(&text.base);
            assert!(b.min_x >= -1e-8 && b.min_y >= -1e-8);
            assert!(b.max_x <= size.width + 1e-8 && b.max_y <= size.height + 1e-8);
        }
    }

    #[test]
    fn rotated_text_respects_local_anchor_and_protected_position() {
        use crate::engine::geom::element_bounds;
        let mut state = EngineState::in_memory();
        handle_doc_new(&mut state, NewDocRequest::default()).unwrap();
        let id = insert_text_box(&mut state);
        let page = &mut state.editor.as_mut().unwrap().doc.pages[0];
        page.auto_expand = false;
        let Element::Text(text) = &mut page.elements[0] else {
            unreachable!()
        };
        text.text.style.v_align = VAlign::Top;
        text.base.rotation = 90.;
        let old = element_bounds(&text.base);
        commit_id(&mut state, &id, "a\nb\nc\nd\ne\nf");
        let page = &mut state.editor.as_mut().unwrap().doc.pages[0];
        let Element::Text(text) = &mut page.elements[0] else {
            unreachable!()
        };
        let new = element_bounds(&text.base);
        assert!((new.max_x - old.max_x).abs() < 1e-8 && new.min_x < old.min_x);
        text.base.protection.x = true;
        let x = text.base.x;
        let updated = commit_id(&mut state, &id, &"a\n".repeat(120));
        assert_eq!(updated.items[0].x, x);
        let page = &state.editor.as_ref().unwrap().doc.pages[0];
        assert!(element_bounds(page.elements[0].base()).min_x >= -1e-8);
    }

    #[test]
    fn text_box_height_follows_its_content() {
        let mut state = EngineState::in_memory();
        state.settings.text.font_size = 10.0; // 固定度量，验证每行高度与锚点
        handle_doc_new(&mut state, NewDocRequest::default()).expect("新建");
        let id = insert_text_box(&mut state);
        // 三行（10pt：行高 12）装进 40pt 高的框：撑到 3×12 + 上下内边距 8
        let scene = commit_id(&mut state, &id, "a\nb\nc");
        let item = &scene.items[0];
        assert!((item.height - 44.0).abs() < 1e-9, "高度 {}", item.height);
        // 默认垂直居中：中线不动，两边一起长
        assert!((item.y - 98.0).abs() < 1e-9, "顶边 {}", item.y);
        // 删到一行：缩回去
        let scene = commit_id(&mut state, &id, "a");
        let item = &scene.items[0];
        assert!((item.height - 20.0).abs() < 1e-9, "高度 {}", item.height);
        assert!((item.y + item.height / 2.0 - 120.0).abs() < 1e-9);
        // 顶对齐：顶边不动
        crate::commands::style::handle_text_style_set(
            &mut state,
            TextStyleRequest {
                editing_id: None,
                style: TextStylePatch {
                    v_align: Some(VAlign::Top),
                    ..empty_patch()
                },
                zoom: 1.0,
                wrap: None,
                auto_fit: None,
            },
        )
        .expect("文字样式");
        let scene = commit_id(&mut state, &id, "a\nb\nc");
        let item = &scene.items[0];
        // 顶边是上一步缩回一行时的位置：顶对齐后它不再动
        assert!((item.y - 110.0).abs() < 1e-9, "顶边 {}", item.y);
        assert!((item.height - 44.0).abs() < 1e-9, "高度 {}", item.height);
        // 底对齐：底边不动
        crate::commands::style::handle_text_style_set(
            &mut state,
            TextStyleRequest {
                editing_id: None,
                style: TextStylePatch {
                    v_align: Some(VAlign::Bottom),
                    ..empty_patch()
                },
                zoom: 1.0,
                wrap: None,
                auto_fit: None,
            },
        )
        .expect("文字样式");
        let before = scene.items[0].y + scene.items[0].height;
        let scene = commit_id(&mut state, &id, "a\nb");
        let item = &scene.items[0];
        assert!((item.y + item.height - before).abs() < 1e-9);
        assert!((item.height - 32.0).abs() < 1e-9);
    }

    fn empty_patch() -> TextStylePatch {
        TextStylePatch::default()
    }

    #[test]
    fn shadow_is_set_clamped_and_removed() {
        let mut state = state_with_shape();
        let none = || StyleRequest {
            shadow_size: None,
            flow_animation: None,
            shadow_edit: None,
            replace_colors: None,
            fill_opacity: None,
            fill: None,
            stroke: None,
            begin_arrow: None,
            end_arrow: None,
            connector_kind: None,
            avoid: None,
            shadow: None,
            text_color: None,
            zoom: 1.0,
        };
        let mut set = none();
        set.shadow = Some(ShadowPatch::Set(Shadow {
            opacity: 2.0,
            blur: -1.0,
            ..Shadow::default()
        }));
        let scene = handle_element_style_set(&mut state, set).expect("阴影");
        let shadow = scene.items[0].shadow.as_ref().expect("有阴影");
        assert_eq!(
            (shadow.opacity, shadow.blur),
            (1.0, 0.0),
            "越界的值收进范围"
        );

        let mut clear = none();
        clear.shadow = Some(ShadowPatch::None);
        let scene = handle_element_style_set(&mut state, clear).expect("去阴影");
        assert!(scene.items[0].shadow.is_none());

        // 不给阴影字段的样式请求不动阴影；撤销一步回到「有阴影」
        crate::commands::edit::handle_undo(
            &mut state,
            crate::engine::dto::SceneRequest { zoom: 1.0 },
        )
        .expect("撤销");
        let mut fill_only = none();
        fill_only.fill = Some(Fill {
            image: None,
            kind: FillKind::Solid,
            color: Some("#ff0000".to_string()),
            opacity: 1.0,
            gradient: None,
            tone: None,
            end_tone: None,
            tile: None,
        });
        let scene = handle_element_style_set(&mut state, fill_only).expect("只改填充");
        assert!(scene.items[0].shadow.is_some());
    }

    #[test]
    fn format_painter_copies_style_to_same_kind_targets() {
        use crate::commands::edit::{handle_element_insert, handle_selection_set};
        use crate::engine::dto::SelectionSetRequest;
        let mut state = state_with_shape();
        let source = snapshot_id(&state, 0);
        let scene = handle_element_insert(
            &mut state,
            InsertShapeRequest {
                shape: ShapeKind::Ellipse,
                x: 300.0,
                y: 100.0,
                width: 100.0,
                height: 50.0,
                zoom: 1.0,
                stencil: None,
                within: None,
                exact: None,
                square: None,
                onto: None,
            },
        )
        .expect("第二个图形");
        let target = scene.items[1].id.clone();

        // 源：红底、粗体字
        handle_selection_set(
            &mut state,
            SelectionSetRequest {
                nested: None,
                ids: vec![source.clone()],
                zoom: 1.0,
            },
        )
        .expect("选中源");
        let mut red = StyleRequest {
            shadow_size: None,
            flow_animation: None,
            shadow_edit: None,
            replace_colors: None,
            fill_opacity: None,
            fill: Some(Fill {
                image: None,
                kind: FillKind::Solid,
                color: Some("#ff0000".to_string()),
                opacity: 1.0,
                gradient: None,
                tone: None,
                end_tone: None,
                tile: None,
            }),
            stroke: None,
            begin_arrow: None,
            end_arrow: None,
            connector_kind: None,
            avoid: None,
            shadow: Some(ShadowPatch::Set(Shadow::default())),
            text_color: None,
            zoom: 1.0,
        };
        handle_element_style_set(&mut state, red.clone()).expect("改源样式");
        commit_text(&mut state, "源");
        handle_text_style_set(
            &mut state,
            TextStyleRequest {
                editing_id: None,
                style: TextStylePatch {
                    bold: Some(true),
                    ..text_patch()
                },
                zoom: 1.0,
                wrap: None,
                auto_fit: None,
            },
        )
        .expect("源加粗");

        // 格式刷：源 → 目标（目标没有文字：预先带上源的字体样式，几何不动）
        let scene = handle_style_copy(
            &mut state,
            StyleCopyRequest {
                source: source.clone(),
                targets: vec![target.clone()],
                zoom: 1.0,
            },
        )
        .expect("格式刷");
        assert_eq!(scene.items[1].fill.as_deref(), Some("#ff0000"));
        assert!(scene.items[1].shadow.is_some());
        assert_eq!((scene.items[1].x, scene.items[1].width), (300.0, 100.0));
        let page = &state.editor.as_ref().expect("编辑器").doc.pages[0];
        let Element::Shape(copied) = &page.elements[1] else {
            panic!("应是图形")
        };
        let text = copied.text.as_ref().expect("预先备好文字样式");
        assert!(text.content.is_empty() && text.style.bold);
        assert_eq!(copied.shape, ShapeKind::Ellipse, "形状种类不跟着变");

        // 不存在的源报 not_found
        red.fill = None;
        let err = handle_style_copy(
            &mut state,
            StyleCopyRequest {
                source: "nope".to_string(),
                targets: vec![target],
                zoom: 1.0,
            },
        )
        .expect_err("不存在的源");
        assert_eq!(err.code(), "not_found");
    }

    #[test]
    fn format_painter_carries_strike_and_list_format_with_the_text_style() {
        use crate::commands::edit::{handle_element_insert, handle_selection_set};
        use crate::engine::dto::SelectionSetRequest;
        let mut state = state_with_shape();
        let source = snapshot_id(&state, 0);
        let scene = handle_element_insert(
            &mut state,
            InsertShapeRequest {
                shape: ShapeKind::Ellipse,
                x: 300.0,
                y: 100.0,
                width: 100.0,
                height: 50.0,
                zoom: 1.0,
                stencil: None,
                within: None,
                exact: None,
                square: None,
                onto: None,
            },
        )
        .expect("第二个图形");
        let target = scene.items[1].id.clone();
        handle_selection_set(
            &mut state,
            SelectionSetRequest {
                nested: None,
                ids: vec![source.clone()],
                zoom: 1.0,
            },
        )
        .expect("选中源");
        // 源：删除线 + 空心项目符号
        let mut patch = text_patch();
        patch.strike = Some(true);
        patch.list = Some(ListStyle::Bullet);
        patch.list_format = Some(ListFormat::Circle);
        set_text_style(&mut state, patch);

        // 格式刷整体克隆文字样式：目标还没有文字，样式预先备好，删除线与列表格式都在
        let scene = handle_style_copy(
            &mut state,
            StyleCopyRequest {
                source,
                targets: vec![target],
                zoom: 1.0,
            },
        )
        .expect("格式刷");
        let style = scene.items[1]
            .text_style
            .as_ref()
            .expect("预先备好文字样式");
        assert!(style.strike);
        assert_eq!(style.list, ListStyle::Bullet);
        assert_eq!(style.list_format, Some(ListFormat::Circle));
    }

    #[test]
    fn text_style_on_a_shape_without_text_is_kept_for_later_input() {
        let mut state = state_with_shape();
        let mut patch = text_patch();
        patch.font_size = Some(18.0);
        patch.bold = Some(true);
        let scene = handle_text_style_set(
            &mut state,
            TextStyleRequest {
                editing_id: None,
                style: patch,
                zoom: 1.0,
                wrap: None,
                auto_fit: None,
            },
        )
        .expect("给没文字的图形设文字样式");
        // 画布上没有多出任何文字行
        assert!(scene.items[0].text.is_empty());
        // 之后输入的文字用刚才设的样式
        let scene = commit_text(&mut state, "标题");
        assert_eq!(scene.items[0].text[0].style.font_size, 18.0);
        assert!(scene.items[0].text[0].style.bold);
        assert_eq!(scene.items[0].text[0].content, "标题");
    }

    /// 发一次文字样式补丁，返回场景。
    fn set_text_style(state: &mut EngineState, patch: TextStylePatch) -> SceneDto {
        handle_text_style_set(
            state,
            TextStyleRequest {
                editing_id: None,
                style: patch,
                zoom: 1.0,
                wrap: None,
                auto_fit: None,
            },
        )
        .expect("文字样式")
    }

    /// 画布上某个渲染项的文字行内容。
    fn contents_of(scene: &SceneDto, index: usize) -> Vec<&str> {
        scene.items[index]
            .text
            .iter()
            .map(|line| line.content.as_str())
            .collect()
    }

    /// 一页三个元素：矩形 (100,100)、椭圆 (300,100)、连它们的一条直线；选中的是新连接线。返回它的 id。
    fn state_with_connector() -> (EngineState, String) {
        let mut state = state_with_shape();
        handle_element_insert(
            &mut state,
            InsertShapeRequest {
                shape: ShapeKind::Ellipse,
                x: 300.0,
                y: 100.0,
                width: 100.0,
                height: 50.0,
                zoom: 1.0,
                stencil: None,
                within: None,
                exact: None,
                square: None,
                onto: None,
            },
        )
        .expect("第二个图形");
        let scene = crate::commands::arrange::handle_connector_insert(
            &mut state,
            crate::engine::dto::ConnectorInsertRequest {
                start: crate::engine::geom::Point::new(200.0, 125.0),
                end: crate::engine::geom::Point::new(300.0, 125.0),
                connector: ConnectorKind::Straight,
                zoom: 1.0,
            },
        )
        .expect("连接线");
        let id = scene.items[2].id.clone();
        (state, id)
    }

    #[test]
    fn text_style_set_reports_the_style_of_a_shape_without_text() {
        // 没文字的图形设了文字样式：画布上没有文字行，但样式随渲染项带出去，功能区才回显得到
        let mut state = state_with_shape();
        let mut patch = text_patch();
        patch.font_size = Some(20.0);
        patch.bold = Some(true);
        let scene = set_text_style(&mut state, patch);
        let item = &scene.items[0];
        assert!(item.text.is_empty(), "还没输入文字，不该有文字行");
        let style = item.text_style.as_ref().expect("渲染项带文字样式");
        assert_eq!(style.font_size, 20.0);
        assert!(style.bold);
    }

    #[test]
    fn mixed_font_size_steps_use_each_original_and_refit_in_one_edit() {
        let mut state = state_with_shape();
        let shape = set_text_style(
            &mut state,
            TextStylePatch {
                font_size: Some(399.),
                ..Default::default()
            },
        )
        .items[0]
            .id
            .clone();
        let text = insert_text_box(&mut state);
        commit_id(&mut state, &text, "a\nb");
        let before = set_text_style(
            &mut state,
            TextStylePatch {
                font_size: Some(10.5),
                ..Default::default()
            },
        );
        state.editor.as_mut().unwrap().selection = vec![shape, text];
        let step = TextStylePatch {
            font_size_delta: Some(2.),
            ..Default::default()
        };
        let sizes = |scene: &SceneDto| {
            scene
                .items
                .iter()
                .map(|item| item.text_style.as_ref().unwrap().font_size)
                .collect::<Vec<_>>()
        };
        let after = set_text_style(&mut state, step.clone());
        assert_eq!(sizes(&after), [400., 12.5]);
        assert!(after.items[1].height > before.items[1].height);
        assert_eq!(after.history.as_ref().unwrap().undo[0].count, 2);
        let more = set_text_style(&mut state, step);
        assert_eq!(sizes(&more), [400., 14.5]);
        assert_eq!(more.history.as_ref().unwrap().undo[0].count, 1);
        let undo = |s: &mut EngineState| {
            crate::commands::edit::handle_undo(s, SceneRequest { zoom: 1. }).unwrap()
        };
        assert_eq!(undo(&mut state).items, after.items);
        assert_eq!(undo(&mut state).items, before.items);
    }

    #[test]
    fn font_size_step_at_limit_leaves_an_unlabelled_shape_unchanged() {
        let mut state = state_with_shape();
        state.settings.text.font_size = 1.;
        let before = scene_snapshot(&state, 1.).unwrap();
        let after = set_text_style(
            &mut state,
            TextStylePatch {
                font_size_delta: Some(-2.),
                ..Default::default()
            },
        );
        assert_eq!(after.items, before.items);
        assert_eq!(after.history, before.history);
    }

    #[test]
    fn mixed_fonts_and_paragraph_changes_are_a_single_edit() {
        let mut state = state_with_shape();
        commit_text(&mut state, "甲Ae\u{301}乙");
        let scene = set_text_style(
            &mut state,
            TextStylePatch {
                western_font: Some("Example".into()),
                overline: Some(true),
                space_after: Some(4.0),
                indent_first: Some(3.0),
                ..Default::default()
            },
        );
        let item = &scene.items[0];
        assert_eq!(item.text.len(), 3);
        assert_eq!(item.text[1].content, "Ae\u{301}");
        assert_eq!(item.text[1].style.font_family, "Example");
        assert_eq!(item.text[1].x, item.text[0].x + item.text[0].width);
        assert_eq!(item.text[1].y, item.text[0].y);
        assert_eq!(item.text[1].style.overline, Some(true));
        assert_eq!(item.text[2].style.space_after, Some(4.0));
        let scene = crate::commands::edit::handle_undo(
            &mut state,
            crate::engine::dto::SceneRequest { zoom: 1.0 },
        )
        .unwrap();
        let item = &scene.items[0];
        assert_eq!(item.text.len(), 1);
        assert_eq!(item.text[0].style.overline, None);
        assert_eq!(item.text[0].style.space_after, None);
    }

    #[test]
    fn strike_patch_toggles_and_undoes() {
        let mut state = state_with_shape();
        commit_text(&mut state, "删掉这行");
        let mut patch = text_patch();
        patch.strike = Some(true);
        let scene = set_text_style(&mut state, patch);
        assert!(scene.items[0].text[0].style.strike);
        assert!(scene.items[0].text_style.as_ref().expect("文字样式").strike);

        // 再点一下取消；撤销一步回到有删除线
        let mut patch = text_patch();
        patch.strike = Some(false);
        let scene = set_text_style(&mut state, patch);
        assert!(!scene.items[0].text[0].style.strike);
        let scene = crate::commands::edit::handle_undo(
            &mut state,
            crate::engine::dto::SceneRequest { zoom: 1.0 },
        )
        .expect("撤销");
        assert!(scene.items[0].text[0].style.strike);
    }

    #[test]
    fn list_format_patch_sets_the_marker_and_the_kind_follows_the_format() {
        let mut state = state_with_shape();
        commit_text(&mut state, "一\n二\n三");

        // 只给格式：种类跟着格式走（罗马数字是编号）
        let mut patch = text_patch();
        patch.list_format = Some(ListFormat::LowerRoman);
        let scene = set_text_style(&mut state, patch);
        assert_eq!(contents_of(&scene, 0), ["i. 一", "ii. 二", "iii. 三"]);

        // 种类与格式一起给
        let mut patch = text_patch();
        patch.list = Some(ListStyle::Bullet);
        patch.list_format = Some(ListFormat::Square);
        let scene = set_text_style(&mut state, patch);
        assert_eq!(contents_of(&scene, 0), ["▪ 一", "▪ 二", "▪ 三"]);

        // 只换种类：留着的格式与新种类对不上，按种类的默认格式
        let mut patch = text_patch();
        patch.list = Some(ListStyle::Decimal);
        let scene = set_text_style(&mut state, patch);
        assert_eq!(contents_of(&scene, 0), ["1. 一", "2. 二", "3. 三"]);

        // 关掉列表
        let mut patch = text_patch();
        patch.list = Some(ListStyle::None);
        let scene = set_text_style(&mut state, patch);
        assert_eq!(contents_of(&scene, 0), ["一", "二", "三"]);
    }

    #[test]
    fn text_style_request_without_the_new_fields_still_applies() {
        // 旧前端 / 联调桥发来的补丁里没有 strike 与 list_format：按「不改」处理
        let patch: TextStylePatch = serde_json::from_value(serde_json::json!({
            "font_family": null,
            "font_size": null,
            "color": null,
            "bold": true,
            "italic": null,
            "underline": null,
            "align": null,
            "v_align": null,
            "line_height": null,
            "list": null,
            "script": null,
            "highlight": null,
        }))
        .expect("缺新字段的补丁照样读得进来");
        assert_eq!(patch.strike, None);
        assert_eq!(patch.list_format, None);
        let mut state = state_with_shape();
        commit_text(&mut state, "x");
        let scene = set_text_style(&mut state, patch);
        let style = &scene.items[0].text[0].style;
        assert!(style.bold);
        assert!(!style.strike);
        assert_eq!(style.list_format, None);
    }

    #[test]
    fn text_style_on_a_connector_without_a_label_is_kept_for_later() {
        let (mut state, id) = state_with_connector();
        // 没有标注：改文字样式不再被丢掉——挂一段空标注记下样式，画布上不多出任何文字行
        let mut patch = text_patch();
        patch.font_size = Some(16.0);
        patch.color = Some("#ff0000".to_string());
        patch.strike = Some(true);
        let scene = set_text_style(&mut state, patch);
        let item = &scene.items[2];
        assert_eq!(item.id, id);
        assert!(item.text.is_empty());
        let style = item.text_style.as_ref().expect("渲染项带文字样式");
        assert_eq!(style.font_size, 16.0);
        assert_eq!(style.color, "#ff0000");
        assert!(style.strike);

        // 之后加的标注用它；清空标注后空标注收走，样式不再带着
        let scene = commit_id(&mut state, &id, "标注");
        let line = &scene.items[2].text[0];
        assert_eq!(line.style.font_size, 16.0);
        assert_eq!(line.style.color, "#ff0000");
        assert!(line.style.strike);
        let scene = commit_id(&mut state, &id, "");
        assert!(scene.items[2].text.is_empty());
        assert_eq!(scene.items[2].text_style, None);
    }

    #[test]
    fn line_height_and_list_patch_the_text_style() {
        let mut state = state_with_shape();
        commit_text(&mut state, "一\n二");
        let mut patch = text_patch();
        patch.line_height = Some(9.0);
        patch.list = Some(crate::engine::model::ListStyle::Decimal);
        let scene = handle_text_style_set(
            &mut state,
            TextStyleRequest {
                editing_id: None,
                style: patch,
                zoom: 1.0,
                wrap: None,
                auto_fit: None,
            },
        )
        .expect("行距与列表");
        assert_eq!(scene.items[0].text.len(), 2);
        assert_eq!(scene.items[0].text[0].content, "1. 一");
        assert_eq!(scene.items[0].text[1].content, "2. 二");
        assert_eq!(
            scene.items[0].text[0].style.line_height, 4.0,
            "行距收进 0.5–4 倍"
        );
    }

    #[test]
    fn script_and_highlight_patch_the_text_style() {
        let mut state = state_with_shape();
        state.settings.text.font_size = 10.0; // 固定每行 12pt
        commit_text(&mut state, "H2O");
        let mut patch = text_patch();
        patch.script = Some(crate::engine::model::Script::Subscript);
        patch.highlight = Some(crate::engine::dto::HighlightPatch {
            color: Some("#ffff00".to_string()),
        });
        let scene = handle_text_style_set(
            &mut state,
            TextStyleRequest {
                editing_id: None,
                style: patch,
                zoom: 1.0,
                wrap: None,
                auto_fit: None,
            },
        )
        .expect("下标与高光");
        let line = &scene.items[0].text[0];
        assert_eq!(line.style.script, crate::engine::model::Script::Subscript);
        assert_eq!(line.style.highlight.as_deref(), Some("#ffff00"));
        assert!(line.highlight.is_some(), "渲染项带色块");
        let close = |actual: f64, expected: f64| assert!((actual - expected).abs() < 1e-9);
        close(line.baseline_shift, -2.0);
        // 再点一下取消高光（颜色为空）；上标 / 下标互斥：后设的覆盖先设的
        let mut patch = text_patch();
        patch.highlight = Some(crate::engine::dto::HighlightPatch { color: None });
        patch.script = Some(crate::engine::model::Script::Superscript);
        let scene = handle_text_style_set(
            &mut state,
            TextStyleRequest {
                editing_id: None,
                style: patch,
                zoom: 1.0,
                wrap: None,
                auto_fit: None,
            },
        )
        .expect("取消高光");
        let line = &scene.items[0].text[0];
        assert_eq!(line.style.highlight, None);
        assert_eq!(line.highlight, None);
        assert_eq!(line.style.script, crate::engine::model::Script::Superscript);
        close(line.baseline_shift, 3.3);
        // 撤销一步回到「下标 + 高光」
        let scene = crate::commands::edit::handle_undo(
            &mut state,
            crate::engine::dto::SceneRequest { zoom: 1.0 },
        )
        .expect("撤销");
        let line = &scene.items[0].text[0];
        assert_eq!(line.style.highlight.as_deref(), Some("#ffff00"));
        assert_eq!(line.style.script, crate::engine::model::Script::Subscript);
    }

    /// 全部字段为「不改」的文字样式补丁。
    fn text_patch() -> TextStylePatch {
        TextStylePatch::default()
    }

    fn snapshot_id(state: &EngineState, index: usize) -> String {
        state.editor.as_ref().expect("编辑器").doc.pages[0].elements[index]
            .base()
            .id
            .clone()
    }

    // ---- 填充透明度与渐变、文本框的底与边框、色值校验 ----

    fn style(state: &mut EngineState, req: StyleRequest) -> SceneDto {
        handle_element_style_set(state, req).expect("改样式")
    }

    /// 只改填充的请求（其余不改）。
    fn fill_only(fill: Fill) -> StyleRequest {
        StyleRequest {
            shadow_size: None,
            flow_animation: None,
            shadow_edit: None,
            replace_colors: None,
            fill_opacity: None,
            fill: Some(fill),
            stroke: None,
            begin_arrow: None,
            end_arrow: None,
            connector_kind: None,
            shadow: None,
            text_color: None,
            zoom: 1.0,
            avoid: None,
        }
    }

    #[test]
    fn compound_strokes_and_gradients_round_trip_and_undo_independently() {
        use crate::engine::model::CompoundLine;
        let (mut state, _) = state_with_connector();
        let make = |value| {
            let mut req = none_fill_request();
            req.fill = None;
            req.stroke = Some(serde_json::from_value(value).unwrap());
            req
        };
        let json = serde_json::json!({"compound":"triple","width":6,"line_gradient":{"to":"#44cc55","angle":30}});
        let scene = style(&mut state, make(json));
        let line = &scene.items[2];
        assert_eq!(line.compound, Some(CompoundLine::Triple));
        assert_eq!(line.stroke_gradient.as_ref().unwrap().to, "#44cc55");
        assert!(line
            .stroke_outline
            .as_deref()
            .is_some_and(|d| d.matches('M').count() >= 3));
        let loaded = state.db.load_document(&scene.doc.id).unwrap().unwrap();
        let svg = crate::engine::render::page_svg_fragment(&loaded.pages[0], &state.fonts);
        assert!(svg.contains("fill-rule=\"evenodd\"") && svg.contains("#44cc55"));
        assert!(handle_element_style_set(
            &mut state,
            make(serde_json::json!({"line_gradient":{"to":"invalid"}}))
        )
        .is_err());
        let reset = style(
            &mut state,
            make(serde_json::json!({"clear_line_gradient":true})),
        );
        assert_eq!(reset.items[2].stroke_gradient, None);
        assert_eq!(reset.items[2].stroke_outline, line.stroke_outline);
        let undo =
            crate::commands::edit::handle_undo(&mut state, SceneRequest { zoom: 1. }).unwrap();
        assert_eq!(undo.items[2].stroke_gradient, line.stroke_gradient);
        let single = style(&mut state, make(serde_json::json!({"compound":"single"})));
        assert!(single.items[2].stroke_outline.is_none());
        assert_eq!(single.items[2].stroke_gradient, line.stroke_gradient);
    }

    #[test]
    fn independent_arrow_scales_preserve_the_other_end_and_round_trip() {
        let (mut state, _) = state_with_connector();
        let change = |stroke| {
            let mut req = none_fill_request();
            req.fill = None;
            req.stroke = Some(serde_json::from_value(stroke).unwrap());
            req.begin_arrow = Some(crate::engine::model::Arrowhead::Triangle);
            req
        };
        let both = style(&mut state, change(serde_json::json!({"arrow_scale": 2})));
        let split = style(
            &mut state,
            change(serde_json::json!({"begin_arrow_scale": 0.25})),
        );
        let line = &split.items[2];
        assert_eq!(line.begin_arrow_scale, Some(0.5));
        assert_eq!(line.end_arrow_scale, Some(2.));
        assert_eq!(line.arrow_scale, None);
        let markers = |i: &crate::engine::render::RenderItem| {
            i.marker_path
                .as_ref()
                .unwrap()
                .split('M')
                .skip(1)
                .map(str::to_owned)
                .collect::<Vec<_>>()
        };
        let first = markers(&both.items[2]);
        let second = markers(line);
        assert_ne!(first[0], second[0]);
        assert_eq!(first[1], second[1]);
        let loaded = state.db.load_document(&split.doc.id).unwrap().unwrap();
        let svg = crate::engine::render::page_svg_fragment(&loaded.pages[0], &state.fonts);
        assert!(svg.contains(line.marker_path.as_ref().unwrap()));
        let other = style(
            &mut state,
            change(serde_json::json!({"end_arrow_scale": 3})),
        );
        assert_eq!(markers(&other.items[2])[0], second[0]);
        assert_ne!(markers(&other.items[2])[1], second[1]);
        let reset = style(&mut state, change(serde_json::json!({"arrow_scale": 1})));
        assert_eq!(reset.items[2].begin_arrow_scale, None);
        assert_eq!(reset.items[2].end_arrow_scale, None);
        let undo =
            crate::commands::edit::handle_undo(&mut state, SceneRequest { zoom: 1. }).unwrap();
        assert_eq!(undo.items[2].marker_path, other.items[2].marker_path);
    }

    #[test]
    fn line_ends_follow_arrow_geometry_and_undo() {
        use crate::engine::model::LineCap;
        let (mut state, _) = state_with_connector();
        let change = |cap, scale| {
            let mut req = none_fill_request();
            req.fill = None;
            req.stroke = Some(StrokePatch {
                corner_radius: None,
                color: None,
                width: None,
                dash: None,
                opacity: None,
                line_cap: Some(cap),
                arrow_scale: Some(scale),
                begin_arrow_scale: None,
                end_arrow_scale: None,
                sketch: None,
                compound: None,
                line_gradient: None,
                clear_line_gradient: None,
                line_gradient_angle: None,
                line_gradient_to: None,
            });
            req
        };
        let original = style(&mut state, change(LineCap::Round, 1.0));
        let scene = style(&mut state, change(LineCap::Square, 2.0));
        assert_eq!(scene.items[2].line_cap, Some(LineCap::Square));
        assert_eq!(scene.items[2].arrow_scale, Some(2.0));
        assert!(scene.items[2].marker_path.is_some());
        assert_ne!(scene.items[2].marker_path, original.items[2].marker_path);
        assert_eq!(scene.items[2].path, original.items[2].path);
        let undo =
            crate::commands::edit::handle_undo(&mut state, SceneRequest { zoom: 1.0 }).unwrap();
        assert_eq!(undo.items[2].line_cap, None);
        assert_eq!(undo.items[2].marker_path, original.items[2].marker_path);
        let redo =
            crate::commands::edit::handle_redo(&mut state, SceneRequest { zoom: 1.0 }).unwrap();
        assert_eq!(redo.items[2].marker_path, scene.items[2].marker_path);
        assert_eq!(
            style(&mut state, change(LineCap::Butt, 12.0)).items[2].arrow_scale,
            Some(3.0)
        );
    }

    fn none_fill_request() -> StyleRequest {
        StyleRequest {
            shadow_size: None,
            flow_animation: None,
            shadow_edit: None,
            replace_colors: None,
            fill_opacity: None,
            fill: Some(Fill {
                image: None,
                kind: FillKind::None,
                color: None,
                opacity: 1.0,
                gradient: None,
                tone: None,
                end_tone: None,
                tile: None,
            }),
            stroke: None,
            begin_arrow: None,
            end_arrow: None,
            connector_kind: None,
            shadow: None,
            text_color: None,
            zoom: 1.0,
            avoid: None,
        }
    }

    /// 当前页下标 `index` 的元素的 JSON 快照（比对「文档不变」用）。
    fn element_json(state: &EngineState, index: usize) -> serde_json::Value {
        serde_json::to_value(&state.editor.as_ref().expect("编辑器").doc.pages[0].elements[index])
            .expect("serialize")
    }

    fn text_box_style(state: &EngineState) -> crate::engine::model::TextBoxStyle {
        let page = &state.editor.as_ref().expect("编辑器").doc.pages[0];
        let Element::Text(text) = &page.elements[0] else {
            panic!("应是文本框");
        };
        text.style.clone()
    }

    #[test]
    fn fill_tones_roundtrip_and_undo_independently() {
        use crate::engine::model::FillTone;
        let mut state = state_with_shape();
        let mut fill = Fill::gradient("#ffffff", "#ffffff", 90.0);
        fill.tone = Some(FillTone {
            base: "#000000".into(),
            percent: 80,
        });
        fill.end_tone = Some(FillTone {
            base: "#ff0000".into(),
            percent: -50,
        });
        let scene = style(&mut state, fill_only(fill));
        let item = &scene.items[0];
        assert_eq!(item.fill.as_deref(), Some("#cccccc"));
        assert_eq!(item.gradient.as_ref().unwrap().to, "#800000");
        assert_eq!(item.fill_tone.as_ref().unwrap().percent, 80);
        assert_eq!(item.fill_end_tone.as_ref().unwrap().percent, -50);
        let Element::Shape(shape) =
            serde_json::from_value::<Element>(element_json(&state, 0)).unwrap()
        else {
            panic!()
        };
        assert_eq!(shape.style.fill.tone, item.fill_tone);
        assert_eq!(shape.style.fill.end_tone, item.fill_end_tone);
        let mut next = shape.style.fill;
        next.tone.as_mut().unwrap().percent = 0;
        let reset = style(&mut state, fill_only(next));
        assert_eq!(reset.items[0].fill.as_deref(), Some("#000000"));
        assert!(reset.items[0].fill_tone.is_none());
        assert_eq!(reset.items[0].fill_end_tone, item.fill_end_tone);
        let restored =
            crate::commands::edit::handle_undo(&mut state, SceneRequest { zoom: 1.0 }).unwrap();
        assert_eq!(restored.items[0].fill_tone, item.fill_tone);
    }

    #[test]
    fn fill_and_stroke_opacity_are_set_clamped_and_survive_undo_and_format_paint() {
        let mut state = state_with_shape();
        let scene = style(
            &mut state,
            StyleRequest {
                shadow_size: None,
                flow_animation: None,
                shadow_edit: None,
                replace_colors: None,
                fill_opacity: None,
                fill: Some(Fill {
                    image: None,
                    kind: FillKind::Solid,
                    color: Some("#017fff".to_string()),
                    opacity: 0.35,
                    gradient: None,
                    tone: None,
                    end_tone: None,
                    tile: None,
                }),
                stroke: Some(StrokePatch {
                    corner_radius: None,
                    line_cap: None,
                    arrow_scale: None,
                    begin_arrow_scale: None,
                    end_arrow_scale: None,
                    sketch: None,
                    compound: None,
                    line_gradient: None,
                    clear_line_gradient: None,
                    line_gradient_angle: None,
                    line_gradient_to: None,
                    color: None,
                    width: None,
                    dash: None,
                    opacity: Some(2.0),
                }),
                begin_arrow: None,
                end_arrow: None,
                connector_kind: None,
                shadow: None,
                text_color: None,
                zoom: 1.0,
                avoid: None,
            },
        );
        assert_eq!(scene.items[0].fill_opacity, 0.35);
        assert_eq!(scene.items[0].stroke_opacity, 1.0, "越界的透明度收到 1");
        let (fill, stroke) = shape_style(&state);
        assert_eq!((fill.opacity, stroke.opacity), (0.35, 1.0));
        // 撤销恢复到不透明
        crate::commands::edit::handle_undo(&mut state, SceneRequest { zoom: 1.0 }).expect("撤销");
        let (fill, stroke) = shape_style(&state);
        assert_eq!((fill.opacity, stroke.opacity), (1.0, 1.0));
        assert_eq!(fill.color.as_deref(), Some("#ffffff"));
        // 旧文档的 JSON 没有透明度字段：读进来是不透明
        let mut json = element_json(&state, 0);
        json["style"]["fill"]
            .as_object_mut()
            .expect("object")
            .remove("opacity");
        json["style"]["stroke"]
            .as_object_mut()
            .expect("object")
            .remove("opacity");
        let back: Element = serde_json::from_value(json).expect("deserialize");
        let Element::Shape(shape) = back else {
            panic!("应是图形");
        };
        assert_eq!(
            (shape.style.fill.opacity, shape.style.stroke.opacity),
            (1.0, 1.0)
        );
        // 格式刷带走透明度
        style(
            &mut state,
            fill_only(Fill {
                image: None,
                kind: FillKind::Solid,
                color: Some("#e74c3c".to_string()),
                opacity: 0.5,
                gradient: None,
                tone: None,
                end_tone: None,
                tile: None,
            }),
        );
        let source = snapshot_id(&state, 0);
        handle_element_insert(
            &mut state,
            InsertShapeRequest {
                shape: ShapeKind::Ellipse,
                x: 300.0,
                y: 100.0,
                width: 80.0,
                height: 80.0,
                zoom: 1.0,
                stencil: None,
                within: None,
                exact: None,
                square: None,
                onto: None,
            },
        )
        .expect("插入");
        let target = snapshot_id(&state, 1);
        handle_style_copy(
            &mut state,
            crate::engine::dto::StyleCopyRequest {
                source,
                targets: vec![target],
                zoom: 1.0,
            },
        )
        .expect("格式刷");
        let page = &state.editor.as_ref().expect("编辑器").doc.pages[0];
        let Element::Shape(copied) = &page.elements[1] else {
            panic!("应是图形");
        };
        assert_eq!(copied.style.fill.opacity, 0.5);
        assert_eq!(copied.style.fill.color.as_deref(), Some("#e74c3c"));
    }

    #[test]
    fn text_boxes_take_fill_and_border_and_text_color_in_one_step() {
        let mut state = EngineState::in_memory();
        handle_doc_new(&mut state, NewDocRequest::default()).expect("新建");
        handle_text_insert(
            &mut state,
            TextInsertRequest {
                content: None,
                wrap: None,
                auto_fit: None,
                x: 100.0,
                y: 100.0,
                width: 120.0,
                height: 40.0,
                zoom: 1.0,
                style: None,
            },
        )
        .expect("文本框");
        // 新文本框：无底无边框
        let plain = text_box_style(&state);
        assert_eq!(plain.fill.kind, FillKind::None);
        assert_eq!(plain.stroke.width, 0.0);
        let scene = style(
            &mut state,
            StyleRequest {
                shadow_size: None,
                flow_animation: None,
                shadow_edit: None,
                replace_colors: None,
                fill_opacity: None,
                fill: Some(Fill {
                    image: None,
                    kind: FillKind::Solid,
                    color: Some("#d9ecff".to_string()),
                    opacity: 0.8,
                    gradient: None,
                    tone: None,
                    end_tone: None,
                    tile: None,
                }),
                stroke: Some(StrokePatch {
                    corner_radius: None,
                    line_cap: None,
                    arrow_scale: None,
                    begin_arrow_scale: None,
                    end_arrow_scale: None,
                    sketch: None,
                    compound: None,
                    line_gradient: None,
                    clear_line_gradient: None,
                    line_gradient_angle: None,
                    line_gradient_to: None,
                    color: Some("#0b5ed7".to_string()),
                    width: Some(1.5),
                    dash: Some(DashStyle::Dash),
                    opacity: None,
                }),
                begin_arrow: None,
                end_arrow: None,
                connector_kind: None,
                shadow: None,
                // 文字色和填充、线条并成一步
                text_color: Some("#1f2d3d".to_string()),
                zoom: 1.0,
                avoid: None,
            },
        );
        let item = &scene.items[0];
        assert_eq!(item.kind, crate::engine::render::RenderItemKind::Text);
        assert_eq!(item.fill.as_deref(), Some("#d9ecff"));
        assert_eq!(item.fill_opacity, 0.8);
        assert_eq!(item.stroke, "#0b5ed7");
        assert_eq!(item.stroke_width, 1.5);
        assert_eq!(item.dash, DashStyle::Dash);
        assert_eq!(item.text[0].style.color, "#1f2d3d");
        assert!(item.text[0].content.is_empty(), "还没输入文字");
        // 一步撤销：底、边框、文字色一起回去
        let undo_before = state.editor.as_ref().expect("编辑器").history.can_undo();
        assert!(undo_before);
        crate::commands::edit::handle_undo(&mut state, SceneRequest { zoom: 1.0 }).expect("撤销");
        assert_eq!(text_box_style(&state), plain);
        let page = &state.editor.as_ref().expect("编辑器").doc.pages[0];
        let Element::Text(text) = &page.elements[0] else {
            panic!("应是文本框");
        };
        assert_eq!(text.text.style.color, "#191919");
        // 之后输入的文字用上一步设的文字色
        style(
            &mut state,
            StyleRequest {
                text_color: Some("#c0392b".to_string()),
                ..none_fill_request()
            },
        );
        commit_text(&mut state, "标题");
        let page = &state.editor.as_ref().expect("编辑器").doc.pages[0];
        let Element::Text(text) = &page.elements[0] else {
            panic!("应是文本框");
        };
        assert_eq!(text.text.style.color, "#c0392b");
        // 格式刷在文本框之间带上底与边框
        style(
            &mut state,
            fill_only(Fill {
                image: None,
                kind: FillKind::Solid,
                color: Some("#fff8ef".to_string()),
                opacity: 1.0,
                gradient: None,
                tone: None,
                end_tone: None,
                tile: None,
            }),
        );
        let source = snapshot_id(&state, 0);
        handle_text_insert(
            &mut state,
            TextInsertRequest {
                content: None,
                wrap: None,
                auto_fit: None,
                x: 300.0,
                y: 100.0,
                width: 120.0,
                height: 40.0,
                zoom: 1.0,
                style: None,
            },
        )
        .expect("第二个文本框");
        let target = snapshot_id(&state, 1);
        handle_style_copy(
            &mut state,
            crate::engine::dto::StyleCopyRequest {
                source,
                targets: vec![target],
                zoom: 1.0,
            },
        )
        .expect("格式刷");
        let page = &state.editor.as_ref().expect("编辑器").doc.pages[0];
        let Element::Text(copied) = &page.elements[1] else {
            panic!("应是文本框");
        };
        assert_eq!(copied.style.fill.color.as_deref(), Some("#fff8ef"));
    }

    #[test]
    fn invalid_colors_are_rejected_and_valid_ones_are_kept_as_is() {
        let mut state = state_with_shape();
        let before = element_json(&state, 0);
        let undo_before = state.editor.as_ref().expect("编辑器").history.can_undo();
        let mut bad = |what: &str, req: StyleRequest| {
            let err = handle_element_style_set(&mut state, req).expect_err(what);
            assert_eq!(err.code(), "invalid_input", "{what}");
        };
        bad(
            "填充颜色",
            fill_only(Fill {
                image: None,
                kind: FillKind::Solid,
                color: Some("red".to_string()),
                opacity: 1.0,
                gradient: None,
                tone: None,
                end_tone: None,
                tile: None,
            }),
        );
        bad(
            "线条颜色",
            StyleRequest {
                stroke: Some(StrokePatch {
                    corner_radius: None,
                    line_cap: None,
                    arrow_scale: None,
                    begin_arrow_scale: None,
                    end_arrow_scale: None,
                    sketch: None,
                    compound: None,
                    line_gradient: None,
                    clear_line_gradient: None,
                    line_gradient_angle: None,
                    line_gradient_to: None,
                    color: Some("#12345".to_string()),
                    width: None,
                    dash: None,
                    opacity: None,
                }),
                ..none_fill_request()
            },
        );
        bad(
            "阴影颜色",
            StyleRequest {
                shadow: Some(ShadowPatch::Set(crate::engine::model::Shadow {
                    size: None,
                    color: "rgb(0, 0, 0)".to_string(),
                    opacity: 0.3,
                    blur: 3.0,
                    offset_x: 3.0,
                    offset_y: 3.0,
                    shadow_kind: crate::engine::model::ShadowKind::Outer,
                })),
                ..none_fill_request()
            },
        );
        bad(
            "文字颜色",
            StyleRequest {
                text_color: Some("#ff".to_string()),
                ..none_fill_request()
            },
        );
        bad(
            "渐变终止颜色",
            fill_only(Fill {
                image: None,
                kind: FillKind::Gradient,
                color: Some("#ffffff".to_string()),
                opacity: 1.0,
                gradient: Some(crate::engine::model::LinearGradientFill {
                    to: "blue".to_string(),
                    angle: 0.0,
                }),
                tone: None,
                end_tone: None,
                tile: None,
            }),
        );
        // 被拒的请求不动文档、不入撤销栈
        assert_eq!(element_json(&state, 0), before);
        assert_eq!(
            state.editor.as_ref().expect("编辑器").history.can_undo(),
            undo_before
        );
        // 合法色值原样保存：大小写与 8 位透明通道都认
        let scene = style(
            &mut state,
            StyleRequest {
                fill: Some(Fill {
                    image: None,
                    kind: FillKind::Solid,
                    color: Some("#ABCDEF".to_string()),
                    opacity: 1.0,
                    gradient: None,
                    tone: None,
                    end_tone: None,
                    tile: None,
                }),
                stroke: Some(StrokePatch {
                    corner_radius: None,
                    line_cap: None,
                    arrow_scale: None,
                    begin_arrow_scale: None,
                    end_arrow_scale: None,
                    sketch: None,
                    compound: None,
                    line_gradient: None,
                    clear_line_gradient: None,
                    line_gradient_angle: None,
                    line_gradient_to: None,
                    color: Some("#80123456".to_string()),
                    width: None,
                    dash: None,
                    opacity: None,
                }),
                ..none_fill_request()
            },
        );
        assert_eq!(scene.items[0].fill.as_deref(), Some("#ABCDEF"));
        let (_, stroke) = shape_style(&state);
        assert_eq!(stroke.color, "#80123456");
        // 文字样式的颜色与高光同样校验
        let err = handle_text_style_set(
            &mut state,
            TextStyleRequest {
                editing_id: None,
                style: TextStylePatch {
                    color: Some("not-a-color".to_string()),
                    ..text_patch()
                },
                zoom: 1.0,
                wrap: None,
                auto_fit: None,
            },
        )
        .expect_err("文字颜色不合法");
        assert_eq!(err.code(), "invalid_input");
        let err = handle_text_style_set(
            &mut state,
            TextStyleRequest {
                editing_id: None,
                style: TextStylePatch {
                    highlight: Some(crate::engine::dto::HighlightPatch {
                        color: Some("#12".to_string()),
                    }),
                    ..text_patch()
                },
                zoom: 1.0,
                wrap: None,
                auto_fit: None,
            },
        )
        .expect_err("高光颜色不合法");
        assert_eq!(err.code(), "invalid_input");
    }

    #[test]
    fn gradient_fill_is_stored_and_rendered_with_endpoints() {
        let mut state = state_with_shape();
        // 图形 100×50：0° 自左向右，端点落在左右两边的中点
        let scene = style(
            &mut state,
            fill_only(Fill::gradient("#ffffff", "#0b5ed7", 0.0)),
        );
        let gradient = scene.items[0].gradient.as_ref().expect("渐变");
        assert_eq!(
            (gradient.from.as_str(), gradient.to.as_str()),
            ("#ffffff", "#0b5ed7")
        );
        assert_eq!(gradient.angle, 0.0);
        assert_eq!(
            (gradient.x1, gradient.y1, gradient.x2, gradient.y2),
            (0.0, 25.0, 100.0, 25.0)
        );
        // 缩略图之类只认一个颜色：退回起始色
        assert_eq!(scene.items[0].fill.as_deref(), Some("#ffffff"));
        let (fill, _) = shape_style(&state);
        assert_eq!(fill.kind, FillKind::Gradient);
        // 90° 自上而下
        let scene = style(
            &mut state,
            fill_only(Fill::gradient("#ffffff", "#0b5ed7", 90.0)),
        );
        let gradient = scene.items[0].gradient.as_ref().expect("渐变");
        assert_eq!(
            (gradient.x1, gradient.y1, gradient.x2, gradient.y2),
            (50.0, 0.0, 50.0, 50.0)
        );
        // 45°：渐变线长 |100·cos45| + |50·sin45| = 106.07，自中心 (50, 25) 沿对角方向各伸出 53.03
        // （(37.5, 37.5)）——与 CSS 线性渐变的取法一致
        let scene = style(
            &mut state,
            fill_only(Fill::gradient("#ffffff", "#0b5ed7", 45.0)),
        );
        let gradient = scene.items[0].gradient.as_ref().expect("渐变");
        assert_eq!(
            (gradient.x1, gradient.y1, gradient.x2, gradient.y2),
            (12.5, -12.5, 87.5, 62.5)
        );
        // 换回单色后不再带渐变
        let scene = style(&mut state, fill_only(Fill::solid("#ffffff")));
        assert!(scene.items[0].gradient.is_none());
        // 撤销回到渐变
        crate::commands::edit::handle_undo(&mut state, SceneRequest { zoom: 1.0 }).expect("撤销");
        let scene = crate::commands::doc::handle_scene_get(&state, SceneRequest { zoom: 1.0 })
            .expect("读场景");
        assert!(scene.items[0].gradient.is_some());
    }

    #[test]
    fn new_dash_styles_apply_to_shapes_and_connectors() {
        let mut state = state_with_shape();
        for (dash, expected) in [
            (DashStyle::LongDash, "8 3"),
            (DashStyle::DashDotDot, "4 3 1 3 1 3"),
        ] {
            let scene = style(
                &mut state,
                StyleRequest {
                    stroke: Some(StrokePatch {
                        corner_radius: None,
                        line_cap: None,
                        arrow_scale: None,
                        begin_arrow_scale: None,
                        end_arrow_scale: None,
                        sketch: None,
                        compound: None,
                        line_gradient: None,
                        clear_line_gradient: None,
                        line_gradient_angle: None,
                        line_gradient_to: None,
                        color: None,
                        width: None,
                        dash: Some(dash),
                        opacity: None,
                    }),
                    ..none_fill_request()
                },
            );
            assert_eq!(scene.items[0].dash, dash);
            assert_eq!(scene.items[0].stroke_dasharray.as_deref(), Some(expected));
        }
        // 连接线：透明度与虚线都生效
        crate::commands::arrange::handle_connector_insert(
            &mut state,
            crate::engine::dto::ConnectorInsertRequest {
                start: crate::engine::geom::Point::new(10.0, 200.0),
                end: crate::engine::geom::Point::new(210.0, 200.0),
                connector: ConnectorKind::Straight,
                zoom: 1.0,
            },
        )
        .expect("连接线");
        let scene = style(
            &mut state,
            StyleRequest {
                stroke: Some(StrokePatch {
                    corner_radius: None,
                    line_cap: None,
                    arrow_scale: None,
                    begin_arrow_scale: None,
                    end_arrow_scale: None,
                    sketch: None,
                    compound: None,
                    line_gradient: None,
                    clear_line_gradient: None,
                    line_gradient_angle: None,
                    line_gradient_to: None,
                    color: None,
                    width: Some(2.0),
                    dash: Some(DashStyle::DashDotDot),
                    opacity: Some(0.5),
                }),
                ..none_fill_request()
            },
        );
        let line = &scene.items[1];
        assert_eq!(line.stroke_dasharray.as_deref(), Some("8 6 2 6 2 6"));
        assert_eq!(line.stroke_opacity, 0.5);
    }

    #[test]
    fn old_style_requests_without_the_new_fields_still_parse() {
        let req: StyleRequest = serde_json::from_value(serde_json::json!({
            "fill": { "kind": "none", "color": null },
            "stroke": { "color": "#191919", "width": 1.0, "dash": "solid" },
            "begin_arrow": null, "end_arrow": null, "connector_kind": null,
            "zoom": 1.0
        }))
        .expect("旧请求解析");
        let fill = req.fill.expect("填充");
        assert_eq!(fill.opacity, 1.0);
        assert!(fill.gradient.is_none());
        assert_eq!(req.stroke.expect("线条").opacity, None);
        assert_eq!(req.text_color, None);
        assert_eq!(req.shadow, None);
    }

    // 自动避障 / 文字块属性（自动换行、文本框大小）/ 格式刷跨类型：绘图工具那一批
    /// 只改文字块属性（样式补丁全空）。
    fn text_props(wrap: Option<bool>, auto_fit: Option<AutoFit>) -> TextStyleRequest {
        TextStyleRequest {
            editing_id: None,
            style: empty_patch(),
            zoom: 1.0,
            wrap,
            auto_fit,
        }
    }

    fn style_with(avoid: Option<bool>) -> StyleRequest {
        StyleRequest {
            shadow_size: None,
            flow_animation: None,
            shadow_edit: None,
            replace_colors: None,
            fill_opacity: None,
            fill: None,
            stroke: None,
            begin_arrow: None,
            end_arrow: None,
            connector_kind: None,
            avoid,
            shadow: None,
            zoom: 1.0,
            text_color: None,
        }
    }

    /// 当前页上下标为 `index` 的元素的几何。
    fn geometry_at(state: &EngineState, index: usize) -> (f64, f64, f64, f64) {
        let base = state.editor.as_ref().expect("编辑器").doc.pages[0].elements[index].base();
        (base.x, base.y, base.width, base.height)
    }

    /// 把场景里连接线的（路线包围盒高度, 路径）取出来。
    fn route_of_scene(scene: &SceneDto) -> (f64, String) {
        let item = scene
            .items
            .iter()
            .find(|item| item.kind == crate::engine::render::RenderItemKind::Connector)
            .expect("连接线渲染项");
        (item.height, item.path.clone().expect("路径"))
    }

    #[test]
    fn avoid_patch_switches_a_connector_between_detour_and_plain_elbow() {
        use crate::commands::arrange::handle_connector_insert;
        let mut state = state_with_shape();
        // 把默认的那个矩形当成 a（挪到左上），再放 b 与隔着它们的 mid
        page_mut_geometry(&mut state, 0, 0.0, 0.0, 100.0, 60.0);
        for (x, y, w, h) in [(260.0, 0.0, 100.0, 60.0), (140.0, -10.0, 80.0, 80.0)] {
            handle_element_insert(
                &mut state,
                InsertShapeRequest {
                    shape: ShapeKind::Rectangle,
                    x,
                    y,
                    width: w,
                    height: h,
                    zoom: 1.0,
                    stencil: None,
                    within: None,
                    exact: Some(true),
                    square: None,
                    onto: None,
                },
            )
            .expect("图形");
        }
        let scene = handle_connector_insert(
            &mut state,
            crate::engine::dto::ConnectorInsertRequest {
                start: crate::engine::geom::Point::new(100.0, 30.0),
                end: crate::engine::geom::Point::new(260.0, 30.0),
                connector: ConnectorKind::Orthogonal,
                zoom: 1.0,
            },
        )
        .expect("连接线");
        assert!(scene.items.last().expect("连接线").avoid, "默认自动避障");
        // 默认绕开 mid：路线包围盒比一条线高
        let (height, _) = route_of_scene(&scene);
        assert!(height > 1.0, "绕障的路线有高度：{height}");

        let scene = handle_element_style_set(&mut state, style_with(Some(false))).expect("关避障");
        assert!(!scene.items.last().expect("连接线").avoid);
        let (height, path) = route_of_scene(&scene);
        assert_eq!(
            path, "M0 0 L160 0",
            "关了自动避障就是一条直角折线里最短的那种：直线"
        );
        assert_eq!(height, 1.0);

        let scene = handle_element_style_set(&mut state, style_with(Some(true))).expect("开避障");
        let (height, _) = route_of_scene(&scene);
        assert!(height > 1.0, "重新绕障");
        // 没给 avoid 的样式请求不动它
        handle_element_style_set(&mut state, style_with(None)).expect("样式");
        assert!(state.editor.as_ref().expect("编辑器").doc.pages[0]
            .elements
            .iter()
            .any(|element| matches!(element, Element::Connector(c) if c.avoid)));
    }

    /// 直接改页面上某个元素的几何（不经命令）。
    fn page_mut_geometry(
        state: &mut EngineState,
        index: usize,
        x: f64,
        y: f64,
        width: f64,
        height: f64,
    ) {
        let base = match &mut state.editor.as_mut().expect("编辑器").doc.pages[0].elements[index]
        {
            Element::Shape(shape) => &mut shape.base,
            Element::Connector(connector) => &mut connector.base,
            Element::Text(text) => &mut text.base,
            Element::Image(image) => &mut image.base,
        };
        base.x = x;
        base.y = y;
        base.width = width;
        base.height = height;
    }

    #[test]
    fn wrap_off_keeps_each_paragraph_on_one_line_and_the_box_refits() {
        let mut state = EngineState::in_memory();
        handle_doc_new(&mut state, NewDocRequest::default()).expect("新建");
        let id = insert_text_box(&mut state);
        let long = "这是一个放在文本框里的比较长的句子，开着自动换行时会折成好几行";
        let scene = commit_id(&mut state, &id, long);
        let wrapped_lines = scene.items[0].text.len();
        assert!(
            wrapped_lines > 1,
            "开着换行要折行：{:?}",
            scene.items[0].text
        );
        assert!(scene.items[0].text_wrap);

        let scene =
            handle_text_style_set(&mut state, text_props(Some(false), None)).expect("关换行");
        assert!(!scene.items[0].text_wrap);
        assert_eq!(scene.items[0].text.len(), 1, "不换行：一段一行");
        assert_eq!(scene.items[0].text[0].content, long);
        let one_line = scene.items[0].height;
        // 文本框高度跟着内容走：折行时比一行高
        assert!(one_line < wrapped_height(&state, &id, long));

        let scene = commit_id(&mut state, &id, &format!("{long}\n第二段"));
        assert_eq!(scene.items[0].text.len(), 2, "两段两行");

        let scene =
            handle_text_style_set(&mut state, text_props(Some(true), None)).expect("开换行");
        assert!(scene.items[0].text.len() > 2, "重新折行");
        assert!(scene.items[0].text_wrap);
        // 折行后文字块变高，文本框立即跟着长高
        assert!(scene.items[0].height > one_line);
    }

    /// 现在这个文本框开着换行时的高度（用它对照「关换行后变矮了」）。
    fn wrapped_height(state: &EngineState, id: &str, content: &str) -> f64 {
        let page = &state.editor.as_ref().expect("编辑器").doc.pages[0];
        let Some(Element::Text(text)) =
            page.elements.iter().find(|element| element.base().id == id)
        else {
            panic!("应是文本框");
        };
        let mut props = text.text.clone();
        props.content = content.to_string();
        props.wrap = true;
        render::text_block_height(&state.fonts, &props, text.base.width)
    }

    #[test]
    fn auto_fit_off_keeps_the_box_height_and_turning_it_back_on_fits_at_once() {
        let mut state = EngineState::in_memory();
        state.settings.text.font_size = 10.0; // 固定度量，验证每行高度与锚点
        handle_doc_new(&mut state, NewDocRequest::default()).expect("新建");
        let id = insert_text_box(&mut state);
        // 新文本框默认「根据文字调整文本框大小」
        let scene = commit_id(&mut state, &id, "a\nb\nc");
        assert_eq!(scene.items[0].auto_fit, AutoFit::ResizeShape);
        assert!((scene.items[0].height - 44.0).abs() < 1e-9);

        let scene = handle_text_style_set(&mut state, text_props(None, Some(AutoFit::None)))
            .expect("不自动调整");
        assert_eq!(scene.items[0].auto_fit, AutoFit::None);
        // 改成「不自动调整」不动现在的尺寸；之后再改文字，高度也不变
        let scene = commit_id(&mut state, &id, "a\nb\nc\nd\ne");
        assert_eq!(scene.items[0].text.len(), 5);
        assert!((scene.items[0].height - 44.0).abs() < 1e-9, "高度不变");

        // 重新选「根据文字调整」：立刻按当前文字定高
        let scene = handle_text_style_set(&mut state, text_props(None, Some(AutoFit::ResizeShape)))
            .expect("根据文字调整");
        assert!((scene.items[0].height - 68.0).abs() < 1e-9, "5 行 × 12 + 8");
        // 中线不动：120 − 34
        assert!(
            (scene.items[0].y - 86.0).abs() < 1e-9,
            "顶边 {}",
            scene.items[0].y
        );
    }

    // ---- 线型互转（自由曲线） ----

    fn set_kind(state: &mut EngineState, kind: ConnectorKind) -> SceneDto {
        handle_element_style_set(
            state,
            StyleRequest {
                shadow_size: None,
                flow_animation: None,
                shadow_edit: None,
                replace_colors: None,
                fill_opacity: None,
                fill: None,
                stroke: None,
                begin_arrow: None,
                end_arrow: None,
                connector_kind: Some(kind),
                shadow: None,
                avoid: None,
                text_color: None,
                zoom: 1.0,
            },
        )
        .expect("线型")
    }

    fn line_of(state: &EngineState, id: &str) -> crate::engine::model::ConnectorElement {
        match state.editor.as_ref().expect("编辑器").doc.pages[0]
            .elements
            .iter()
            .find(|element| element.base().id == id)
            .expect("连接线")
        {
            Element::Connector(connector) => connector.clone(),
            _ => panic!("应是连接线"),
        }
    }

    /// 两个矩形（左上角在 (100,100) 与 (300,100)，各 100×50）中间一条连接线，两端钉在
    /// 第一个矩形的 `start_port` 口与第二个矩形的 `end_port` 口上；返回状态与连接线 id（已选中）。
    fn state_with_line(
        kind: ConnectorKind,
        start_port: u32,
        end_port: u32,
    ) -> (EngineState, String) {
        let mut state = state_with_shape();
        let first = state.editor.as_ref().expect("编辑器").doc.pages[0].elements[0]
            .base()
            .id
            .clone();
        handle_element_insert(
            &mut state,
            InsertShapeRequest {
                shape: ShapeKind::Rectangle,
                x: 300.0,
                y: 100.0,
                width: 100.0,
                height: 50.0,
                zoom: 1.0,
                stencil: None,
                within: None,
                exact: None,
                square: None,
                onto: None,
            },
        )
        .expect("插入");
        let second = state.editor.as_ref().expect("编辑器").doc.pages[0].elements[1]
            .base()
            .id
            .clone();
        let pinned = |element: String, index: u32| crate::engine::model::Endpoint::Port {
            element_id: element,
            port: crate::engine::model::PortRef::Index { index },
        };
        let connector = crate::engine::model::ConnectorElement {
            base: crate::engine::model::ElementBase::new(0.0, 0.0, 0.0, 0.0),
            connector: kind,
            start: pinned(first, start_port),
            end: pinned(second, end_port),
            waypoints: Vec::new(),
            style: Default::default(),
            text: None,
            added: None,
            lane_divider: None,
            topic_relation: None,
            detached_dirs: None,
            parallel: None,
            flow_animation: None,
            samples: Vec::new(),
            avoid: true,
        };
        let id = connector.base.id.clone();
        state.editor.as_mut().expect("编辑器").doc.pages[0]
            .elements
            .push(Element::Connector(connector));
        state.editor.as_mut().expect("编辑器").selection = vec![id.clone()];
        (state, id)
    }

    fn route_of(state: &EngineState, id: &str) -> crate::engine::routing::Route {
        let page = state.editor.as_ref().expect("编辑器").doc.pages[0].clone();
        crate::engine::render::route_of(&page, &line_of(state, id))
    }

    /// 每个采样点到 `flat`（摊平的原路线）都不超过 `tolerance`。
    fn assert_samples_on(
        samples: &[crate::engine::geom::Point],
        flat: &[crate::engine::geom::Point],
        tolerance: f64,
    ) {
        for sample in samples {
            let distance = crate::engine::geom::hit::distance_to_polyline(*sample, flat);
            assert!(distance <= tolerance, "{sample:?} 离原路线 {distance}");
        }
    }

    #[test]
    fn changing_to_freehand_samples_the_current_route_and_back() {
        // 直角线：右中口 → 左中口，两个拐点 (230,200)、(270,200)：路线从两个矩形下方绕过去
        let (mut state, id) = state_with_line(ConnectorKind::Orthogonal, 1, 3);
        if let Element::Connector(connector) =
            &mut state.editor.as_mut().expect("编辑器").doc.pages[0].elements[2]
        {
            connector.waypoints = vec![
                crate::engine::geom::Point::new(230.0, 200.0),
                crate::engine::geom::Point::new(270.0, 200.0),
            ];
        }
        let flat = crate::engine::routing::flatten(&route_of(&state, &id), 200);
        assert!(flat.len() > 2, "原路线是折线：{flat:?}");

        let scene = set_kind(&mut state, ConnectorKind::Freehand);
        let line = line_of(&state, &id);
        assert_eq!(line.connector, ConnectorKind::Freehand);
        // 拐点清掉，采样点落在原来的路线上
        assert!(line.waypoints.is_empty(), "{:?}", line.waypoints);
        assert!(line.samples.len() > 20, "{:?}", line.samples);
        assert_samples_on(&line.samples, &flat, 1e-6);
        let item = scene
            .items
            .iter()
            .find(|item| item.id == id)
            .expect("渲染项");
        assert_eq!(item.connector_kind, Some(ConnectorKind::Freehand));
        assert!(item.path.as_deref().is_some_and(|path| path.contains(" C")));

        // 撤销：回到直角线，拐点还在；重做又是自由曲线
        crate::commands::edit::handle_undo(
            &mut state,
            crate::engine::dto::SceneRequest { zoom: 1.0 },
        )
        .expect("撤销");
        let line = line_of(&state, &id);
        assert_eq!(line.connector, ConnectorKind::Orthogonal);
        assert_eq!(line.waypoints.len(), 2);
        assert!(line.samples.is_empty());
        crate::commands::edit::handle_redo(
            &mut state,
            crate::engine::dto::SceneRequest { zoom: 1.0 },
        )
        .expect("重做");
        let line = line_of(&state, &id);
        assert_eq!(line.connector, ConnectorKind::Freehand);
        assert!(line.samples.len() > 20);

        // 改回直角：采样点清掉，按两端重新布线（两个矩形左右相对：一条直线）
        set_kind(&mut state, ConnectorKind::Orthogonal);
        let line = line_of(&state, &id);
        assert_eq!(line.connector, ConnectorKind::Orthogonal);
        assert!(line.samples.is_empty() && line.waypoints.is_empty());
        let crate::engine::routing::Route::Polyline(points) = route_of(&state, &id) else {
            panic!("直角线是折线")
        };
        assert_eq!(points.len(), 2, "{points:?}");
    }

    #[test]
    fn a_straight_line_becomes_a_freehand_curve_without_samples() {
        let (mut state, id) = state_with_line(ConnectorKind::Straight, 1, 3);
        set_kind(&mut state, ConnectorKind::Freehand);
        let line = line_of(&state, &id);
        // 两端的连线就是这条路线：不用采样点
        assert!(line.samples.is_empty(), "{:?}", line.samples);
        let crate::engine::routing::Route::Cubic(segments) = route_of(&state, &id) else {
            panic!("自由曲线是贝塞尔链")
        };
        assert_eq!(segments.len(), 1);
        // 再设一次自由曲线：线型没变，什么都不动，也不入撤销栈
        let depth = state.editor.as_ref().expect("编辑器").history.depth();
        set_kind(&mut state, ConnectorKind::Freehand);
        assert_eq!(
            state.editor.as_ref().expect("编辑器").history.depth(),
            depth
        );
    }

    #[test]
    fn a_shape_grows_for_its_text_only_with_resize_shape() {
        let mut state = state_with_shape();
        state.settings.text.font_size = 10.0; // 固定每行 12pt
                                              // 图形的文字默认不调整图形大小：文字装不下也不长
        let scene = commit_text(&mut state, "a\nb\nc\nd\ne\nf");
        assert_eq!(scene.items[0].auto_fit, AutoFit::None);
        assert_eq!(geometry_at(&state, 0), (100.0, 100.0, 100.0, 50.0));

        let scene = handle_text_style_set(&mut state, text_props(None, Some(AutoFit::ResizeShape)))
            .expect("根据文字调整");
        // 6 行 × 12 + 上下内边距 8 = 80：长到 80，默认垂直居中 → 中线不动
        assert_eq!(scene.items[0].auto_fit, AutoFit::ResizeShape);
        assert!(
            (scene.items[0].height - 80.0).abs() < 1e-9,
            "高度 {}",
            scene.items[0].height
        );
        assert!(
            (scene.items[0].y - 85.0).abs() < 1e-9,
            "顶边 {}",
            scene.items[0].y
        );
        assert_eq!(scene.items[0].x, 100.0, "横向不动");

        // 文字删短了不缩回去（长高是单向的）
        let scene = commit_text(&mut state, "a");
        assert!((scene.items[0].height - 80.0).abs() < 1e-9);
        // 开着「根据文字调整」时提交更长的文字：继续长
        let scene = commit_text(&mut state, "a\nb\nc\nd\ne\nf\ng\nh");
        assert!(
            (scene.items[0].height - 104.0).abs() < 1e-9,
            "8 行 × 12 + 8"
        );

        // 顶对齐时顶边不动
        handle_text_style_set(
            &mut state,
            TextStyleRequest {
                editing_id: None,
                style: TextStylePatch {
                    v_align: Some(VAlign::Top),
                    ..empty_patch()
                },
                zoom: 1.0,
                wrap: None,
                auto_fit: None,
            },
        )
        .expect("顶对齐");
        let top = geometry_at(&state, 0).1;
        let scene = commit_text(&mut state, "a\nb\nc\nd\ne\nf\ng\nh\ni\nj");
        assert!((scene.items[0].height - 128.0).abs() < 1e-9);
        assert!((scene.items[0].y - top).abs() < 1e-9, "顶边不动");
    }

    #[test]
    fn format_painter_copies_what_matches_across_kinds() {
        use crate::commands::arrange::handle_connector_insert;
        use crate::engine::geom::Point;
        // 源图形：红色 3pt 虚线、加粗文字
        let mut state = state_with_shape();
        let source = snapshot_id(&state, 0);
        handle_element_style_set(
            &mut state,
            StyleRequest {
                stroke: Some(StrokePatch {
                    corner_radius: None,
                    line_cap: None,
                    arrow_scale: None,
                    begin_arrow_scale: None,
                    end_arrow_scale: None,
                    sketch: None,
                    compound: None,
                    line_gradient: None,
                    clear_line_gradient: None,
                    line_gradient_angle: None,
                    line_gradient_to: None,
                    color: Some("#ff0000".to_string()),
                    width: Some(3.0),
                    dash: Some(DashStyle::Dash),
                    opacity: None,
                }),
                ..style_with(None)
            },
        )
        .expect("源线条");
        commit_text(&mut state, "源");
        handle_text_style_set(
            &mut state,
            TextStyleRequest {
                editing_id: None,
                style: TextStylePatch {
                    bold: Some(true),
                    ..text_patch()
                },
                zoom: 1.0,
                wrap: None,
                auto_fit: None,
            },
        )
        .expect("源加粗");

        // 目标一：带标注的直线连接线
        let scene = handle_connector_insert(
            &mut state,
            crate::engine::dto::ConnectorInsertRequest {
                start: Point::new(300.0, 100.0),
                end: Point::new(400.0, 150.0),
                connector: ConnectorKind::Straight,
                zoom: 1.0,
            },
        )
        .expect("连接线");
        let line = scene.items[1].id.clone();
        commit_id(&mut state, &line, "标注");
        let mut custom = style_with(None);
        custom.end_arrow = Some(Arrowhead::Diamond);
        custom.stroke = Some(StrokePatch {
            corner_radius: None,
            color: None,
            width: None,
            dash: None,
            opacity: None,
            line_cap: None,
            arrow_scale: Some(2.0),
            begin_arrow_scale: None,
            end_arrow_scale: None,
            sketch: None,
            compound: None,
            line_gradient: None,
            clear_line_gradient: None,
            line_gradient_angle: None,
            line_gradient_to: None,
        });
        style(&mut state, custom);
        let brush = |state: &mut EngineState, targets: &[String]| {
            handle_style_copy(
                state,
                StyleCopyRequest {
                    source: source.clone(),
                    targets: targets.to_vec(),
                    zoom: 1.0,
                },
            )
            .expect("格式刷")
        };
        let scene = brush(&mut state, std::slice::from_ref(&line));
        let item = &scene.items[1];
        // 图形 → 连接线：线条的颜色 / 宽度 / 虚线 + 文字样式；线型与箭头不跟着变
        assert_eq!(
            (item.stroke.as_str(), item.stroke_width, item.dash),
            ("#ff0000", 3.0, DashStyle::Dash)
        );
        assert_eq!(item.connector_kind, Some(ConnectorKind::Straight));
        assert_eq!(item.end_arrow, Some(Arrowhead::Diamond));
        assert_eq!(item.arrow_scale, Some(2.0));
        assert!(item.text[0].style.bold);

        // 目标二：新图形（椭圆）。连接线 → 图形：线条
        let scene = handle_element_insert(
            &mut state,
            InsertShapeRequest {
                shape: ShapeKind::Ellipse,
                x: 300.0,
                y: 200.0,
                width: 100.0,
                height: 50.0,
                zoom: 1.0,
                stencil: None,
                within: None,
                exact: None,
                square: None,
                onto: None,
            },
        )
        .expect("椭圆");
        let ellipse = scene.items[2].id.clone();
        let scene = brush(&mut state, std::slice::from_ref(&ellipse));
        let item = &scene.items[2];
        assert_eq!(
            (item.stroke.as_str(), item.stroke_width, item.dash),
            ("#ff0000", 3.0, DashStyle::Dash)
        );
        assert_eq!(item.fill.as_deref(), Some("#ffffff"), "填充不从连接线来");

        // 目标三：斜体蓝字的文本框
        let scene = crate::commands::edit::handle_text_insert(
            &mut state,
            TextInsertRequest {
                content: None,
                wrap: None,
                auto_fit: None,
                x: 100.0,
                y: 300.0,
                width: 200.0,
                height: 40.0,
                zoom: 1.0,
                style: None,
            },
        )
        .expect("文本框");
        let text_box = scene.items[3].id.clone();
        commit_id(&mut state, &text_box, "文本");
        state.editor.as_mut().expect("编辑器").selection = vec![text_box.clone()];
        handle_text_style_set(
            &mut state,
            TextStyleRequest {
                editing_id: None,
                style: TextStylePatch {
                    italic: Some(true),
                    color: Some("#0000ff".to_string()),
                    ..text_patch()
                },
                zoom: 1.0,
                wrap: None,
                auto_fit: None,
            },
        )
        .expect("文本框样式");
        // 文本框 → 图形：文字样式（图形已有文字就改它）
        let text_source = text_box.clone();
        let scene = handle_style_copy(
            &mut state,
            StyleCopyRequest {
                source: text_source.clone(),
                targets: vec![ellipse, line.clone()],
                zoom: 1.0,
            },
        )
        .expect("格式刷");
        // 椭圆还没有文字：样式先备着，之后输入的文字就用它
        let page = &state.editor.as_ref().expect("编辑器").doc.pages[0];
        let Some(Element::Shape(ellipse)) = page
            .elements
            .iter()
            .find(|element| element.base().id == snapshot_id(&state, 2))
        else {
            panic!("应是图形");
        };
        let stored = ellipse.text.as_ref().expect("预先备好文字样式");
        assert!(stored.content.is_empty() && stored.style.italic);
        assert_eq!(stored.style.color, "#0000ff");
        // 文本框 → 连接线：文字样式套到标注上；连接线的线条不变
        assert!(scene.items[1].text[0].style.italic);
        assert_eq!(scene.items[1].text[0].style.color, "#0000ff");
        assert_eq!(scene.items[1].stroke.as_str(), "#ff0000");
        // 之后在椭圆里输入：斜体蓝字，线条还是上一步从连接线套来的
        let ellipse_id = snapshot_id(&state, 2);
        let scene = commit_id(&mut state, &ellipse_id, "目标");
        assert!(scene.items[2].text[0].style.italic);
        assert_eq!(scene.items[2].text[0].style.color, "#0000ff");
        assert_eq!(scene.items[2].stroke.as_str(), "#ff0000");
    }

    #[test]
    fn a_curved_line_converted_to_freehand_keeps_its_bend() {
        // 曲线：两个矩形的上中口之间拱起一道
        let (mut state, id) = state_with_line(ConnectorKind::Curved, 0, 0);
        let flat = crate::engine::routing::flatten(&route_of(&state, &id), 2000);
        assert!(
            flat.iter().any(|point| point.y < 80.0),
            "曲线拱到矩形上边（y = 100）之上：{flat:?}"
        );
        set_kind(&mut state, ConnectorKind::Freehand);
        let line = line_of(&state, &id);
        assert!(line.samples.len() > 10, "{:?}", line.samples);
        assert_samples_on(&line.samples, &flat, 0.05);
        // 改成直线：采样点清掉，两端一连
        set_kind(&mut state, ConnectorKind::Straight);
        let line = line_of(&state, &id);
        assert!(line.samples.is_empty());
        let crate::engine::routing::Route::Polyline(points) = route_of(&state, &id) else {
            panic!("直线是折线")
        };
        assert_eq!(points.len(), 2, "{points:?}");
    }

    // ---- 阴影与填充的种类扩展：图案 / 纹理填充、内阴影 / 透视阴影 ----

    #[test]
    fn pattern_and_texture_fills_are_normalized_rendered_and_undone() {
        let mut state = state_with_shape();
        // 图案：平铺色是背景色，渲染项带整份单元
        let scene = style(
            &mut state,
            fill_only(Fill::pattern(TileStyle::Brick, "#191919", "#ffffff")),
        );
        let pattern = scene.items[0].pattern.as_ref().expect("图案");
        assert_eq!(
            (pattern.kind, pattern.style, scene.items[0].fill.as_deref()),
            (FillKind::Pattern, TileStyle::Brick, Some("#ffffff"))
        );
        assert_eq!(
            (pattern.foreground.as_str(), pattern.background.as_str()),
            ("#191919", "#ffffff")
        );
        assert_eq!((pattern.width, pattern.height), (16.0, 8.0));
        assert!(!pattern.shapes.is_empty());
        assert!(scene.items[0].gradient.is_none());
        let (fill, _) = shape_style(&state);
        assert_eq!(fill.kind, FillKind::Pattern);
        assert_eq!(fill.tile_style(), Some(TileStyle::Brick));
        assert_eq!(
            fill.tile.as_ref().map(|tile| tile.background.as_str()),
            Some("#ffffff")
        );

        // 纹理：样式与种类对不上族（纹理填充给了图案的样式）→ 按纹理的默认样式
        let scene = style(
            &mut state,
            fill_only(Fill::texture(TileStyle::Brick, "#515a6e", "#f4f4f4")),
        );
        let pattern = scene.items[0].pattern.as_ref().expect("纹理");
        assert_eq!(
            (pattern.kind, pattern.style),
            (FillKind::Texture, TileStyle::Weave)
        );
        assert_eq!(scene.items[0].fill.as_deref(), Some("#f4f4f4"));

        // 缺了单元数据 / 颜色：补默认值（前景色是默认线条色、背景色是默认填充色、样式取种类的默认）
        let scene = style(
            &mut state,
            fill_only(Fill {
                image: None,
                kind: FillKind::Texture,
                color: None,
                opacity: 1.0,
                gradient: None,
                tone: None,
                end_tone: None,
                tile: None,
            }),
        );
        let pattern = scene.items[0].pattern.as_ref().expect("纹理");
        assert_eq!(
            (
                pattern.style,
                pattern.foreground.as_str(),
                pattern.background.as_str()
            ),
            (TileStyle::Weave, "#191919", "#ffffff")
        );
        // 图案同理：只给前景色与样式、不带单元数据 → 背景补默认色
        let scene = style(
            &mut state,
            fill_only(Fill {
                image: None,
                kind: FillKind::Pattern,
                color: Some("#c0392b".to_string()),
                opacity: 1.0,
                gradient: None,
                tone: None,
                end_tone: None,
                tile: None,
            }),
        );
        assert_eq!(
            scene.items[0].pattern.as_ref().expect("图案").background,
            "#ffffff"
        );

        // 换回单色：不带单元数据（哪怕请求里带着）
        let scene = style(
            &mut state,
            fill_only(Fill {
                tile: Some(TileFill {
                    style: TileStyle::Dots,
                    background: "#ffffff".to_string(),
                }),
                ..Fill::solid("#0b5ed7")
            }),
        );
        assert!(scene.items[0].pattern.is_none());
        assert_eq!(scene.items[0].fill.as_deref(), Some("#0b5ed7"));
        assert!(shape_style(&state).0.tile.is_none());

        // 透明度照常生效
        let scene = style(
            &mut state,
            fill_only(Fill {
                opacity: 0.5,
                ..Fill::pattern(TileStyle::Grid, "#0b5ed7", "#e8f1fd")
            }),
        );
        assert_eq!(scene.items[0].fill_opacity, 0.5);
        assert_eq!(
            scene.items[0].pattern.as_ref().map(|paint| paint.style),
            Some(TileStyle::Grid)
        );

        // 撤销：图案 → 上一步的单色；重做回到图案
        let scene = crate::commands::edit::handle_undo(
            &mut state,
            crate::engine::dto::SceneRequest { zoom: 1.0 },
        )
        .expect("撤销");
        assert!(scene.items[0].pattern.is_none());
        assert_eq!(scene.items[0].fill.as_deref(), Some("#0b5ed7"));
        let scene = crate::commands::edit::handle_redo(
            &mut state,
            crate::engine::dto::SceneRequest { zoom: 1.0 },
        )
        .expect("重做");
        assert_eq!(
            scene.items[0].pattern.as_ref().map(|paint| paint.style),
            Some(TileStyle::Grid)
        );

        // 不合法的色值被拒：前景、背景都校验；文档不动
        let before = element_json(&state, 0);
        let undo_before = state.editor.as_ref().expect("编辑器").history.can_undo();
        for bad in [
            Fill::pattern(TileStyle::Dots, "red", "#ffffff"),
            Fill::pattern(TileStyle::Dots, "#191919", "blue"),
            Fill::texture(TileStyle::Weave, "#191919", "#12"),
            // 空串不是颜色：给了就得合法（「没给」是不带这个字段）
            Fill::pattern(TileStyle::Dots, "#191919", ""),
            Fill::pattern(TileStyle::Dots, "", "#ffffff"),
        ] {
            let err = handle_element_style_set(&mut state, fill_only(bad)).expect_err("色值不合法");
            assert_eq!(err.code(), "invalid_input");
        }
        assert_eq!(element_json(&state, 0), before);
        assert_eq!(
            state.editor.as_ref().expect("编辑器").history.can_undo(),
            undo_before
        );

        // 文本框的底也能用图案（填充与图形共用同一套类型）
        let mut state = EngineState::in_memory();
        handle_doc_new(&mut state, NewDocRequest::default()).expect("新建");
        insert_text_box(&mut state);
        let scene = style(
            &mut state,
            fill_only(Fill::pattern(TileStyle::Dots, "#c0392b", "#fff8ef")),
        );
        assert_eq!(
            scene.items[0].kind,
            crate::engine::render::RenderItemKind::Text
        );
        assert_eq!(
            scene.items[0].pattern.as_ref().map(|paint| (
                paint.kind,
                paint.style,
                paint.background.as_str()
            )),
            Some((FillKind::Pattern, TileStyle::Dots, "#fff8ef"))
        );
        assert_eq!(text_box_style(&state).fill.kind, FillKind::Pattern);
    }

    #[test]
    fn shadow_kinds_are_set_rendered_and_undone() {
        let mut state = state_with_shape();
        let set = |shadow: Shadow| StyleRequest {
            shadow: Some(ShadowPatch::Set(shadow)),
            ..none_fill_request()
        };
        // 内阴影：只带参数，没有副本
        let scene = style(
            &mut state,
            set(Shadow {
                shadow_kind: crate::engine::model::ShadowKind::Inner,
                blur: 4.0,
                ..Shadow::default()
            }),
        );
        let item = &scene.items[0];
        assert_eq!(
            item.shadow.as_ref().map(|shadow| shadow.shadow_kind),
            Some(crate::engine::model::ShadowKind::Inner)
        );
        assert_eq!(item.shadow.as_ref().map(|shadow| shadow.blur), Some(4.0));
        assert!(item.perspective.is_none());
        // 透视阴影：渲染项多出压扁、错开的副本（100×50 的图形、默认偏移 (3, 3)）
        let scene = style(
            &mut state,
            set(Shadow {
                shadow_kind: crate::engine::model::ShadowKind::Perspective,
                ..Shadow::default()
            }),
        );
        let item = &scene.items[0];
        assert_eq!(
            item.perspective.as_ref().map(|cast| cast.matrix.as_str()),
            Some("1 0 -0.36 0.45 27 36.5")
        );
        assert_eq!(
            item.shadow.as_ref().map(|shadow| shadow.shadow_kind),
            Some(crate::engine::model::ShadowKind::Perspective)
        );
        // 越界的值照收，种类不变
        let scene = style(
            &mut state,
            set(Shadow {
                shadow_kind: crate::engine::model::ShadowKind::Inner,
                opacity: 2.0,
                blur: -1.0,
                ..Shadow::default()
            }),
        );
        let shadow = scene.items[0].shadow.as_ref().expect("有阴影");
        assert_eq!((shadow.opacity, shadow.blur), (1.0, 0.0));
        assert!(scene.items[0].perspective.is_none());

        // 撤销：内阴影 → 透视阴影；重做回到内阴影
        let scene = crate::commands::edit::handle_undo(
            &mut state,
            crate::engine::dto::SceneRequest { zoom: 1.0 },
        )
        .expect("撤销");
        assert!(scene.items[0].perspective.is_some());
        assert_eq!(
            scene.items[0]
                .shadow
                .as_ref()
                .map(|shadow| shadow.shadow_kind),
            Some(crate::engine::model::ShadowKind::Perspective)
        );
        let scene = crate::commands::edit::handle_redo(
            &mut state,
            crate::engine::dto::SceneRequest { zoom: 1.0 },
        )
        .expect("重做");
        assert!(scene.items[0].perspective.is_none());
        assert_eq!(
            scene.items[0]
                .shadow
                .as_ref()
                .map(|shadow| shadow.shadow_kind),
            Some(crate::engine::model::ShadowKind::Inner)
        );

        // 不带种类的旧请求：设为的就是向外投影
        let old: StyleRequest = serde_json::from_value(serde_json::json!({
            "fill": null, "stroke": null, "begin_arrow": null, "end_arrow": null,
            "connector_kind": null,
            "shadow": { "kind": "set", "color": "#000000", "opacity": 0.3, "blur": 6.0,
                        "offset_x": 3.0, "offset_y": 3.0 },
            "zoom": 1.0
        }))
        .expect("旧请求解析");
        let scene = style(&mut state, old);
        assert_eq!(
            scene.items[0]
                .shadow
                .as_ref()
                .map(|shadow| shadow.shadow_kind),
            Some(crate::engine::model::ShadowKind::Outer)
        );
        assert!(scene.items[0].perspective.is_none());
        // 去掉阴影：副本跟着没了
        let mut clear = none_fill_request();
        clear.shadow = Some(ShadowPatch::None);
        let scene = style(&mut state, clear);
        assert!(scene.items[0].shadow.is_none());
        assert!(scene.items[0].perspective.is_none());

        // 文本框与连接线不吃阴影（与向外投影一样）
        let mut state = EngineState::in_memory();
        handle_doc_new(&mut state, NewDocRequest::default()).expect("新建");
        insert_text_box(&mut state);
        let scene = style(
            &mut state,
            set(Shadow {
                shadow_kind: crate::engine::model::ShadowKind::Perspective,
                ..Shadow::default()
            }),
        );
        assert!(scene.items[0].shadow.is_none());
        assert!(scene.items[0].perspective.is_none());
        let (mut state, _id) = state_with_connector();
        let scene = style(
            &mut state,
            set(Shadow {
                shadow_kind: crate::engine::model::ShadowKind::Inner,
                ..Shadow::default()
            }),
        );
        assert!(scene.items[2].shadow.is_none());
    }

    #[test]
    fn format_painter_carries_fill_and_shadow_kinds_across_elements() {
        use crate::commands::edit::{handle_element_insert, handle_selection_set};
        use crate::engine::dto::SelectionSetRequest;
        use crate::engine::model::ShadowKind;
        let mut state = state_with_shape();
        let source = snapshot_id(&state, 0);
        // 源：砖纹图案 + 内阴影
        handle_selection_set(
            &mut state,
            SelectionSetRequest {
                nested: None,
                ids: vec![source.clone()],
                zoom: 1.0,
            },
        )
        .expect("选中源");
        style(
            &mut state,
            StyleRequest {
                fill: Some(Fill::pattern(TileStyle::Brick, "#191919", "#fff8ef")),
                shadow: Some(ShadowPatch::Set(Shadow {
                    shadow_kind: ShadowKind::Inner,
                    blur: 5.0,
                    offset_x: 2.0,
                    offset_y: 4.0,
                    ..Shadow::default()
                })),
                ..none_fill_request()
            },
        );
        // 目标：新图形（编织纹理 + 透视阴影）
        let scene = handle_element_insert(
            &mut state,
            InsertShapeRequest {
                shape: ShapeKind::Ellipse,
                x: 300.0,
                y: 100.0,
                width: 100.0,
                height: 50.0,
                zoom: 1.0,
                stencil: None,
                within: None,
                exact: None,
                square: None,
                onto: None,
            },
        )
        .expect("第二个图形");
        let target = scene.items[1].id.clone();
        style(
            &mut state,
            StyleRequest {
                fill: Some(Fill::texture(TileStyle::Weave, "#515a6e", "#f4f4f4")),
                shadow: Some(ShadowPatch::Set(Shadow {
                    shadow_kind: ShadowKind::Perspective,
                    ..Shadow::default()
                })),
                ..none_fill_request()
            },
        );
        assert!(shape_style_of(&state, 1).shadow.is_some());

        // 格式刷 源 → 目标：填充连种类带单元数据、阴影连种类带参数整套跟过去
        let scene = handle_style_copy(
            &mut state,
            StyleCopyRequest {
                source: source.clone(),
                targets: vec![target.clone()],
                zoom: 1.0,
            },
        )
        .expect("格式刷");
        let item = &scene.items[1];
        let pattern = item.pattern.as_ref().expect("图案跟过去");
        assert_eq!(
            (
                pattern.kind,
                pattern.style,
                pattern.foreground.as_str(),
                pattern.background.as_str()
            ),
            (FillKind::Pattern, TileStyle::Brick, "#191919", "#fff8ef")
        );
        let shadow = item.shadow.as_ref().expect("阴影跟过去");
        assert_eq!(
            (
                shadow.shadow_kind,
                shadow.blur,
                shadow.offset_x,
                shadow.offset_y
            ),
            (ShadowKind::Inner, 5.0, 2.0, 4.0)
        );
        assert!(item.perspective.is_none(), "透视阴影的副本不跟过来");
        assert_eq!(
            shape_style_of(&state, 0).fill,
            shape_style_of(&state, 1).fill
        );

        // 反过来 目标（此刻已是源的样式）不改：换个带透视阴影的源，刷到第一个图形上
        handle_selection_set(
            &mut state,
            SelectionSetRequest {
                nested: None,
                ids: vec![target.clone()],
                zoom: 1.0,
            },
        )
        .expect("选中目标");
        style(
            &mut state,
            StyleRequest {
                fill: Some(Fill::solid("#e74c3c")),
                shadow: Some(ShadowPatch::Set(Shadow {
                    shadow_kind: ShadowKind::Perspective,
                    ..Shadow::default()
                })),
                ..none_fill_request()
            },
        );
        let scene = handle_style_copy(
            &mut state,
            StyleCopyRequest {
                source: target,
                targets: vec![source],
                zoom: 1.0,
            },
        )
        .expect("格式刷");
        assert!(scene.items[0].pattern.is_none(), "单色没有单元数据");
        assert_eq!(scene.items[0].fill.as_deref(), Some("#e74c3c"));
        assert_eq!(
            scene.items[0]
                .shadow
                .as_ref()
                .map(|shadow| shadow.shadow_kind),
            Some(ShadowKind::Perspective)
        );
        assert!(scene.items[0].perspective.is_some());

        // 文本框 → 文本框：图案底跟过去
        let mut state = EngineState::in_memory();
        handle_doc_new(&mut state, NewDocRequest::default()).expect("新建");
        let first = insert_text_box(&mut state);
        style(
            &mut state,
            fill_only(Fill::pattern(TileStyle::Dots, "#c0392b", "#fff8ef")),
        );
        crate::commands::edit::handle_text_insert(
            &mut state,
            TextInsertRequest {
                content: None,
                wrap: None,
                auto_fit: None,
                x: 100.0,
                y: 300.0,
                width: 200.0,
                height: 40.0,
                zoom: 1.0,
                style: None,
            },
        )
        .expect("第二个文本框");
        let second = snapshot_id(&state, 1);
        handle_style_copy(
            &mut state,
            StyleCopyRequest {
                source: first,
                targets: vec![second.clone()],
                zoom: 1.0,
            },
        )
        .expect("格式刷");
        let Element::Text(copied) =
            &state.editor.as_ref().expect("编辑器").doc.pages[0].elements[1]
        else {
            panic!("应是文本框");
        };
        assert_eq!(copied.style.fill.tile_style(), Some(TileStyle::Dots));
        assert_eq!(
            copied
                .style
                .fill
                .tile
                .as_ref()
                .map(|tile| tile.background.as_str()),
            Some("#fff8ef")
        );
    }

    #[test]
    fn clipboard_carries_pattern_fills_and_shadow_kinds() {
        use crate::commands::arrange::{
            handle_clipboard, handle_clipboard_export, handle_clipboard_import,
        };
        use crate::engine::dto::{ClipboardImportRequest, ClipboardRequest};
        use crate::engine::model::ShadowKind;
        let mut state = state_with_shape();
        style(
            &mut state,
            StyleRequest {
                fill: Some(Fill::pattern(TileStyle::Brick, "#191919", "#fff8ef")),
                shadow: Some(ShadowPatch::Set(Shadow {
                    shadow_kind: ShadowKind::Perspective,
                    ..Shadow::default()
                })),
                ..none_fill_request()
            },
        );
        // 再制 = 复制 + 粘贴：副本连填充的种类、单元数据、阴影的种类一起带上
        let scene = handle_clipboard(
            &mut state,
            ClipboardRequest {
                target: None,
                action: crate::engine::dto::ClipboardAction::Duplicate,
                zoom: 1.0,
                at: None,
            },
        )
        .expect("再制");
        assert_eq!(scene.items.len(), 2);
        for item in &scene.items {
            assert_eq!(
                item.pattern.as_ref().map(|paint| (
                    paint.kind,
                    paint.style,
                    paint.background.as_str()
                )),
                Some((FillKind::Pattern, TileStyle::Brick, "#fff8ef"))
            );
            assert_eq!(
                item.shadow.as_ref().map(|shadow| shadow.shadow_kind),
                Some(ShadowKind::Perspective)
            );
            assert!(item.perspective.is_some());
        }
        // 导出 / 导入（系统剪贴板那条路）走的也是元素的 JSON
        let json = handle_clipboard_export(&mut state).expect("导出");
        assert!(json.contains(r#""kind":"pattern""#), "{json}");
        assert!(json.contains(r#""shadow_kind":"perspective""#), "{json}");
        let scene = handle_clipboard_import(
            &mut state,
            ClipboardImportRequest {
                rich: None,
                target: None,
                json: Some(json),
                text: None,
                within: None,
                zoom: 1.0,
            },
        )
        .expect("导入");
        assert_eq!(scene.items.len(), 3);
        let imported = scene.items.last().expect("粘贴进来的");
        assert_eq!(
            imported
                .pattern
                .as_ref()
                .map(|paint| (paint.kind, paint.style)),
            Some((FillKind::Pattern, TileStyle::Brick))
        );
        assert!(imported.perspective.is_some());
    }

    /// 当前页下标 `index` 的图形样式（整份：填充、线条、阴影）。
    fn shape_style_of(state: &EngineState, index: usize) -> crate::engine::model::ShapeStyle {
        match &state.editor.as_ref().expect("编辑器").doc.pages[0].elements[index] {
            Element::Shape(shape) => shape.style.clone(),
            _ => panic!("应是图形"),
        }
    }
}
