use super::*;
use crate::engine::model::*;
const FLOW: &[u8] = include_bytes!("fixtures/flow.drawio");

#[test]
fn native_pages_and_roundtrip() {
    let (project, warnings) = decode(FLOW).unwrap();
    assert!(warnings.is_empty());
    let data = project.encode().unwrap();
    for doc in [project.doc, Project::decode(&data).unwrap().doc] {
        assert_eq!(doc.pages.len(), 2);
        let p = &doc.pages[0];
        assert_eq!(p.name, "订单");
        assert_eq!((p.size.width, p.size.height), (600., 450.));
        let [Element::Connector(line), Element::Shape(a), Element::Shape(b)] =
            p.elements.as_slice()
        else {
            panic!()
        };
        assert_eq!(a.shape, ShapeKind::RoundedRectangle);
        assert_eq!(b.shape, ShapeKind::Diamond);
        assert_eq!(
            (a.base.x, a.base.y, a.base.width, a.base.height),
            (30., 30., 120., 60.)
        );
        assert_eq!(a.style.fill.color.as_deref(), Some("#dae8fc"));
        assert_eq!(a.style.stroke.color, "#6c8ebf");
        let text = a.text.as_ref().unwrap();
        assert_eq!(text.content, "接收\n订单");
        assert!(text.style.bold && text.style.italic);
        assert_eq!(line.style.end_arrow, Arrowhead::Open);
        assert_eq!(line.connector, ConnectorKind::Orthogonal);
        assert_eq!(line.waypoints[0].x, 180.);
        assert!(
            matches!(&line.start,Endpoint::Port{element_id,port:PortRef::Ratio{point}} if *element_id==a.base.id && point.x==1. && point.y==0.5)
        );
        assert!(
            matches!(&line.end,Endpoint::Port{element_id,port:PortRef::Auto} if *element_id==b.base.id)
        );
        let [Element::Shape(a), Element::Text(b), Element::Connector(line)] =
            doc.pages[1].elements.as_slice()
        else {
            panic!()
        };
        assert!(a.base.group_id.is_some());
        assert_eq!(a.base.group_id, b.base.group_id);
        assert_eq!(a.base.x, 0.);
        assert_eq!(b.base.x, 75.);
        assert_eq!(b.base.y, 30.);
        assert_eq!(b.text.content, "记录");
        assert!(matches!(line.start,Endpoint::Free{point} if point.x==15. && point.y==120.));
    }
}

fn graph(body: &str) -> String {
    format!("<mxGraphModel><root>{body}</root></mxGraphModel>")
}

