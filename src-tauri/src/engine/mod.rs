//! 纯 Rust 图形引擎：不依赖 tauri，全部可用 `cargo test --lib engine` 单测。
//!
//! 分层（依赖方向单向，禁止反向）：
//! `model`（数据）→ `geom` / `shapes`（几何）→ `render`（渲染项）→ `dto`（命令契约）。
//! 文档是唯一事实源；前端只拿渲染项画画，不持有可写的文档状态。
//! `ops`（可逆变更）、`layers`（图层归属与按层分段）、`history`、`snap`、`routing`、`ports` 都只依赖
//! `model` / `geom`，被 `render` 与命令层使用。

// 阶段 2 的引擎核心先于命令层落地（纯函数先行）。非测试构建里暂时容忍「目前只有测试在用」的项；
// 测试构建不放宽——连测试都不用的死代码照样会被编译器揪出来。
// 命令层（阶段 3）接入后逐个模块摘掉这一行。
#[cfg_attr(not(test), allow(dead_code))]
pub mod geom;

pub mod attachment;
pub mod boolean;
pub mod branches;
pub mod bucket;
pub mod comments;
pub(crate) mod containers;
pub mod data_map;
pub mod decoration;
pub mod diagram_parts;
pub mod drawio;
pub mod dto;
pub mod eraser;
pub mod export;
pub mod file_format;
pub mod fill_tiles;
pub mod floor;
pub(crate) mod flow_routing;
pub mod freehand;
pub mod gantt;
pub mod groups;
#[cfg_attr(not(test), allow(dead_code))]
pub mod history;
pub mod history_kind;
pub mod image;
pub mod label_place;
pub mod lanes;
mod layered;
pub mod layers;
pub mod layout;
pub mod line_jump;
mod maps;
pub mod mermaid;
pub mod model;
pub mod navigation;
#[cfg_attr(not(test), allow(dead_code))]
pub mod ops;
pub mod org;
pub mod outline_text;
pub mod page_fields;
#[cfg_attr(not(test), allow(dead_code))]
pub mod path_edit;
pub mod placeholders;
pub(crate) mod placement;
pub mod ports;
pub mod precision;
pub mod protection;
pub mod qrcode;
pub mod render;
pub mod repair;
#[cfg_attr(not(test), allow(dead_code))]
pub mod routing;
pub(crate) mod scene;
pub mod sections;
pub(crate) mod shadow;
pub mod shape_data;
pub(crate) mod shape_numbers;
pub mod shapes;
mod sketch;
pub mod sketch_recognize;
pub mod slideshow;
#[cfg_attr(not(test), allow(dead_code))]
pub mod smart_shape;
pub mod snap;
pub mod splice;
pub mod spring;
pub mod stencil;
pub mod structure;
pub mod style_rules;
pub mod symbol_sheet;
pub mod table;
pub mod templates;
#[cfg_attr(not(test), allow(dead_code))]
pub mod text;
#[cfg_attr(not(test), allow(dead_code))]
pub mod theme;
pub mod timeline;
pub mod topic_numbers;
pub mod tree;
