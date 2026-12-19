# edraw-mage

使用 Rust、Tauri 2、React 和 TypeScript 构建的桌面图示编辑器。几何、排版、布线等计算全部在 Rust 引擎里完成，React 只负责渲染与输入转发。

## 架构

- **Rust 是大脑**：`src-tauri/src/engine/` 是纯 Rust 引擎（文档模型、可逆变更与历史、几何与手柄、连接点、布线、吸附、文本排版、渲染列表），不依赖 tauri。
- **React 是视图**：`src/` 按渲染项画 SVG、转发指针事件，手势期间只做位移预览，不做几何运算。
- **本地 SQLite**：文档、页面与应用设置都存在应用数据目录下的 `edraw-mage.db`（`rusqlite`，bundled）；表结构版本随 `PRAGMA user_version` 迁移，同样不依赖 tauri。
- **两条通道、一套处理函数**：桌面端经 Tauri IPC，浏览器里经联调桥（`POST /ipc/:command`）。
- **类型契约**：命令入参与返回类型由 ts-rs 生成到 `src/lib/types/bindings/`，前端不手写镜像类型。

项目约定见 `AGENTS.md`，设计契约见 `DESIGN.md`。界面文案支持简体中文、繁体中文与英文（`src/i18n/`）。

## 当前功能

- **画布**：形状的插入、选中（点选 / Shift 多选 / 框选 / 全选）、移动、八向缩放、旋转、方向键微调；撤销 / 重做（一次手势一步）；滚轮、空格或中键拖拽、滚动条平移，Ctrl / Cmd + 滚轮在指针处缩放，整页 / 页宽适配与按比例缩放。
- **视图**：标尺、吸附参考线、网格线、页边距、分页符、动作按钮、极速链接模式可逐项开关（记在本地）；普通视图编辑、背景视图调页面底色；幻灯片演示（从首页 / 从当前页 / 自定义放映，方向键翻页）。
- **符号库**：77 种自绘符号，分基本形状、箭头、流程图、标注、标题栏与容器五类；左侧面板按分类浏览、搜索、折叠，库目录对话框决定显示哪些分类；功能区「形状」下拉插入、「替换形状」就地换形。从符号库插入会落到可视区里的空位，连续插入自动排开、不会跑出可视区。启动时装载的符号包（见「符号库与 drawio 转换」）和内置符号走同一套入口。
- **连接线**：拖胶点拉线、端点吸附、直线 / 曲线 / 直角三种线型、拖动端点与拐点、悬浮「+」快速添加相连图形；直角折线绕开途中的图形，放在容器里的图形之间照常连线。
- **文字**：双击图形或空白处进入编辑，提交后由 Rust 排版回传渲染项；字体 / 字号 / 行距 / 列表与文字颜色可调（系统字体按实际度量排版），支持上标 / 下标与文字高光。
- **排列**：层级、对齐与分布、组合 / 取消组合、锁定、翻转、旋转、精确设置宽高；剪贴板（复制 / 剪切 / 粘贴 / 再制）。
- **样式**：功能区与右侧样式面板改填充、线条（宽度 / 线型 / 箭头）、阴影与文字样式，一键快速样式，格式刷；内置主题可在功能区画廊或右侧面板一键套用。
- **页面**：加页 / 切换 / 重命名 / 删除；页面设置（纸型 / 方向 / 自定义尺寸 / 背景色）；自动扩展（页面随内容长大）与「适应到绘图」；编辑内容自动保存草稿，下次启动恢复。

面向用户的文件打开 / 保存与导出仍在开发中。

## 符号库与 drawio 转换

内置符号全部自绘。drawio 的内置符号库可以转成本产品自己的符号包（JSON，路径写在单位框里）：

```sh
pnpm stencils:convert --input "<drawio 目录>/js/stencils.min.js" --out design/stencils [--only er,flowchart]
cargo run -p edraw-mage -- --check-stencils design/stencils/flowchart.json
```

转换只取几何（轮廓、细节线、默认尺寸、是否等比），颜色与文字不取；`--check-stencils` 用引擎的装载器校验格式、标识与路径合法性。转换产物沿用 drawio 的许可（Apache-2.0，不得用于 Atlassian 生态），默认放在已 gitignore 的 `design/stencils/`，不随仓库提交。细节见 `AGENTS.md`。

符号包在启动时装载：桌面端读应用数据目录下的 `stencils/*.json`，联调桥用 `--stencils <目录>` 指定（`pnpm dev:webui` 默认指向 `design/stencils/`）。符号库面板的「导入符号」也可以随时选一个符号包文件导进来：引擎校验后存进符号包目录（重启还在），包有问题会报出原因、什么都不改。装进来的包按包名成为符号库面板与「形状 / 替换形状」菜单里的一组，插入、连线、改样式、撤销都与内置符号一样；文档里按 `包/符号` 引用它，包不在时图形退回矩形替身、内容不丢。

## 本地开发

需要 [Tauri 系统依赖](https://v2.tauri.app/start/prerequisites/)、稳定版 Rust、Node.js 22.12+ 和 pnpm 10。在项目根目录执行：

```sh
pnpm install --frozen-lockfile
pnpm dev
```

其他入口：

| 命令 | 作用 |
|---|---|
| `pnpm dev:webui` | 构建前端后以联调桥模式启动后端，打开 <http://127.0.0.1:20178>；供不装桌面壳的调试，只监听本机。默认顺带装载 `design/stencils/` 下的符号包、用内存数据库；要跨重启保留数据，在命令末尾加 `--db <path>` 指定库文件 |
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
| `src-tauri/src/engine/` | 纯 Rust 引擎：文档模型、历史、几何、连接点、布线、吸附、文本排版、内置符号表（`shapes/`）、外部符号包（`stencil.rs`：校验与运行时装载）、主题、渲染列表 |
| `src-tauri/src/database/` | 本地 SQLite：连接、表结构与版本迁移、按表的读写 |
| `src-tauri/src/commands/` | Tauri 命令（对引擎处理函数的薄封装） |
| `src-tauri/src/ipc_bridge/` | 浏览器联调桥 |
| `src/` | React 界面：首页、功能区、编辑器外壳、符号库与面板、i18n |
| `src/editor/` | 编辑器：画布与手势、编辑会话 hook、状态栏与页面标签 |
| `src/lib/editorActions.ts` | 功能区 / 面板驱动编辑器的动作上下文（业务模块不直接依赖 `editor`） |
| `src/lib/ipc.ts` | 前端调用后端的唯一入口 |
| `src/lib/types/bindings/` | ts-rs 生成的类型（不要手改） |
| `scripts/` | 开发工具链：门禁、架构依赖检查、i18n 同步、drawio 符号库转换、参考提取 |
