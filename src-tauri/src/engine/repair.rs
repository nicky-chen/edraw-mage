//! 宽松恢复：库里的一页读出来有个别元素坏了——字段缺、类型不对、不认识的种类、内容写到一半被
//! 截断——不能让整份文档打不开。逐元素解析：能修的修（缺的必填字段按同种元素的缺省值补），修不
//! 了的跳过，钉在它上面的连接线一并跳过，都记下来告诉用户。
//!
//! 库层只在整页解析失败时才走这里，健康的页不受影响；这里只做「不丢能用的东西」，不改好的元素。

use std::collections::HashSet;

use serde_json::{json, Value};

use super::geom::Point;
use super::model::{
    new_id, Element, ElementBase, Endpoint, ImageElement, ShapeElement, ShapeKind, TextBoxStyle,
    TextElement, TextProps, TextStyle,
};

/// 恢复结果：能用的元素（保持原顺序）与处理记录（每条一句话，可以直接给用户看）。
#[derive(Debug, Clone, Default, PartialEq)]
pub struct Recovered {
    pub elements: Vec<Element>,
    pub notes: Vec<String>,
}

/// 一页的内容（`pages.content` 里的 JSON 数组）。先按原样解析，失败才逐元素恢复。
pub fn recover(json: &str) -> Recovered {
    if let Ok(elements) = serde_json::from_str(json) {
        return Recovered {
            elements,
            notes: Vec::new(),
        };
    }
    let mut recovered = recover_values(read_values(json));
    // 连一个合法的数组都不是（多半是写到一半中断）：先说一声，后面才是逐个元素的记录
    if serde_json::from_str::<Vec<Value>>(json).is_err() {
        recovered
            .notes
            .insert(0, "页面内容不完整（可能写到一半中断）".into());
    }
    recovered
}

/// 逐个恢复：`values` 是数组里读出来的每一项（读不出整个数组时是扫出来的完整对象）。
fn recover_values(values: Vec<Value>) -> Recovered {
    let mut notes = Vec::new();
    let mut elements = Vec::with_capacity(values.len());
    for (index, mut value) in values.into_iter().enumerate() {
        match salvage(&mut value) {
            Ok((element, None)) => elements.push(element),
            Ok((element, Some(fixed))) => {
                notes.push(format!("第 {} 个元素{fixed}", index + 1));
                elements.push(element);
            }
            Err(skipped) => notes.push(format!("第 {} 个元素{skipped}", index + 1)),
        }
    }
    // 钉在跳掉的元素上的连接线没有另一头可画：一并跳掉
    let ids: HashSet<String> = elements.iter().map(|e| e.base().id.clone()).collect();
    let before = elements.len();
    elements.retain(|element| match element {
        Element::Connector(c) => bound_to(&c.start, &ids) && bound_to(&c.end, &ids),
        _ => true,
    });
    if elements.len() < before {
        notes.push(format!(
            "{} 条连接线的端点指向已跳过的元素，一并跳过",
            before - elements.len()
        ));
    }
    Recovered { elements, notes }
}

/// 自由端点总是能画；钉在元素上的端点要那个元素还在。
fn bound_to(end: &Endpoint, ids: &HashSet<String>) -> bool {
    match end {
        Endpoint::Free { .. } => true,
        Endpoint::Port { element_id, .. } => ids.contains(element_id.as_str()),
    }
}

/// 数组本身不是合法 JSON（多半是写到一半中断）：把顶层能读出来的完整对象扫出来。
fn read_values(json: &str) -> Vec<Value> {
    match serde_json::from_str(json) {
        Ok(values) => values,
        Err(_) => fragments(json),
    }
}

/// 扫顶层对象：按字节找配对的花括号（字符串里的不算），每一截单独解析，解析不出来的丢掉。
fn fragments(json: &str) -> Vec<Value> {
    let bytes = json.as_bytes();
    let mut out = Vec::new();
    let mut at = 0;
    while at < bytes.len() {
        match bytes[at] {
            b'{' => {
                let mut depth = 0usize;
                let mut in_string = false;
                let mut escaped = false;
                let mut end = None;
                for (offset, &byte) in bytes[at..].iter().enumerate() {
                    if in_string {
                        if escaped {
                            escaped = false;
                        } else if byte == b'\\' {
                            escaped = true;
                        } else if byte == b'"' {
                            in_string = false;
                        }
                        continue;
                    }
                    match byte {
                        b'"' => in_string = true,
                        b'{' => depth += 1,
                        b'}' => {
                            depth -= 1;
                            if depth == 0 {
                                end = Some(at + offset + 1);
                                break;
                            }
                        }
                        _ => {}
                    }
                }
                let Some(end) = end else { break };
                if let Ok(value) = serde_json::from_str(&json[at..end]) {
                    out.push(value);
                }
                at = end;
            }
            b'"' => {
                // 数组里的裸字符串：跳过，免得把字符串里的 `{` 当成对象开头
                let mut escaped = false;
                for (offset, &byte) in bytes[at + 1..].iter().enumerate() {
                    if escaped {
                        escaped = false;
                    } else if byte == b'\\' {
                        escaped = true;
                    } else if byte == b'"' {
                        at += offset + 2;
                        break;
                    }
                }
            }
            _ => at += 1,
        }
    }
    out
}

