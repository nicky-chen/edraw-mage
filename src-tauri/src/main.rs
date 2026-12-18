#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
    // `--webui [port] [--db <path>]`：不起窗口，只起浏览器联调桥（开发调试与 e2e 用）。
    let args: Vec<String> = std::env::args().skip(1).collect();
    if let edraw_mage_lib::Launch::Webui { addr, db_path } = edraw_mage_lib::launch_from_args(&args)
    {
        if let Err(err) = edraw_mage_lib::run_webui(addr, db_path) {
            eprintln!("联调桥启动失败: {err}");
            std::process::exit(1);
        }
        return;
    }
    edraw_mage_lib::run();
}
