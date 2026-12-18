//! 纯 Rust 图形引擎：不依赖 tauri，全部可用 `cargo test --lib engine` 单测。
//!
//! 分层（依赖方向单向，禁止反向）：
//! `model`（数据）→ `geom` / `shapes`（几何）→ `render`（渲染项）→ `dto`（命令契约）。
//! 文档是唯一事实源；前端只拿渲染项画画，不持有可写的文档状态。

pub mod dto;
pub mod geom;
pub mod model;
pub mod render;
pub mod shapes;
