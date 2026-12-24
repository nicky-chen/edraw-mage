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