/// 一个元素：原样能读就读；读不出来就试着修。修好了返回修过什么，修不了返回原因。
fn salvage(value: &mut Value) -> Result<(Element, Option<String>), String> {
    let parse = |value: &Value| serde_json::from_value::<Element>(value.clone());
    if let Ok(element) = parse(value) {
        return Ok((element, None));
    }
    let (kind, id) = {
        let Some(object) = value.as_object() else {
            return Err("不是对象，已跳过".into());
        };
        let kind = object
            .get("type")
            .and_then(Value::as_str)
            .unwrap_or("?")
            .to_string();
        let id = object
            .get("base")
            .and_then(|base| base.get("id"))
            .and_then(Value::as_str)
            .map(|id| format!("（{id}）"))
            .unwrap_or_default();
        (kind, id)
    };
    let Some(template) = template(&kind) else {
        return Err(format!("的种类「{kind}」这里不认识，已跳过"));
    };
    // 缺的必填字段：按同种元素的缺省值补（沿模板找到它所在的位置）。每一轮补一个，字段数有限，
    // 上限只是防呆
    let mut filled = Vec::new();
    for _ in 0..40 {
        let Err(error) = parse(value) else {
            break;
        };
        let message = error.to_string();
        let Some(field) = missing_field(&message) else {
            break;
        };
        let Some(path) = find_key(&template, field) else {
            break;
        };
        let fill = (field == "id")
            .then(new_id)
            .map(Value::String)
            .or_else(|| at_path(&template, &path).cloned());
        let Some(fill) = fill else {
            break;
        };
        if let Some(object) = value.as_object_mut() {
            ensure_path(object, &path, fill);
        }
        filled.push(field.to_string());
    }
    if let Ok(element) = parse(value) {
        let fixed = (!filled.is_empty()).then(|| {
            format!(
                "{id}缺少 {}，已按缺省值补上",
                filled
                    .iter()
                    .map(|field| format!("`{field}`"))
                    .collect::<Vec<_>>()
                    .join("、")
            )
        });
        return Ok((element, fixed));
    }
    // 还是读不出来：某一项（文字、样式……）的里面坏了，逐项试着丢掉；丢掉哪项能读就丢哪项
    let keys: Vec<String> = value
        .as_object()
        .map(|object| {
            object
                .keys()
                .filter(|key| !matches!(key.as_str(), "type" | "id" | "base"))
                .cloned()
                .collect()
        })
        .unwrap_or_default();
    for key in keys {
        let Some(removed) = value.as_object_mut().and_then(|object| object.remove(&key)) else {
            continue;
        };
        match parse(value) {
            Ok(element) => {
                return Ok((
                    element,
                    Some(format!("{id}的 `{key}` 读不出来，已丢掉这一项")),
                ));
            }
            Err(_) => {
                if let Some(object) = value.as_object_mut() {
                    object.insert(key, removed);
                }
            }
        }
    }
    let error = parse(value)
        .err()
        .map_or_else(String::new, |e| e.to_string());
    Err(format!("{id}读不出来，已跳过（{error}）"))
}

/// `missing field \`width\`` → `width`。
fn missing_field(message: &str) -> Option<&str> {
    message
        .strip_prefix("missing field `")
        .and_then(|rest| rest.split('`').next())
}

