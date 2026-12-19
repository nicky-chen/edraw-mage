# edraw-mage · 项目约定

桌面图示编辑器：**Tauri 2 + Rust（引擎）+ React（视图）**，pnpm + Cargo workspace。界面与交互对标参考软件，基准材料在本地 `design/ref/`。
任何改动动手前先读本文；设计层契约另见 `DESIGN.md`。

## 架构边界（必须遵守）

- **Rust 是大脑**：`src-tauri/src/engine/` 是纯 Rust 模块（不依赖 tauri），承载文档与页面模型、历史、几何、连接点、布线、吸附、文本排版、符号几何、主题、渲染列表。几何、排版、布线、吸附、选择结果只在 Rust 计算。
- **持久化只用本地 SQLite**：`src-tauri/src/database/`（`rusqlite`，bundled）是唯一落盘去处，同样不依赖 tauri。库文件是应用数据目录下的 `edraw-mage.db`，连接由 `EngineState` 独占持有——文档的内存状态与库内的行在同一把状态锁下保持一致。表结构版本写在 `PRAGMA user_version`（`schema.rs` 的 `SCHEMA_VERSION`）：未上线阶段直接改幂等建表语句；上线后升版，并在 `migrate` 里补「从上一版升上来」的步骤。读写写成 `impl Database`，按表放 `database/dao/`。单测与联调桥默认用内存库（`EngineState::in_memory()`），`cargo test` 不碰真实库文件。`engine/` 与 `database/` 不得引用 tauri（有测试断言）。
- **React 是视图**：`src/` 只做三件事——按渲染项设置 DOM 属性；靠 DOM 识别点中了哪个元素或手柄（节点带 id，不做几何运算）；手势期间给元素组打 `translate` 做即时预览。
- **命令处理函数只依赖引擎状态**（`store.rs` 的 `EngineState`），不碰 `AppHandle`。桌面 IPC 与浏览器联调桥（`ipc_bridge/`）共用同一处理函数；新增命令必须同时注册到 Tauri 的 `generate_handler!` 与 `ipc_bridge` 路由表，`cargo test` 里有注册断言防漏。
- **类型契约用 ts-rs**：命令入参与返回类型标 `#[derive(ts_rs::TS)]` + `#[ts(export, export_to = "../../src/lib/types/bindings/<Name>.ts")]`（路径相对 `src-tauri/src/`）。改了类型跑 `pnpm bindings:gen` 并提交生成物（`pnpm verify` 校验生成物与 Rust 定义一一对应且已提交）。前端从 `@/lib/types/bindings/<Name>` 导入，禁止手写镜像类型。
- **新增命令四处一起改**：`commands/` 里写 `handle_*` 处理函数与 `#[tauri::command]` 薄封装；`lib.rs` 的 `generate_handler!`；`ipc_bridge::routes`（参数名与命令形参名一致）；`src/lib/ipc.ts` 加带类型的包装函数。`COMMAND_NAMES` 同步，测试会按真实注册表把每个命令经 IPC 调一遍。
- **视口（缩放 / 平移）是前端状态**，随手势事件带给 Rust。
- **手势协议**：`gesture_begin / update / end` 三段式；非手势的修改一律经 `commands::commit_change`（撤销 / 重做、页面操作同样先调 `abandon_gesture`）——它会先放弃悬着的手势，迟到的收尾就不会拿旧快照盖掉其间的修改。不要绕开它直接改页面。
- **画布指针事件的两条经验**：按下时视口捕获了指针，随后的 click / dblclick 目标是视口本身，识别元素要靠按下时的目标；拾取与开手势要等引擎往返，松开可能先到，开完手势必须立刻收尾（`CanvasStage` 的 `beginAfterPick`）。画布交互改动后要起联调桥在真实浏览器里冒烟，jsdom 测不出这两类问题。
- **前端模块依赖走白名单**：`architecture-policy.json` 规定每个顶层模块能 import 谁（`pnpm architecture:check`，零基线）。`components` 是通用基座、不依赖业务模块；业务模块只向下依赖 `components` / `i18n` / `lib`。功能区与面板要驱动编辑器时，经 `lib/editorActions.ts` 的上下文拿动作（编辑器视图在顶层 Provide），不 import `editor`。新增顶层模块先在策略里声明，`editor` 需要组合 `ribbon` / `library` / `panels` 时才放开对应依赖。
- Node 脚本（`scripts/`）是开发工具链，不算引擎逻辑。

## 目录

