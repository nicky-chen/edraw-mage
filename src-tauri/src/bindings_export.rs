//! ts-rs 绑定导出锚点。
//!
//! 各类型的 `#[ts(export, export_to = "../../src/lib/types/bindings/<Name>.ts")]`
//! 会让 ts-rs 自动生成 `export_bindings_*` 测试：`cargo test --lib export_bindings`
//! 即把生成物写到前端 `src/lib/types/bindings/`（等价于 `pnpm bindings:gen`）。
//! 注意 `export_to` 相对 `src-tauri/src/` 解析，所以要带 `../../`。
//! `pnpm verify` 校验生成物与 Rust 定义一一对应、且已提交。
//!
//! 新命令接入：给入参/返回类型加 `#[derive(ts_rs::TS)]` 与上面的 `#[ts(export …)]` 即可。

#[cfg(test)]
mod export {
    /// 套件锚点：真正的导出由 ts-rs 为每个 `#[ts(export)]` 类型自动生成的测试完成。
    #[test]
    fn ts_bindings_export_suite_runs() {}
}
