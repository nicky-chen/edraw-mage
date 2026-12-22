//! 复合符号使用普通可编辑图元，关系直接引用行或生命线上的固定端口。
use super::*;
use crate::engine::model::{Arrowhead, CustomPort, DashStyle, TextAlign, VAlign};

fn row(x: f64, y: f64, text: &str, key: &str, role: Role) -> ShapeElement {
    let mut s = ShapeElement::new(x, y, 176., 32., ShapeKind::Rectangle);
    let mut t = TextProps::new(text, Default::default());
    t.style.font_size = 12.;
    t.style.bold = role != Role::Field;
    if role == Role::Field {
        t.style.align = TextAlign::Left;
    }
    s.text = Some(t);
    tag(&mut s, role, key);
    s.base.group_id = Some(key.into());
    s
}
fn indexed(s: &ShapeElement, index: u32) -> Endpoint {
    Endpoint::Port {
        element_id: s.base.id.clone(),
        port: PortRef::Index { index },
    }
}

pub(super) fn insert(page: &Page, role: Role, at: Point) -> Option<ops::ChangeSet> {
    if !at.x.is_finite()
        || !at.y.is_finite()
        || !layers::is_usable(page, layers::target_layer(page).as_deref())
    {
        return None;
    }
    let mut items = vec![];
    let x = at.x - 208.;
    let y = at.y - 64.;
    match role {
        Role::Rack => {
            let mut rack = row(at.x - 94., at.y - 142., "Rack · 6U", &new_id(), role);
            rack.base.group_id = None;
            rack.base.width = 188.;
            rack.base.height = 284.;
            rack.text.as_mut()?.style.v_align = VAlign::Top;
            rack.style.fill = crate::engine::model::Fill::none();
            items.push(Element::Shape(rack));
        }
        Role::Entity | Role::Class => {
            let fields = if role == Role::Entity {
                [
                    ["Customer", "PK   id : int", "name : text", "email : text"],
                    [
                        "Order",
                        "PK   id : int",
                        "FK   customer_id : int",
                        "total : decimal",
                    ],
                ]
            } else {
                [
                    [
                        "Customer",
                        "– id : int",
                        "– name : string",
                        "+ orders() : Order[]",
                    ],
                    [
                        "Order",
                        "– id : int",
                        "– customer : Customer",
                        "+ total() : decimal",
                    ],
                ]
            };
            let mut pins = Vec::new();
            for (i, rows) in fields.into_iter().enumerate() {
                let key = new_id();
                for (j, text) in rows.into_iter().enumerate() {
                    let mut s = row(
                        x + 240. * i as f64,
                        y + 32. * j as f64,
                        text,
                        &key,
                        if j == 0 { role } else { Role::Field },
                    );
                    if j == 1 + i {
                        s.ports.push(CustomPort {
                            x: 1. - i as f64,
                            y: 0.5,
                            name: Some(text.into()),
                        });
                        pins.push(indexed(&s, 4));
                    }
                    items.push(Element::Shape(s));
                }
            }
            let mut c = link(pins.remove(0), pins.remove(0));
            c.style.end_arrow = if role == Role::Entity {
                Arrowhead::Open
            } else {
                Arrowhead::None
            };
            c.text = label("1 : N");
            items.push(Element::Connector(c));
        }
        Role::Lifeline => {
            let mut pins = Vec::new();
            for i in 0..2 {
                let key = new_id();
                let x = x + 240. * f64::from(i);
                items.push(Element::Shape(row(
                    x,
                    y - 64.,
                    if i == 0 { "Client" } else { "Service" },
                    &key,
                    role,
                )));
                let mut stem = row(x + 87., y - 32., "", &key, Role::Field);
                stem.text = None;
                stem.base.width = 2.;
                stem.base.height = 216.;
                stem.style.stroke.dash = DashStyle::Dash;
                stem.ports = (1..=5)
                    .map(|n| CustomPort {
                        x: 0.5,
                        y: f64::from(n) / 6.,
                        name: Some(format!("t{n}")),
                    })
                    .collect();
                pins.push([indexed(&stem, 4), indexed(&stem, 6)]);
                items.push(Element::Shape(stem));
            }
            for i in 0..2 {
                let mut c = link(pins[i][i].clone(), pins[1 - i][i].clone());
                c.connector = ConnectorKind::Straight;
                c.text = label(if i == 0 { "request()" } else { "result" });
                if i == 1 {
                    c.style.dash = DashStyle::Dash;
                    c.style.end_arrow = Arrowhead::Open;
                }
                items.push(Element::Connector(c));
            }
        }
        _ => return None,
    }
    for e in &mut items {
        layers::assign_target(page, e);
    }
    Some(ops::insert_elements(page, &items))
}
pub(super) fn add_field(page: &Page, header: &Element, name: &str) -> Option<ops::ChangeSet> {
    let p = part(header)?;
    if !matches!(p.role, Role::Class | Role::Entity) {
        return None;
    }
    label(name)?;
    let mut last = header;
    for e in &page.elements {
        if part(e).is_some_and(|f| f.series == p.series) {
            if !editable(page, e) || e.base().rotation != 0. {
                return None;
            }
            if e.base().y > last.base().y {
                last = e;
            }
        }
    }
    let b = last.base();
    let mut s = row(b.x, b.y + b.height, name, &p.series, Role::Field);
    s.base.group_id = header.base().group_id.clone();
    s.base.layer_id = b.layer_id.clone();
    s.base.width = b.width;
    s.base.height = b.height;
    Some(ops::insert_elements(page, &[Element::Shape(s)]))
}