/// 同种元素的一份缺省值：按模型现造一个，字段名、位置、类型都跟着模型走。
fn template(kind: &str) -> Option<Value> {
    let base = ElementBase::new(0.0, 0.0, 80.0, 50.0);
    let element = match kind {
        "shape" => Element::Shape(ShapeElement::new(
            0.0,
            0.0,
            80.0,
            50.0,
            ShapeKind::Rectangle,
        )),
        "text" => Element::Text(TextElement {
            base,
            text: TextProps::for_text_box("", TextStyle::default()),
            style: TextBoxStyle::default(),
        }),
        "image" => Element::Image(ImageElement::new(base, "", "", 0, 0, "")),
        "connector" => {
            return serde_json::from_value(json!({
                "type": "connector",
                "connector": "straight",
                "base": base,
                "start": Endpoint::Free { point: Point::ZERO },
                "end": Endpoint::Free { point: Point::ZERO },
                "waypoints": [],
                "text": null,
                "avoid": true,
                "samples": [],
            }))
            .ok()
        }
        _ => return None,
    };
    serde_json::to_value(element).ok()
}

/// 在模板里找叫这个名字的字段，返回它所在的位置（从外到内的键）。深度优先，先找到的算。
fn find_key<'a>(value: &'a Value, key: &str) -> Option<Vec<&'a str>> {
    let object = value.as_object()?;
    for name in object.keys() {
        if name == key {
            return Some(vec![name.as_str()]);
        }
    }
    for (name, child) in object {
        if let Some(mut path) = find_key(child, key) {
            path.insert(0, name.as_str());
            return Some(path);
        }
    }
    None
}

fn at_path<'a>(value: &'a Value, path: &[&str]) -> Option<&'a Value> {
    let mut current = value;
    for key in path {
        current = current.get(key)?;
    }
    Some(current)
}

/// 保证 `path` 上的每一层都是对象，末层放上 `fill`（已有的键不动）。
fn ensure_path(object: &mut serde_json::Map<String, Value>, path: &[&str], fill: Value) {
    let Some((first, rest)) = path.split_first() else {
        return;
    };
    if rest.is_empty() {
        object.entry(first.to_string()).or_insert(fill);
        return;
    }
    let slot = object
        .entry(first.to_string())
        .or_insert_with(|| Value::Object(Default::default()));
    if !slot.is_object() {
        *slot = Value::Object(Default::default());
    }
    ensure_path(slot.as_object_mut().expect("刚设成对象"), rest, fill);
}

