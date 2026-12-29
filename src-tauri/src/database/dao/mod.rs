//! 数据访问对象：按表分文件，统一写成 `impl Database`。
//!
//! 只放已经有调用方的读写；查询条件用到什么，什么才进列，其余内容整体存 JSON。

mod ai;
mod assets;
mod comments;
pub(super) mod documents;
mod projects;
mod saved_styles;
mod saved_themes;
mod scratchpad;
mod settings;
mod user_libraries;

pub(crate) use assets::AssetRecord;
pub(super) mod slideshows;