```
src-tauri/src/
  engine/     纯 Rust 引擎：model（文档模型）、geom/（几何·命中·手柄·缩放）、ops + history
              （可逆变更集与撤销栈）、text/（换行与字体度量）、ports（连接点）、routing（布线）、
              snap（吸附）、shapes（内置形状路径）、render（渲染项与 SVG）、dto（命令契约）；
              后续：stencil theme
  database/   本地 SQLite：mod.rs 打开连接；schema.rs 表结构与版本；dao/ 按表的读写
  commands/   Tauri 命令（薄封装）：doc.rs（文档 / 场景 / 撤销重做 / 草稿恢复）、edit.rs（选中 / 删除 / 手势 /
              文字插入）、arrange.rs（全选 / 排列 / 剪贴板 / 页面 / 连接线插入）、style.rs（样式 / 文字样式 /
              文字提交）、mod.rs（命令名清单与共用辅助），现有 app_info
  ipc_bridge/ 浏览器联调桥：POST /ipc/:command + 静态 dist（开发与 e2e 用）
  lib.rs      装配层：开库、托管引擎状态、注册命令、解析启动参数
  error.rs store.rs bindings_export.rs
src/
  lib/ipc.ts            唯一的后端调用入口：桌面走 Tauri invoke，浏览器走联调桥
  lib/editorActions.ts  功能区 / 面板驱动编辑器的动作上下文（ribbon、panels 不 import editor）
  lib/documentColors.json   界面用的文档色板（填充 / 线条 / 文字色、快速样式）；ts/tsx 里不写色值
  lib/types/bindings/   ts-rs 生成物（不要手改）
  lib/designBaseline.test.ts   设计契约回归锁
  app-shell/ 标题栏、设置对话框、版本提示
  start/      首页
  ribbon/     功能区：自研 Tab / Group / 各档按钮 / Gallery / RibbonMenu 下拉浮层
  library/    符号库面板与库目录对话框
  panels/     右侧图标条与样式 / 指南面板
  editor/     编辑器视图：左栏、画布（标尺、色带、手势）、useEditorSession（会话 hook）、状态栏（页面标签）
  components/ui/        shadcn 风格基座组件
  components/icons/     自绘 SVG 图标与 Icon 组件
  i18n/       index.ts 初始化与语言切换；locales/{zh,en,zh-TW}.json 语言包；门禁测试
scripts/
  verify.mjs            门禁总入口
  architecture-check.mjs + lib/architecture-rules.mjs   模块依赖门禁（策略在根目录 architecture-policy.json）
  i18n-sync.mjs + lib/i18n-logic.mjs                   语言包同步；判定规则与测试同源
  ref/extract-reference.mjs                            参考提取
根目录另有 DESIGN.md（设计契约）与 knip.json（闲置代码检查）。
design/ref/             参考软件的截图、界面树、提取产物（仅本地，已 gitignore）
```

## 参考材料

`pnpm ref:extract --app "<参考软件的 .app 路径>"` 只读其安装包，把界面功能树、符号库分类与符号清单（名称、默认尺寸、连接点数）、主题色、默认设置导出到 `design/ref/extracted/`。做界面还原、定符号默认尺寸、调吸附参数时先查这里的实测值。

## 浏览器联调桥

`pnpm dev:webui`（先构建前端，再以 `--webui` 启动后端）在 `http://127.0.0.1:20178` 同时提供页面与 `POST /ipc/:command`，处理函数与桌面端相同。用途是不装桌面壳的调试，以及将来的 Playwright e2e；只监听本机，不是产品功能。

- 数据库：不带 `--db` 时用内存库，每次启动都是干净现场（e2e 要的就是可重复）；要跨重启保留数据就指定库文件：`cargo run -p edraw-mage -- --webui [port] --db <path>`。
- Playwright e2e 骨架已后置（后续再接），现阶段不要为它铺路；界面行为用 `vitest` + jsdom 的组件级测试覆盖。

## 开发验证规范（dev-verify，强制）

- **改了就要测**：任何功能开发 / bug 修复 / 重构，完成后必须跑对应定向验证；仅编译通过不算完成自测。
- **修 bug 必须带针对性回归测试**（不可单测的除外，需说明原因）。
- 验证结果必须真实跑过并在回复中报告，不允许只陈述「应该没问题」。

### 定向验证表

| 改动范围 | 必跑命令 |
|---|---|
| Rust（`src-tauri/src/**`） | `cargo check` + `cargo test --lib <相关模块>`，为新逻辑补测试 |
| Rust 数据库（`src-tauri/src/database/**`） | `cargo test --lib database`（内存库）；涉及落库 / 迁移的改动再带 `--db` 起一次联调桥，用 sqlite3 实查库文件 |
| Rust 类型契约（带 `#[ts(export)]`） | `pnpm bindings:gen` 并提交生成物 |
| 前端（`src/**` 的 ts/tsx） | `pnpm typecheck` |
| 前端有测试覆盖的模块 | `pnpm test:unit`（或 `vitest run <文件>` 定向） |
| 文案 | `pnpm i18n:sync` + `pnpm test:unit`（五道 i18n 门禁在单测里） |
| 样式 / 令牌 | `pnpm lint` + `pnpm test:unit`（`designBaseline` 回归锁） |
| 模块结构 / 依赖增减 | `pnpm architecture:check` + `pnpm knip` |