/// 差量行（`page_edits.element`）里的一个元素：读不出来返回原因，调用方沿用原页里的元素。
pub fn recover_edit(json: &str) -> Result<Element, String> {
    let mut value: Value =
        serde_json::from_str(json).map_err(|error| format!("内容读不出来（{error}）"))?;
    if let Ok(element) = serde_json::from_value::<Element>(value.clone()) {
        return Ok(element);
    }
    if !value.is_object() {
        return Err("不是对象".into());
    }
    let (element, _) = salvage(&mut value).map_err(|reason| format!("元素{reason}"))?;
    Ok(element)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn ids(recovered: &Recovered) -> Vec<&str> {
        recovered
            .elements
            .iter()
            .map(|e| e.base().id.as_str())
            .collect()
    }

    #[test]
    fn a_healthy_page_is_untouched_and_silent() {
        let page = vec![
            Element::Shape(ShapeElement::new(
                0.0,
                0.0,
                80.0,
                50.0,
                ShapeKind::Rectangle,
            )),
            Element::Text(TextElement {
                base: ElementBase::new(10.0, 10.0, 120.0, 40.0),
                text: TextProps::for_text_box("你好", TextStyle::default()),
                style: TextBoxStyle::default(),
            }),
        ];
        let json = serde_json::to_string(&page).unwrap();
        let recovered = recover(&json);
        assert_eq!(recovered.elements, page);
        assert!(recovered.notes.is_empty());
        assert!(ids(&recovered).len() == 2);
    }

    #[test]
    fn broken_elements_are_repaired_skipped_and_reported() {
        let shape = |id: &str| {
            let mut shape = ShapeElement::new(0.0, 0.0, 80.0, 50.0, ShapeKind::Rectangle);
            shape.base.id = id.into();
            Element::Shape(shape)
        };
        let good = shape("good");
        let mut missing_width = serde_json::to_value(shape("thin")).unwrap();
        missing_width["base"]
            .as_object_mut()
            .unwrap()
            .remove("width");
        let mut bad_text = serde_json::to_value(shape("muted")).unwrap();
        bad_text["text"] = json!({"content": 5});
        let mut weird_kind = serde_json::to_value(shape("future")).unwrap();
        weird_kind["type"] = json!("hologram");
        // 钉在一个不存在的元素上的线：自己读得出来，但没有另一头可画
        let tied = json!({
            "type": "connector", "connector": "straight",
            "base": ElementBase::new(0.0, 0.0, 0.0, 0.0),
            "start": {"kind": "port", "element_id": "gone", "port": {"kind": "auto"}},
            "end": {"kind": "free", "point": {"x": 10.0, "y": 10.0}},
            "waypoints": [], "text": null, "avoid": true, "samples": [],
            "style": crate::engine::model::LineStyle::default(),
        });
        let recovered = recover_values(vec![
            serde_json::to_value(&good).unwrap(),
            missing_width,
            bad_text,
            weird_kind,
            json!("oops"),
            tied,
        ]);
        assert_eq!(
            ids(&recovered),
            ["good", "thin", "muted"],
            "{:?}",
            recovered.notes
        );
        assert_eq!(recovered.elements[0], good);
        assert_eq!(
            recovered.elements[1].base().width,
            80.0,
            "缺的宽度按缺省值补上"
        );
        assert!(
            recovered.elements[2].base().id == "muted"
                && matches!(recovered.elements[2], Element::Shape(ref s) if s.text.is_none())
        );
        assert_eq!(
            recovered.notes,
            [
                "第 2 个元素（thin）缺少 `width`，已按缺省值补上",
                "第 3 个元素（muted）的 `text` 读不出来，已丢掉这一项",
                "第 4 个元素的种类「hologram」这里不认识，已跳过",
                "第 5 个元素不是对象，已跳过",
                "1 条连接线的端点指向已跳过的元素，一并跳过",
            ]
        );
    }

    /// 序列化后的数组里第二个元素的 id。
    fn json_id(json: &str) -> String {
        serde_json::from_str::<Vec<Value>>(json).unwrap()[1]["base"]["id"]
            .as_str()
            .unwrap()
            .to_string()
    }

    #[test]
    fn a_truncated_array_yields_its_complete_objects() {
        let a = ShapeElement::new(0.0, 0.0, 80.0, 50.0, ShapeKind::Rectangle);
        let mut b = ShapeElement::new(0.0, 0.0, 80.0, 50.0, ShapeKind::Rectangle);
        b.text = Some(TextProps::new(
            "带 } 花括号 {\" 的文字",
            TextStyle::default(),
        ));
        let json = serde_json::to_string(&vec![Element::Shape(a), Element::Shape(b)]).unwrap();
        // 写到一半中断：数组没收尾，最后一个元素只剩个头
        let cut = format!(
            "{}{}",
            &json[..json.len() - 1],
            r#", {"type":"shape","base":{"id":"x"}}"#
        );
        assert!(serde_json::from_str::<Vec<Element>>(&cut).is_err());
        let recovered = recover(&cut);
        assert_eq!(recovered.elements.len(), 3, "{:?}", recovered.notes);
        assert!(recovered
            .elements
            .iter()
            .all(|e| matches!(e, Element::Shape(_))));
        assert_eq!(
            recovered.elements[2].base().id,
            "x",
            "只剩个头的那个元素也捞回来"
        );
        assert_eq!(recovered.elements[1].base().id, json_id(&json));
        assert_eq!(recovered.notes.len(), 2, "{:?}", recovered.notes);
        assert_eq!(recovered.notes[0], "页面内容不完整（可能写到一半中断）");
        assert!(
            recovered.notes[1].starts_with("第 3 个元素（x）缺少 `x`"),
            "{}",
            recovered.notes[1]
        );
    }

    #[test]
    fn every_kind_has_a_template_and_edits_recover_or_explain() {
        for kind in ["shape", "text", "image", "connector"] {
            let template = template(kind).unwrap_or_else(|| panic!("{kind} 没有缺省值"));
            assert_eq!(template["type"], json!(kind.to_string()));
        }
        assert!(template("hologram").is_none());
        assert_eq!(missing_field("missing field `width`"), Some("width"));
        assert_eq!(missing_field("invalid type: null"), None);
        let shape = ShapeElement::new(1.0, 2.0, 30.0, 40.0, ShapeKind::Rectangle);
        let json = serde_json::to_string(&Element::Shape(shape.clone())).unwrap();
        assert_eq!(recover_edit(&json), Ok(Element::Shape(shape)));
        let mut broken: Value = serde_json::from_str(&json).unwrap();
        broken["base"].as_object_mut().unwrap().remove("height");
        assert!(recover_edit(&broken.to_string()).is_ok());
        assert!(recover_edit("not json")
            .unwrap_err()
            .contains("内容读不出来"));
        assert!(recover_edit("[1,2]").is_err());
    }
}
