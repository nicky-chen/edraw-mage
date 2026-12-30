<p align="center">
  <img src="src/mark.png" width="88" height="88" alt="句芒图示图标">
</p>

<h1 align="center">句芒图示 · edraw-mage</h1>

<p align="center">
  <strong>在桌面或本机浏览器里画流程图、系统架构图和思维导图。</strong><br>
  从 57 个内置模板或 Mermaid 代码起步，拖动节点调整布局，连线自动跟随。
</p>

<p align="center">
  <a href="#快速开始">快速开始</a> ·
  <a href="#系统架构">系统架构</a> ·
  <a href="docs/guide.md">使用指南</a> ·
  <a href="#参与开发">参与开发</a> ·
  <a href="LICENSE">MIT 许可</a>
</p>

![句芒图示 Web 端正在编辑年度经营计划思维导图，左侧是符号库，顶部可切换主题](docs/images/editor.png)

## 用句芒图示能做什么

| 想做的事       | 可以这样开始                                                                                                                           |
| -------------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| 梳理业务流程   | 打开「采购申请泳道图」，把审批节点拖到对应的泳道。开启自动避障，直角线会尝试绕开其他图形。                                             |
| 把代码变成图   | 在「插入 → Mermaid绘图」里粘贴[示例代码](docs/guide.md#从一张采购流程图开始)，预览后插入。节点和连线都能单独编辑，也可以回到源码修改。 |
| 接着改已有的图 | 导入 `.drawio` 或对应的 XML 文件，按图层整理内容。复杂样式和外部符号的还原程度取决于源文件。                                           |
| 分享并保留源稿 | 保存为 `.emage` 工程，或导出 PDF、PNG、SVG 和离线 HTML。带有[内嵌源数据](docs/guide.md#保存分享与演示)的 SVG 和 PNG 还能导回编辑器。   |
| 用本地模型起草 | 配置本机模型后，用文字描述流程或时序，确认预览后再插入画布。常规绘图无需模型。                                                         |

## 快速开始

两种模式都需要稳定版 Rust 和 [Tauri 2 系统依赖](https://v2.tauri.app/start/prerequisites/)。推荐 Node.js 24（24.15 及以上）和 pnpm 10.23.0。

```sh
git clone https://github.com/nicky-chen/edraw-mage.git
cd edraw-mage
pnpm install --frozen-lockfile
```

| 运行方式    | 启动命令         | 文档存在哪里                                                                                                    |
| ----------- | ---------------- | --------------------------------------------------------------------------------------------------------------- |
| 桌面端      | `pnpm dev`       | 自动打开 Tauri 窗口，文档保存在应用数据目录的 `edraw-mage.db`；同时在 <http://127.0.0.1:21680> 提供浏览器入口。 |
| 本地 Web 端 | `pnpm dev:webui` | 启动后访问 <http://127.0.0.1:21680>。默认使用内存数据库，停止服务后数据会丢失。                                 |

**要在 Web 端保留文档**，用 `pnpm dev:webui --db ./webui.db` 启动。下次使用同一路径即可继续编辑。请把数据库文件留在本机，避免提交到仓库。

> 浏览器入口依赖本机 Rust 服务，单独托管 `dist/` 无法编辑。桌面端与 Web 端都只监听回环地址，没有登录鉴权，适合本地使用和开发。请勿直接暴露到公网。

## 系统架构

桌面端和 Web 端共用 React 界面与 Rust 绘图引擎。[前端通信模块](src/lib/ipc.ts) 根据运行环境选择 Tauri IPC 或本机 HTTP。两条通道调用同一组 [Rust 命令](src-tauri/src/commands/)，由命令层协调编辑会话、绘图计算和本地存储。

![技术架构图。React 界面经 Tauri IPC 或 Axum HTTP 调用 Rust 命令层。命令层分别访问绘图引擎和 SQLite，引擎生成的场景交给 GPU 或 SVG 画布渲染。](docs/images/architecture.webp)

### 拖动一个节点时，发生了什么

1. **按下。** [CanvasStage](src/editor/CanvasStage.tsx) 捕获指针，[编辑会话](src/editor/useEditorSession.ts) 发起手势。[EngineState](src-tauri/src/store.rs) 中的编辑器保留操作前的状态，按 Esc 就能回到原位。
2. **移动。** [Rust 引擎](src-tauri/src/engine/) 计算吸附位置和连接线路径，更新场景树。[GPU 画布](src-tauri/src/canvas/) 和 [SVG 画布](src/rendering/) 使用同一份计算结果，切换渲染模式时图形和连线保持一致。
3. **松开。** 命令层把整次拖动记为一步撤销，并将变更写入 [SQLite](src-tauri/src/database/)。即使指针移动了数百次，撤销一次就能同时恢复节点和连线。

用「文件 → 导入」打开[可编辑的 SVG 架构简图](docs/images/architecture.svg)，拖动「SQLite」节点就能试一遍。想了解桌面 GPU 直绘、Web 离屏渲染和增量更新，见[画布与渲染](RENDERING.md)。

## 参与开发

欢迎提交 Issue 和 Pull Request。报告问题时请附上操作系统、桌面或 Web 模式、画布模式和复现步骤。图形显示有差异时，一份去掉敏感内容的最小示例最有帮助。

| 命令                | 用途                                                                         |
| ------------------- | ---------------------------------------------------------------------------- |
| `pnpm dev:renderer` | 只启动 Vite 前端，地址为 <http://127.0.0.1:1420>。完整编辑需要 Rust 后端。   |
| `pnpm bindings:gen` | 修改 Rust 接口类型后，重新生成 [TypeScript 类型](src/lib/types/bindings/)。  |
| `pnpm i18n:sync`    | 同步简体中文、繁体中文和英文界面词条。                                       |
| `pnpm verify`       | 检查 Rust 和前端代码、单元测试、模块依赖与生成类型。                         |
| `pnpm smoke`        | 在真实浏览器中验证交互和导出，需要 Chrome、SQLite CLI、Poppler 和 librsvg。  |
| `pnpm build`        | 打包桌面应用，默认输出到 `target/release/bundle/`。                          |
| `pnpm release`      | 给当前提交打版本标签并推送，GitHub Actions 随后构建安装包并发布到 Releases。 |

### 发布新版本

版本号记在 `src-tauri/Cargo.toml`，发版从推送标签开始：

1. `pnpm release --version 0.2.0` 把 `Cargo.toml`、`package.json`、`Cargo.lock` 的版本号一起改好，跑完 `pnpm verify` 后提交，并推送带发行说明的标签 `v0.2.0`。
2. GitHub Actions 再跑一遍验证，构建 macOS（Apple 芯片与 Intel）和 Windows 安装包，发布到 [Releases](https://github.com/nicky-chen/edraw-mage/releases)，附带 `SHA256SUMS.txt`。
3. 想先看产物再公开，在 Actions 页面对同一个标签选「Run workflow」并勾选草稿。

发行说明按上一个标签以来的提交记录分组生成，也可以用 `pnpm release --notes "…"` 整段指定。先看计划用 `pnpm release --dry-run`。

安装包带着安装引导：macOS 的 DMG（`edrawMage_<版本>_aarch64.dmg` / `_x86_64.dmg`）有品牌背景，把应用拖到「应用程序」即可；Windows 的安装向导可选简体、繁体或英文，按当前用户安装、不需要管理员权限。DMG 由 `scripts/create-dmg.mjs` 生成，Windows 向导的头部图与侧栏图由 `pnpm installer:art` 从 `src-tauri/nsis/*.svg` 渲出。

桌面版会自己检查更新：清单和安装包都在 GitHub Releases 上（`latest.json`），启动后在后台检查，有新版本就下载好，标题栏亮起「新版本」标记，点开「关于」重启即可更新。更新包用 `pnpm tauri signer generate` 生成的密钥签名，私钥与口令配在仓库机密 `TAURI_SIGNING_PRIVATE_KEY` / `TAURI_SIGNING_PRIVATE_KEY_PASSWORD` 里，公钥写在 `src-tauri/tauri.conf.json`。私钥丢失后已安装的版本将无法再收到更新，务必备份。

- [项目约定](AGENTS.md) · [界面设计](DESIGN.md) · [画布与渲染](RENDERING.md) · [富文本方案](RICHTEXT.md) · [开发进度](REMAINING.md)
- [Agent 与记忆系统实施计划](AI_AGENT_MEMORY_PLAN.md) · [模板对话样稿](docs/ai-template-chat-preview.html) · [AI 设置样稿](docs/ai-settings-preview.html)。两份 HTML 样稿可在本地打开，使用模拟数据，不连接模型。

## 许可

项目代码采用 [MIT 许可](LICENSE)。自行转换的第三方符号包遵循原素材许可，详见[符号库与 draw.io 转换](docs/guide.md#符号库与-drawio-转换)。
