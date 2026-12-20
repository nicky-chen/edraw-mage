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
