//! 基础几何类型。目前只有点（连接线端点与连接点坐标在用）；矩形、包围盒、相交等
//! 随引擎核心阶段的几何模块一起补齐。全部是纯函数，不做 IO。

use serde::{Deserialize, Serialize};
use ts_rs::TS;

#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize, TS)]
#[ts(export, export_to = "../../src/lib/types/bindings/Point.ts")]
pub struct Point {
    pub x: f64,
    pub y: f64,
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn point_roundtrips_through_json() {
        let p = Point { x: 1.5, y: -2.0 };
        let json = serde_json::to_string(&p).expect("serialize");
        assert_eq!(json, r#"{"x":1.5,"y":-2.0}"#);
        assert_eq!(
            serde_json::from_str::<Point>(&json).expect("deserialize"),
            p
        );
    }
}
