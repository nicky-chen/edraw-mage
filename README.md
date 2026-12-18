# edraw-mage

使用 Rust、Tauri 2、React 和 TypeScript 构建的桌面图示编辑器。几何、排版、布线等计算全部在 Rust 引擎里完成，React 只负责渲染与输入转发。

## 架构

- **Rust 是大脑**：`src-tauri/src/engine/` 是纯 Rust 引擎（文档模型、渲染列表，后续补齐历史、几何、连接点、布线、吸附、文本排版），不依赖 tauri。
- **React 是视图**：`src/` 按渲染项画 SVG、转发指针事件，不做几何运算。
- **本地 SQLite**：文档、页面与应用设置都存在应用数据目录下的 `edraw-mage.db`（`rusqlite`，bundled）；表结构版本随 `PRAGMA user_version` 迁移，同样不依赖 tauri。
- **两条通道、一套处理函数**：桌面端经 Tauri IPC，浏览器里经联调桥（`POST /ipc/:command`）。
- **类型契约**：命令入参与返回类型由 ts-rs 生成到 `src/lib/types/bindings/`，前端不手写镜像类型。

项目约定见 `AGENTS.md`，设计契约见 `DESIGN.md`。界面文案支持简体中文、繁体中文与英文（`src/i18n/`）。

## 本地开发

需要 [Tauri 系统依赖](https://v2.tauri.app/start/prerequisites/)、稳定版 Rust、Node.js 22.12+ 和 pnpm 10。在项目根目录执行：

```sh
pnpm install --frozen-lockfile
pnpm dev
```

其他入口：

| 命令 | 作用 |
|---|---|
| `pnpm dev:webui` | 构建前端后以联调桥模式启动后端，打开 <http://127.0.0.1:20178>；供不装桌面壳的调试，只监听本机。默认用内存数据库，加 `-- --db <path>` 可指定库文件以跨重启保留数据 |
| `pnpm dev:renderer` | 只起前端开发服务器 <http://127.0.0.1:1420>（没有后端，调用命令会失败） |

## 检查与构建

```sh
pnpm verify   # 一键门禁：rust fmt / clippy / test、typecheck、lint、单测、架构依赖、knip、绑定同步
pnpm build    # 打包桌面应用，产物在 target/release/bundle/
```

改了 Rust 里带 `#[ts(export)]` 的类型后运行 `pnpm bindings:gen` 并提交生成物；改了文案后运行 `pnpm i18n:sync` 同步其他语言包。

## 项目结构

| 路径 | 内容 |
|---|---|
| `src-tauri/src/engine/` | 纯 Rust 引擎 |
| `src-tauri/src/database/` | 本地 SQLite：连接、表结构与版本迁移、按表的读写 |
| `src-tauri/src/commands/` | Tauri 命令（对引擎处理函数的薄封装） |
| `src-tauri/src/ipc_bridge/` | 浏览器联调桥 |
| `src/` | React 界面：首页、功能区、编辑器外壳、符号库与面板、i18n |
| `src/lib/ipc.ts` | 前端调用后端的唯一入口 |
| `src/lib/types/bindings/` | ts-rs 生成的类型（不要手改） |
| `scripts/` | 开发工具链：门禁、架构依赖检查、i18n 同步、参考提取 |
