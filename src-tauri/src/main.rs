#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
    // `--webui [port] [--db <path>] [--stencils <dir>]` 与 `--check-stencils <包.json>…`：不起窗口，
    // 分别起浏览器联调桥（开发调试与 e2e 用）和校验符号包（开发工具链用）。
    let args: Vec<String> = std::env::args().skip(1).collect();
    match edraw_mage_lib::launch_from_args(&args) {
        edraw_mage_lib::Launch::Webui {
            addr,
            db_path,
            stencils,
        } => {
            if let Err(err) = edraw_mage_lib::run_webui(addr, db_path, stencils) {
                eprintln!("联调桥启动失败: {err}");
                std::process::exit(1);
            }
        }
        edraw_mage_lib::Launch::CheckStencils { paths } => {
            if paths.is_empty() {
                eprintln!("用法：edraw-mage --check-stencils <符号包.json>…");
                std::process::exit(2);
            }
            if let Err(err) = edraw_mage_lib::run_check_stencils(&paths) {
                eprintln!("符号包校验失败: {err}");
                std::process::exit(1);
            }
        }
        edraw_mage_lib::Launch::Desktop => edraw_mage_lib::run(),
    }
}
