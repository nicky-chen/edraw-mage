fn main() {
    // 使用目标平台信息，确保交叉构建与本机构建的窗口线程栈一致。
    match std::env::var("TARGET").as_deref() {
        Ok("x86_64-pc-windows-msvc") => println!("cargo:rustc-link-arg-bins=/STACK:33554432"),
        Ok("x86_64-pc-windows-gnu") => println!("cargo:rustc-link-arg-bins=-Wl,--stack,33554432"),
        _ => {}
    }
    tauri_build::build()
}