#[test]
fn reports_loss_without_loading_external_content() {
    let input = graph(
        r#"<mxCell id="a" vertex="1" value="&lt;b&gt;A&lt;/b&gt;" style="shape=image;html=1;image=https://example.invalid/x;"><mxGeometry/></mxCell>
    <mxCell id="b" visible="0"/><mxCell id="c" parent="b" vertex="1"/><mxCell id="e" edge="1" source="a" target="c"/>"#,
    );
    let (p, w) = decode(input.as_bytes()).unwrap();
    assert_eq!(
        w,
        [
            "drawio:edge",
            "drawio:hidden",
            "drawio:shape",
            "drawio:style"
        ]
    );
    let [Element::Shape(a)] = p.doc.pages[0].elements.as_slice() else {
        panic!()
    };
    assert_eq!(a.shape, ShapeKind::Rectangle);
    assert_eq!(a.text.as_ref().unwrap().content, "A");
    assert!(p.assets.is_empty());
    let escaped = format!(
        "<diagram>{}</diagram>",
        input.replace('&', "&amp;").replace('<', "&lt;")
    );
    assert_eq!(decode(escaped.as_bytes()).unwrap().1, w);
}
#[test]
fn rejects_invalid_or_oversized_input() {
    for src in [
        graph(r#"<mxCell id="a"/><mxCell id="a"/>"#),
        graph(r#"<mxCell id="a" parent="a" vertex="1"><mxGeometry/></mxCell>"#),
        graph(r#"<mxCell id="a" vertex="1"><mxGeometry x="NaN"/></mxCell>"#),
        graph(
            &(0..5001)
                .map(|i| format!("<mxCell id='{i}'/>"))
                .collect::<String>(),
        ),
        format!(
            "<mxfile>{}</mxfile>",
            format!("<diagram>{}</diagram>", graph("")).repeat(101)
        ),
        format!("<!DOCTYPE mxGraphModel [<!ENTITY x 'x'>]>{}", graph("")),
        format!(
            "<mxfile><diagram>{}</diagram><diagram>bad!</diagram></mxfile>",
            graph("")
        ),
        "<diagram>eA==</diagram>".into(),
    ] {
        assert!(decode(src.as_bytes()).is_err());
    }
    let data = STANDARD.encode(miniz_oxide::deflate::compress_to_vec(b"too long", 6));
    assert!(expand(&data, 3).is_err());
}

#[test]
fn layer_order_relative_children_and_hidden_edges_survive_archive_roundtrip() {
    use crate::engine::layers;
    let (p, warnings) = decode(include_bytes!("fixtures/layers.drawio")).unwrap();
    assert!(warnings.is_empty());
    let mut copy = Project::decode(&p.encode().unwrap()).unwrap();
    let old = &p.doc.pages[0].layers[0].id;
    crate::engine::file_format::reidentify(&mut copy.doc, &mut copy.shows);
    assert_ne!(&copy.doc.pages[0].layers[0].id, old);
    for page in [&p.doc.pages[0], &copy.doc.pages[0]] {
        assert_eq!(
            page.layers
                .iter()
                .map(|l| l.name.as_str())
                .collect::<Vec<_>>(),
            ["框架", "流程", "注释"]
        );
        assert!(layers::is_layered(page));
        assert_eq!(page.active_layer.as_ref(), Some(&page.layers[1].id));
        let [panel, badge, edge, task, memo, link] = page.elements.as_slice() else {
            panic!()
        };
        assert!(layers::is_locked(page, panel) && layers::is_locked(page, badge));
        assert!(!panel.base().locked && !badge.base().locked);
        assert!(badge.base().group_id.is_some());
        assert_eq!(badge.base().group_id, panel.base().group_id);
        assert_eq!((badge.base().x, badge.base().y), (219., 99.));
        assert!(layers::is_hidden(page, memo) && layers::is_hidden(page, link));
        assert!(!layers::is_hidden(page, task));
        for (wire, from, to) in [(edge, badge, task), (link, task, memo)] {
            let Element::Connector(c) = wire else {
                panic!()
            };
            assert!(
                matches!(&c.start,Endpoint::Port{element_id,..} if *element_id==from.base().id)
            );
            assert!(matches!(&c.end,Endpoint::Port{element_id,..} if *element_id==to.base().id));
        }
    }
}

#[test]
fn anonymous_layer_and_rotated_relative_child_keep_independent_locks() {
    let input = graph(
        r#"<mxCell id="0"/><mxCell id="1" parent="0" visible="0"/>
      <mxCell id="2" parent="0" value="Details"/>
      <mxCell id="a" vertex="1" parent="2" style="rotation=90;locked=1;"><mxGeometry x="100" y="100" width="200" height="80"/></mxCell>
      <mxCell id="b" vertex="1" parent="a"><mxGeometry x="1" y="0.5" relative="1" width="16" height="16"><mxPoint as="offset" x="-8" y="-8"/></mxGeometry></mxCell>
      <mxCell id="c" vertex="1" parent="1"><mxGeometry x="50" y="60" width="80" height="40"/></mxCell>"#,
    );
    let (p, w) = decode(input.as_bytes()).unwrap();
    assert!(w.is_empty());
    let page = &p.doc.pages[0];
    assert!(!page.default_layer.visible);
    assert_eq!(page.layers.len(), 1);
    let [hidden, parent, child] = page.elements.as_slice() else {
        panic!()
    };
    assert!(hidden.base().layer_id.is_none());
    assert!(child.base().locked && parent.base().locked);
    assert_eq!((child.base().x, child.base().y), (144., 174.));
    assert_eq!(child.base().rotation, 0.);
    assert_eq!(page.active_layer.as_ref(), Some(&page.layers[0].id));
    let cycle = graph(r#"<mxCell id="a" parent="b"/><mxCell id="b" parent="a"/>"#);
    assert!(decode(cycle.as_bytes()).is_err());
}

#[test]
fn embedded_images_share_assets_across_pages_with_editable_captions_and_bound_edges() {
    let (p, warnings) = decode(include_bytes!("fixtures/images.drawio")).unwrap();
    assert!(warnings.is_empty(), "{warnings:?}");
    assert_eq!(p.assets.len(), 2);
    let copy = Project::decode(&p.encode().unwrap()).unwrap();
    assert_eq!(p.assets, copy.assets);
    for doc in [&p.doc, &copy.doc] {
        let [Element::Image(blue), Element::Text(label), Element::Image(tilted), Element::Image(orange), Element::Connector(edge)] =
            doc.pages[0].elements.as_slice()
        else {
            panic!()
        };
        let [Element::Image(reused)] = doc.pages[1].elements.as_slice() else {
            panic!()
        };
        assert_eq!(blue.mime, "image/png");
        assert_eq!(blue.asset_id, reused.asset_id);
        assert_eq!(blue.asset_id, tilted.asset_id);
        assert_eq!(label.text.content, "蓝色");
        assert!(blue.base.group_id.is_some() && blue.base.group_id == label.base.group_id);
        assert_eq!(label.base.y, blue.base.y + blue.base.height);
        assert_eq!(
            (tilted.base.width, tilted.base.height, tilted.base.rotation),
            (75., 60., 30.)
        );
        assert_eq!(orange.mime, "image/svg+xml");
        assert_eq!(
            (orange.base.width, orange.base.height, orange.base.y),
            (90., 45., 67.5)
        );
        assert!(matches!(&edge.start,Endpoint::Port{element_id,..} if *element_id==blue.base.id));
        assert!(matches!(&edge.end,Endpoint::Port{element_id,..} if *element_id==orange.base.id));
    }
}

#[test]
fn a_large_inline_image_does_not_relax_other_style_limits() {
    let data = format!(
        "<svg width='20' height='20' xmlns='http://www.w3.org/2000/svg'><!--{}--></svg>",
        "a".repeat(70_000)
    );
    let style = |key: &str| {
        graph(&format!(
            r#"<mxCell id="a" vertex="1" style="shape=image;{key}=data:image/svg+xml;base64,{};rotation=90;"><mxGeometry/></mxCell>"#,
            STANDARD.encode(&data)
        ))
    };
    let (p, w) = decode(style("image").as_bytes()).unwrap();
    assert_eq!(p.assets.into_values().next().unwrap(), data.as_bytes());
    assert!(w.is_empty());
    assert!(decode(style("other").as_bytes()).is_err());
}

#[test]
fn unreadable_and_non_standalone_images_fall_back_without_losing_text() {
    for source in [
        "broken",
        "<svg width='5' height='5'><script/></svg>",
        "<svg width='5' height='5'><image href='file:///x'/></svg>",
    ] {
        let xml = graph(&format!(
            r#"<mxCell id="a" vertex="1" value="说明" style="image;image=data:image/svg+xml,{};"><mxGeometry/></mxCell>"#,
            STANDARD.encode(source)
        ));
        let (p, w) = decode(xml.as_bytes()).unwrap();
        assert!(p.assets.is_empty());
        assert!(w.iter().any(|s| s == "drawio:style"));
        let [Element::Shape(placeholder)] = p.doc.pages[0].elements.as_slice() else {
            panic!()
        };
        assert_eq!(placeholder.text.as_ref().unwrap().content, "说明");
    }
}

#[test]
fn offline_fallbacks_keep_flowchart_uml_and_logic_gate_semantics() {
    let kinds = [
        ("mxgraph.flowchart.Manual_Input", ShapeKind::ManualInput),
        ("mxgraph.flowchart.multi-document", ShapeKind::MultiDocument),
        (
            "mxgraph.flowchart.off-page_reference",
            ShapeKind::OffPageConnector,
        ),
        ("mxgraph.flowchart.decision", ShapeKind::Decision),
        ("mxgraph.flowchart.process", ShapeKind::Process),
        ("process", ShapeKind::PredefinedProcess),
        ("manualInput", ShapeKind::ManualInput),
        ("umlActor", ShapeKind::UmlActor),
        ("component", ShapeKind::UmlComponent),
        ("folder", ShapeKind::UmlPackage),
        ("umlState", ShapeKind::UmlState),
        ("cube", ShapeKind::UmlNode),
        (
            "mxgraph.electrical.logic_gates.logic_gate;operation=and",
            ShapeKind::LogicAnd,
        ),
        (
            "mxgraph.electrical.logic_gates.logic_gate;operation=and;negating=1",
            ShapeKind::LogicNand,
        ),
        (
            "mxgraph.electrical.logic_gates.logic_gate;operation=or",
            ShapeKind::LogicOr,
        ),
        (
            "mxgraph.electrical.logic_gates.logic_gate;operation=or;negating=1",
            ShapeKind::LogicNor,
        ),
        (
            "mxgraph.electrical.logic_gates.logic_gate;operation=xor",
            ShapeKind::LogicXor,
        ),
        (
            "mxgraph.electrical.logic_gates.logic_gate;operation=xor;negating=1",
            ShapeKind::LogicXnor,
        ),
        (
            "mxgraph.electrical.logic_gates.d_type_flip-flop",
            ShapeKind::LogicDff,
        ),
    ];
    let cells = kinds
        .iter()
        .enumerate()
        .map(|(i, (kind, _))| {
            format!(r#"<mxCell id="{i}" vertex="1" style="shape={kind};"><mxGeometry/></mxCell>"#)
        })
        .collect::<String>();
    let (p, w) = decode(graph(&cells).as_bytes()).unwrap();
    assert!(w.is_empty());
    assert_eq!(p.doc.pages[0].elements.len(), kinds.len());
    for (element, (name, kind)) in p.doc.pages[0].elements.iter().zip(kinds) {
        let Element::Shape(shape) = element else {
            panic!()
        };
        assert_eq!(shape.shape, kind, "{name}");
    }
}

#[test]
fn outside_label_rotates_with_owner_and_stays_in_its_group() {
    let xml = graph(
        r#"<mxCell id="a" vertex="1" value="用户" style="shape=umlActor;verticalLabelPosition=bottom;verticalAlign=top;rotation=90;"><mxGeometry x="200" y="100" width="40" height="80"/></mxCell>"#,
    );
    let (p, w) = decode(xml.as_bytes()).unwrap();
    assert!(w.is_empty());
    let [Element::Shape(actor), Element::Text(label)] = p.doc.pages[0].elements.as_slice() else {
        panic!()
    };
    assert!(actor.text.is_none() && actor.base.group_id.is_some());
    assert_eq!(label.base.group_id, actor.base.group_id);
    assert_eq!(label.text.content, "用户");
    assert_eq!(label.base.rotation, 90.);
    assert_eq!(label.base.x, actor.base.x - actor.base.height);
    assert_eq!(label.base.y, actor.base.y);
}

#[test]
fn bpmn_custom_constraints_bind_before_and_after_archive_roundtrip() {
    let (project, warnings) = decode(include_bytes!("fixtures/bpmn.drawio")).unwrap();
    assert!(warnings.is_empty(), "{warnings:?}");
    let restored = Project::decode(&project.encode().unwrap()).unwrap();
    for doc in [project.doc, restored.doc] {
        let [Element::Connector(edge), _, Element::Shape(task), Element::Shape(gateway), ..] =
            doc.pages[0].elements.as_slice()
        else {
            panic!()
        };
        assert_eq!(task.shape, ShapeKind::BpmnUser);
        assert_eq!(gateway.shape, ShapeKind::BpmnParallel);
        for (node, endpoint, x, y) in [
            (task, &edge.start, 1., 0.25),
            (gateway, &edge.end, 0.25, 0.25),
        ] {
            assert_eq!(node.ports.len(), 2);
            assert!((node.ports[0].x - x).abs() < 1e-6);
            assert!((node.ports[0].y - y).abs() < 1e-6);
            assert!(
                matches!(endpoint, Endpoint::Port { element_id, port: PortRef::Index { index: 4 }} if *element_id == node.base.id)
            );
        }
    }
}

#[test]
fn nested_flow_preserves_binding_and_waypoints_after_fallback_and_roundtrip() {
    let (project, warnings) = decode(include_bytes!("fixtures/nested.drawio")).unwrap();
    assert_eq!(warnings, ["drawio:shape", "drawio:style"]);
    let bytes = project.encode().unwrap();
    for p in [project, Project::decode(&bytes).unwrap()] {
        assert_eq!(p.assets.len(), 1);
        let [first, second] = p.doc.pages.as_slice() else {
            panic!("expected two pages");
        };
        let [Element::Shape(panel), Element::Shape(port), Element::Connector(line), Element::Shape(target), Element::Image(icon)] =
            first.elements.as_slice()
        else {
            panic!("unexpected flow structure");
        };
        assert_eq!(panel.text.as_ref().unwrap().content, "受理\nA & B");
        assert_eq!(target.shape, ShapeKind::Rectangle);
        assert!(panel.base.group_id.is_some());
        for item in &first.elements[1..4] {
            assert_eq!(item.base().group_id, panel.base.group_id);
        }
        assert_eq!((port.base.x, port.base.y), (234., 129.));
        assert!(
            matches!(&line.start, Endpoint::Port {element_id, port:PortRef::Ratio{point}}
            if element_id == &port.base.id && (point.x, point.y) == (1., 0.5))
        );
        assert!(
            matches!(&line.end, Endpoint::Port {element_id, port:PortRef::Ratio{point}}
            if element_id == &target.base.id && (point.x, point.y) == (0., 0.25))
        );
        assert_eq!(line.waypoints.len(), 2);
        assert_eq!((line.waypoints[0].x, line.waypoints[0].y), (315., 135.));
        assert_eq!((line.waypoints[1].x, line.waypoints[1].y), (315., 210.));
        let [Element::Image(copy), Element::Text(memo), Element::Connector(link)] =
            second.elements.as_slice()
        else {
            panic!("unexpected archive structure");
        };
        assert_ne!(copy.base.id, icon.base.id);
        assert!(
            matches!(&link.start, Endpoint::Port {element_id, ..} if element_id == &copy.base.id)
        );
        assert!(
            matches!(&link.end, Endpoint::Port {element_id, ..} if element_id == &memo.base.id)
        );
    }
}
