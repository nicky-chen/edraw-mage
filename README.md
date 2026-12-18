# edraw-mage

使用 Rust、Tauri 2、React 和 TypeScript 构建的桌面应用。启动后，首页通过 Tauri 命令向 Rust 查询版本、操作系统和处理器架构。

## 本地开发

需要安装 [Tauri 系统依赖](https://v2.tauri.app/start/prerequisites/)、稳定版 Rust、Node.js 22.12+ 和 pnpm 10。在项目根目录执行以下命令。

```sh
pnpm install --frozen-lockfile
pnpm dev
```

只调试前端时，运行 `pnpm dev:renderer` 并打开 <http://127.0.0.1:1420>。浏览器预览没有 Rust 进程，首页会标明预览模式。两个开发命令共用端口，请分别运行。

## 项目结构

- `Cargo.toml` 定义工作区，可以直接在根目录使用 Cargo。
- `src-tauri/src/main.rs` 启动客户端，`lib.rs` 注册 Tauri 命令。
- `src-tauri/src/commands/` 存放 Rust 命令和单元测试。
- `src-tauri/tauri.conf.json` 配置窗口、开发服务器和打包选项。
- `src/App.tsx` 是首页，`src/lib/ipc.ts` 封装对 Rust 的调用。

## 检查与构建

```sh
cargo fmt --all --check
cargo check --locked
cargo test --locked
pnpm build:renderer
```

`pnpm build:renderer` 包含 TypeScript 类型检查。运行 `pnpm build` 构建当前平台的桌面应用，打包产物位于 `target/release/bundle/`。