### 阶段收尾与提交前

- `pnpm verify` 一键全量：`cargo fmt --check`、`cargo clippy -D warnings`、`cargo test --lib`、`pnpm typecheck`、`pnpm lint`、`pnpm test:unit`、`pnpm architecture:check`、`pnpm knip`、绑定与 Rust 定义一一对应且已提交。全绿才能提交。
- 提交说明用中文，形如 `feat: …` / `fix: …` / `chore: …`；推送走 HTTPS（本机 SSH 对 GitHub 被拒）。

## 素材与版权

- 不把参考软件的符号 / 模板 / 图标 / 字体文件带进产品；`design/ref/` 仅作本地参考，不进仓库。
- 代码、注释、文案、文档、脚本与提交说明里都不写参考软件的具体名称，统一称「参考软件」；脚本用参数接收它的安装路径，不写死在代码里。
- 自绘符号 + 自有配色为主；可转换 drawio 开源符号库（Apache-2.0，不得用于 Atlassian 生态产品）。

## 界面与文案

- 设计契约在 `DESIGN.md`，回归锁是 `src/lib/designBaseline.test.ts`。改契约的顺序：先改 `DESIGN.md`，再改令牌 / 组件，最后改锁。
- 颜色、圆角、间距只走 `src/styles/index.css` 的 CSS 变量与 `tailwind.config.cjs` 映射，禁止任意值色值与任意值尺寸按钮；参考实测的尺寸登记到 `tailwind.config.cjs` 的 `shellSizes` 刻度，不在组件里写 `[Npx]`。图标色（`icon-*`）只用于 SVG 图形内容，不当界面配色——界面要新颜色就加语义令牌。
- 按钮只用 `Button` 的四个 size 档位（default / sm / lg / icon），不在调用处用行内高度覆盖。
- 文案走 i18n：`src/i18n/locales/zh.json` 是基准语言包（单一真源），`en.json` 与 `zh-TW.json` 由 `pnpm i18n:sync` 按基准结构补齐——新词条先写成 `[待翻译]:<zh 原文>` 占位，再人工翻译。禁止在组件里硬编码中文；新文案先入表再用 `t()`，动态键用模板前缀（`t(\`start.sub.${id}\`)`）。五道门禁（键覆盖、结构完整、无未引用词条、无硬编码中文、繁体用字）随 `pnpm test:unit` 运行，全部零基线。

<!-- gromang:project-memory:start -->
## gromang 项目记忆纪律

本项目检测到以下代码知识索引，按需取用（详细规则见各工具自己的块/技能）：
-（本机未检测到任何索引工具——本块由 gromang 记忆体系维护）
- 跨会话经验（偏好/约定）优先 memory_recall/memory_store（gromang 全局记忆）

### 本项目已沉淀记忆（最近 5 条，全量用 memory_recall 带 project 查）
- edraw-mage 里 `pnpm build` 是 tauri 桌面打包（很慢并产出 dmg），只重建前端用 `pnpm exec vite build`；联调桥按请求读 dist，前端改完不必重启，改了 Rust 才需要重启 `pnp…
- edraw-mage 引擎约定：非手势的文档修改一律经 commands::commit_change，撤销/重做/页面操作先调 abandon_gesture——放弃悬着的手势，防止迟到的 gesture_end 用开拖时的旧快照覆盖其间…
- edraw-mage 引擎的文本度量用 ttf-parser 0.25 直接读系统字体文件（本机缓存已有，能离线编译）：扫描 /System/Library/Fonts 等目录按 family 匹配，回退链微软雅黑→苹方→Hiragino→…
- edraw-mage 持久化统一走本地 SQLite（用户要求与 gromang 一致）：rusqlite 0.31 bundled，模块在 src-tauri/src/database/（mod.rs 开连接、schema.rs 表结构与…
- edraw-mage 的 i18n 对齐 gromang：三语 zh（基准，src/i18n/locales/zh.json 为单一真源）/ en / zh-TW，pnpm i18n:sync 按基准补结构并写 [待翻译] 占位，五道门禁（…

（受管块：gromang 自动维护，手改会被覆盖）
<!-- gromang:project-memory:end -->
