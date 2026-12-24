//! 使用与本项目离线符号包转换器相同的包名和符号名。只查询已加载的符号。
use crate::engine::{model::ShapeKind, stencil};

fn slug(name: &str) -> String {
    name.split(|c: char| !c.is_ascii_alphanumeric())
        .filter(|part| !part.is_empty())
        .collect::<Vec<_>>()
        .join("_")
        .to_ascii_lowercase()
}

pub(super) fn installed(name: &str) -> Option<String> {
    let (namespace, symbol) = name.strip_prefix("mxgraph.")?.rsplit_once('.')?;
    let pack = slug(namespace);
    let symbol = slug(symbol);
    if pack.is_empty() || symbol.is_empty() {
        return None;
    }
    let key = stencil::key_of(&pack, &format!("{pack}_{symbol}"));
    if stencil::lookup(&key).is_some() {
        return Some(key);
    }
    let bundled = format!("industry_{key}");
    stencil::lookup(&bundled).map(|_| bundled)
}

pub(super) fn builtin(
    name: &str,
    rounded: bool,
    operation: Option<&str>,
    negated: bool,
) -> Option<ShapeKind> {
    use ShapeKind::*;
    let name = name.to_ascii_lowercase();
    if let Some(flow) = name.strip_prefix("mxgraph.flowchart.") {
        return Some(match slug(flow).as_str() {
            "annotation_1" => BracketLeft,
            "annotation_2" => BracketRight,
            "card" => Card,
            "collate" => Collate,
            "data" => Data,
            "database" => Cylinder,
            "decision" => Decision,
            "delay" => Delay,
            "display" => Display,
            "document" | "document2" => Document,
            "extract_or_measurement" => Triangle,
            "loop_limit" => LoopLimit,
            "manual_input" => ManualInput,
            "manual_operation" => ManualOperation,
            "merge_or_storage" => Merge,
            "multi_document" => MultiDocument,
            "off_page_reference" => OffPageConnector,
            "on_page_reference" => Connector,
            "or" | "or_2" => Or,
            "paper_tape" => PunchedTape,
            "predefined_process" => PredefinedProcess,
            "preparation" => Hexagon,
            "process" => Process,
            "sort" => Sort,
            "start_1" | "terminator" => Terminator,
            "start_2" => Circle,
            "stored_data" | "direct_data" => StoredData,
            "summing_function" | "summing_junction" => SummingJunction,
            "transfer" => ArrowRight,
            _ => return None,
        });
    }
    if let Some(gate) = name.strip_prefix("mxgraph.electrical.logic_gates.") {
        return Some(match gate {
            "logic_gate" => match (operation.unwrap_or("and"), negated) {
                ("and", false) => LogicAnd,
                ("and", true) => LogicNand,
                ("or", false) => LogicOr,
                ("or", true) => LogicNor,
                ("xor", false) => LogicXor,
                ("xor", true) => LogicXnor,
                _ => return None,
            },
            "buffer2" => LogicBuffer,
            "inverter_2" => LogicNot,
            "d_type_flip-flop" => LogicDff,
            _ => return None,
        });
    }
    Some(match name.as_str() {
        "" | "rectangle" | "rect" if rounded => RoundedRectangle,
        "" | "rectangle" | "rect" => Rectangle,
        "ellipse" => Ellipse,
        "rhombus" | "diamond" => Diamond,
        "triangle" => Triangle,
        "hexagon" => Hexagon,
        "parallelogram" => Parallelogram,
        "trapezoid" => Trapezoid,
        "cloud" => Cloud,
        "note" | "note2" => Note,
        "cylinder" | "cylinder2" | "cylinder3" | "datastore" => Cylinder,
        "document" | "document2" => Document,
        "process" | "process2" => PredefinedProcess,
        "terminator" => Terminator,
        "manualinput" => ManualInput,
        "offpageconnector" => OffPageConnector,
        "card" => Card,
        "tape" => PunchedTape,
        "step" => ChevronRight,
        "callout" => CalloutRectangle,
        "umlactor" => UmlActor,
        "umlstate" => UmlState,
        "cube" => UmlNode,
        "folder" => UmlPackage,
        "component" => UmlComponent,
        _ => return None,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn offline_engineering_libraries_resolve_nested_namespaces() {
        for name in [
            "mxgraph.electrical.resistors.resistor_1",
            "mxgraph.pid.valves.angle",
        ] {
            let key = installed(name).unwrap();
            let (_, ports) = stencil::lookup_with_ports(&key).unwrap();
            assert!(ports.len() >= 2);
        }
        assert_eq!(installed("mxgraph.pid.unknown.not_a_valve"), None);
    }
}
