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
- **视口（缩放 / 平移）是前端状态**，随手势事件带给 Rust。原点、可平移范围与以指针为锚的缩放都在 `src/editor/layout.ts`（`pagePlacement` / `zoomedPan`）：页面在视口里居中，页外四周各留 `PAN_OVERSCROLL` 可滚；滚轮平移、Ctrl / Cmd + 滚轮在指针处缩放、空格或中键拖拽、滚动条拖动都只改同一份 `pan`。
- **连接点只有一个来源**（`engine/ports.rs`）：`PortRef::Index { index }` 是第 index 个固定端口——内置形状与没声明连接点的符号是四边中点（上、右、下、左），符号包里声明了连接点的符号是第 index 个声明点、端口数取声明数（`ports::port_count`），胶点、端点解析、出线方向都从同一张表取。周界投影（`PortRef::Auto`）是从元素中心朝另一端打到画出来的轮廓上；镜像与旋转都在解析里算好。按方向找端口（快速添加的「+」所在边）用 `ports::port_facing`：镜像过的元素第 i 个端口未必还在第 i 边，声明点的顺序也未必是上右下左，不要拿边的下标直接当端口下标。
- **直角折线绕开途中的图形**（`routing::route_around_boxes`）：两端所在元素的外接框照绕（出线方向与另一端相反时不再穿过自己的图形）；途中的障碍取其他图形 / 文字的呈现外接框，其中包含任一端点的框算背景（图形放在容器 / 大底板上）、不绕。只在两端包围盒周围 `CORRIDOR_REACH` 内取至多 `MAX_OBSTACLES` 个障碍，在「出线点 + 障碍各边」的稀疏网格上按「长度 + 拐弯代价」找路；标准净空挤不下（障碍紧贴端口）就逐级缩小净空再试，找不到退回普通肘形折线。带用户拐点时按段处理：头一段从起点所在的框沿出线方向出来、最后一段逆着终点端口的朝向进到终点所在的框（这两段照样绕开途中的障碍），中间的段是用户定的路。自动端口的位置与出线方向都朝着路线上的下一点（相邻拐点，没有就是另一端）。两头钉在同一个元素上的直角线走自环（`routing::self_loop`），不横穿元素。连接线标注放在路线的弧长中点（`routing::polyline_midpoint`），竖直段上放到线的右侧。
- **页面可以随内容长大**：页面的「自动扩展」开关（`Page.auto_expand`，落库）打开时，经 `commit_change` 的修改应用完就按内容外扩页面（四周留 `CONTENT_MARGIN`），折成一步整页变更与这次修改同入撤销栈；「适应到绘图」（`PageAction::FitToDrawing`）把页面缩到内容外接框。内容范围由 `ops::content_bounds` 算，随场景的 `content_bounds` 下发。
- **幻灯片演示不动文档**：`pages_render` 让 Rust 只读地渲染任意一页（`PagePreview`），演示与自定义放映只拿它来画，不切页、不进历史。
- **手势协议**：`gesture_begin / update / end` 三段式，外加 `gesture_cancel`（拖动中按 Esc：页面回到手势开始前的样子、不入撤销栈）。状态位由前端随手势带上来：`GestureBeginRequest.copy`（按住 Ctrl / Cmd 拖动 = 选中的原地留一份副本，拖的是副本）；`GesturePoint.shift`（移动锁主轴、缩放等比、旋转 15° 步进、框选加选）、`alt`（缩放以中心为锚：被拖的边 / 角跟住指针、对边镜像，尺寸变化是指针位移的两倍；其余手势临时不吸附）、`snap`（吸附开关，`false` 不吸）。拖拐点：`Bend { index: None }` 新增一个拐点（落在按下点到路线的最近点上，按弧长位置决定排在第几个），`Some(i)` 直接拖第 i 个拐点；拐点按「指针 − 抓取偏移」走，贴着线条起拖不跳；拐点被拖回线上（去掉它路线不变）就收掉。两头都钉在元素上的连接线不开拖动手势。按手柄缩放以选区框为基准（全部选中元素的呈现框，手柄就画在上面）：单个形状 / 文本沿自身的边伸缩，选了多个时整组缩放（`geom::resize::GroupScale`），连接线的自由端点与拐点跟着同一映射走，选区里有旋转过的元素就整组等比。框选不选把框整个包住的元素（容器 / 大底板）。点选时组里的成员等于整组；选区已经在这个组里时再点一个成员就只选它（二次点击进组）。非手势的修改一律经 `commands::commit_change`（撤销 / 重做、页面操作同样先调 `abandon_gesture`）——它会先放弃悬着的手势，迟到的收尾就不会拿旧快照盖掉其间的修改。不要绕开它直接改页面。
- **画布指针事件的两条经验**：按下时视口捕获了指针，随后的 click / dblclick 目标是视口本身，识别元素要靠按下时的目标；拾取与开手势要等引擎往返，松开可能先到，开完手势必须立刻收尾（`CanvasStage` 的 `beginAfterPick`）。画布交互改动后要起联调桥在真实浏览器里冒烟，jsdom 测不出这两类问题。
- **前端模块依赖走白名单**：`architecture-policy.json` 规定每个顶层模块能 import 谁（`pnpm architecture:check`，零基线）。`components` 是通用基座、不依赖业务模块；业务模块只向下依赖 `components` / `i18n` / `lib`。功能区与面板要驱动编辑器时，经 `lib/editorActions.ts` 的上下文拿动作（编辑器视图在顶层 Provide），不 import `editor`。新增顶层模块先在策略里声明，`editor` 需要组合 `ribbon` / `library` / `panels` 时才放开对应依赖。
- Node 脚本（`scripts/`）是开发工具链，不算引擎逻辑。
- **形状只有一个来源**：内置符号全在 `engine/shapes/`——`mod.rs` 的 `symbol_table!` 登记分类、默认尺寸、轮廓路径、细节线与文字区；轮廓一律是 SVG 路径（`path.rs` 负责解析 / 展平 / 镜像 / 缩放），命中判定、周界、连接点都从它推导。新增形状：先加表项，再 `pnpm i18n:sync` 补三语的 `shape.<id>`。外部符号包（`engine/stencil.rs`）是 drawio 符号库的转换产物：路径写在单位框里，装载时校验、按尺寸展开；轮廓可以由多个环组成（nonzero 填充），圆角矩形按实际尺寸算圆角，符号可以声明连接点。两者的几何入口是同一个 `Geometry`（内置 `ShapeKind` 或符号包符号，符号包符号连同它声明的连接点）：轮廓、细节线、文字区、命中、连接点一律经它取，不要按 `ShapeKind` 另开分支。镜像经 `Geometry::flipped` 得到的视图算（坐标是图形实际画出来的位置）：轮廓、细节线、文字区、命中、连接点都从视图取，不对称的符号翻转后它们才跟着翻到同一侧，不要自己拿 `flip_h` / `flip_v` 翻坐标。圆角半径按短边成比例（`Geometry::corner_radius`，画轮廓、命中、周界用同一个值）；等比符号塞进不等比的框时图形居中缩小，文字区与连接点的回退以视觉框（`Geometry::visual_box`）为准。
- **符号包在运行时装载**：启动时把符号包目录里的 `*.json` 登进进程级的 `StencilLibrary`（桌面端读应用数据目录下的 `stencils/`，联调桥用 `--stencils` 指定；坏包跳过并在日志里报出来）。符号是应用级素材、不是文档状态，文档里的图形只用 `包/符号` 引用它（`ShapeElement.stencil`）；包没装载时图形退回 `shape` 字段里的内置替身，内容不丢。符号目录在五个内置分类之后追加已装载的包：组标识 `pack/<包标识>`、组名是包名，符号标识 `包/符号`、名字取自包里（内置分类与符号的名字留空，界面按标识翻译）。插入与替换形状的入参都是 `shape` + `stencil` 两个字段（`lib/symbolNames.ts` 的 `splitSymbolId` 负责拆）。
- **内置模板是静态定义、现搭现用**：模板全在 `engine/templates/`——`registry.rs` 是目录（分类 → 子分类 → 模板），各分类文件用 `dsl.rs`（节点 / 连接线 / 文字 / 泳道 / 表格，外加纵向流程、横向流程、树形、泳道、中心辐射几套排布；`finish` 负责放大与居中）搭图。全部自绘：只用内置符号表与连接线，颜色只从内置主题取，文字是模板内容（中文，不走 i18n）；分类、子分类、模板的标识是界面翻译用的键（子分类标识全库唯一，界面按扁平的 `start.sub.<id>` 取名）。每个分类的第一项固定是「全部」：登记表里不写，搭目录时自动汇总（其余子分类的并集，去重、保持首次出现的顺序）；精选推荐是跨分类的集合，它的子分类引用各分类里已有的模板。`template_catalog` 用现有渲染器把每个模板的第一页画成 SVG 片段当缩略图（进程内只算一次）；`doc_new_from_template` 每次重新搭一份新文档（元素 / 页面 / 文档的 id 都是新发的），标题取请求里的 `title`，没给就用模板名。新增模板：在分类文件里写一个构造函数并登进 `registry.rs`（带中文名），`cargo test --lib templates` 会把版面查一遍（出界、重叠、压字、连接线穿图）；目录有增减就用 `EDRAW_TEMPLATE_CATALOG_EXPORT=<文件> cargo test --lib templates::tests::export` 导出词条表，照它补三语语言包。

## 目录

```
src-tauri/src/
  engine/     纯 Rust 引擎：model（文档模型）、geom/（几何·命中·手柄·缩放）、ops + history
              （可逆变更集与撤销栈）、text/（换行与字体度量）、ports（连接点）、routing（布线，含绕障）、
              snap（吸附）、shapes/（内置符号表 + 路径解析 + Geometry）、stencil（外部符号包：校验、展开、
              进程级符号库）、templates/（内置模板：dsl、registry 与各分类）、theme（主题），render（渲染项
              与 SVG）、dto（命令契约）
  database/   本地 SQLite：mod.rs 打开连接；schema.rs 表结构与版本；dao/ 按表的读写
  commands/   Tauri 命令（薄封装）：doc.rs（文档 / 场景 / 撤销重做 / 草稿恢复 / 页面预览）、edit.rs（选中 /
              删除 / 手势 / 文字插入 / 胶点）、arrange.rs（全选 / 排列 / 替换形状 / 剪贴板 / 页面（自动扩展、
              适应到绘图）/ 连接线插入）、style.rs（样式 / 文字样式（含上标下标、高光）/ 文字提交 / 格式刷）、
              theme.rs（主题目录 / 套用 / 字体）、symbols.rs（符号目录 / 导入符号包）、templates.rs（内置模板
              目录 / 从模板新建）、mod.rs（命令名清单与共用辅助），现有 app_info
  ipc_bridge/ 浏览器联调桥：POST /ipc/:command + 静态 dist（开发与 e2e 用）
  lib.rs      装配层：开库、装载符号包、托管引擎状态、注册命令、解析启动参数（--webui / --stencils / --check-stencils）
  error.rs store.rs bindings_export.rs
src/
  lib/ipc.ts            唯一的后端调用入口：桌面走 Tauri invoke，浏览器走联调桥
  lib/editorActions.ts  功能区 / 面板驱动编辑器的动作上下文（ribbon、panels 不 import editor）
  lib/symbolNames.ts    符号标识 → 插入 / 替换入参；符号与分类的显示名
  lib/documentColors.json   界面用的文档色板（填充 / 线条 / 文字色、文字高光、阴影、快速样式）；ts/tsx 里不写色值
  lib/pageSizes.ts      页面纸型与方向
  lib/shadowPresets.ts  阴影预设
  lib/types/bindings/   ts-rs 生成物（不要手改）
  lib/designBaseline.test.ts   设计契约回归锁
  app-shell/ 标题栏、设置对话框、版本提示
  start/      首页
  ribbon/     功能区：自研 Tab / Group / 各档按钮 / Gallery / RibbonMenu 下拉浮层、符号选择器
  library/    符号库面板与库目录对话框
  panels/     右侧图标条与样式 / 页面 / 主题 / 指南面板
  editor/     编辑器视图：左栏、画布（标尺、色带、手势、页面边距 / 分页符、滚动条与平移）、
              useEditorSession（会话 hook）、状态栏（页面标签）、Slideshow（幻灯片演示 / 自定义放映）
  components/ui/        shadcn 风格基座组件
  components/icons/     自绘 SVG 图标与 Icon 组件
  components/            SymbolThumb（符号缩略图）、ThemePreview、ShadowChoices
  i18n/       index.ts 初始化与语言切换；locales/{zh,en,zh-TW}.json 语言包；门禁测试
scripts/
  verify.mjs            门禁总入口
  architecture-check.mjs + lib/architecture-rules.mjs   模块依赖门禁（策略在根目录 architecture-policy.json）
  i18n-sync.mjs + lib/i18n-logic.mjs                   语言包同步；判定规则与测试同源
  convert-drawio-stencils.mjs + lib/stencil-pack.mjs   drawio 符号库 → 符号包（解码、取几何、单位框路径）
  ref/extract-reference.mjs                            参考提取
根目录另有 DESIGN.md（设计契约）与 knip.json（闲置代码检查）。
design/ref/             参考软件的截图、界面树、提取产物（仅本地，已 gitignore）
design/stencils/        drawio 转换出的符号包（仅本地，已 gitignore；见「符号库与 drawio 转换」）
```

## 参考材料

`pnpm ref:extract --app "<参考软件的 .app 路径>"` 只读其安装包，把界面功能树、符号库分类与符号清单（名称、默认尺寸、连接点数）、主题色、默认设置导出到 `design/ref/extracted/`。做界面还原、定符号默认尺寸、调吸附参数时先查这里的实测值。

## 符号库与 drawio 转换

- 内置符号全部自绘，共 77 种、五个分类（基本形状 / 箭头 / 流程图 / 标注 / 标题栏与容器），登记在 `engine/shapes/mod.rs`；符号库面板、功能区「形状 / 替换形状」菜单、缩略图都读引擎的符号目录（`symbol_catalog` 命令）。
- drawio 的内置符号库可以转成本产品的符号包：

  ```sh
  pnpm stencils:convert --input "<drawio 目录>/js/stencils.min.js" --out design/stencils [--only flowchart]
  cargo run -p edraw-mage -- --check-stencils design/stencils/flowchart.json
  ```

  - 输入是 drawio 发布包里的 `js/stencils.min.js`：一个自解压档案（base64 → 原始 deflate → 差分编码的 XML 树），不是明文 XML；解码逻辑在 `scripts/lib/stencil-pack.mjs`。路径一律走参数，不写死。
  - 转换只取几何：轮廓、细节线、默认尺寸、是否等比、连接点声明。文字、图片、颜色不取——配色由本产品的主题决定。带倾角的圆弧在转换时展平成折线，所以包里的圆弧都不带倾角，宽高分别缩放不会歪。
  - 包格式是版本 2（`schema: 2`）：装载器只认这一版，版本不符会把读到的与引擎认的版本号一起报出来，旧包用转换脚本重转即可。
    - 轮廓是「主落笔」的全部段：一个符号的轮廓常由同一次落笔里的多个闭合环组成，环绕方向原样保留，填充规则写在符号的 `fill` 里（`nonzero`：与外环反向的嵌套环是孔、同向的环叠在一起是并集）。与轮廓不相交的其它填充落笔也并入轮廓（整体一个填充色），嵌在轮廓里或与轮廓交叠的留在细节线。细节线按段保留、只描边，开放的段不闭合。
    - 圆角矩形写成 `R x y w h arcsize` 图元：框是单位框坐标，圆角在展开时按实际尺寸算（半径 = 短边 × arcsize%，与内置圆角矩形走同一个函数），宽高分别缩放后圆角还是圆的。
    - `<connections>` 转成符号的 `connections`（单位框比例坐标、周界投影标记、名称；`dx` / `dy` 是不随元素大小缩放的绝对偏移，为 0 不写）。声明的连接点随符号走：`Geometry::of` 把它们带在几何上，`declared_port_points(w, h)` 取换算到元素坐标的点。
    - 源符号没写 `w` / `h` 按 100×100 算；`include-shape`（只认同一个符号集里的引用）、`rounded="1"` 折线、`close` 之后不接 `move` 的续画都按源实现的规则求值（内置符号库里前两种没有实例）。
  - `--check-stencils` 用引擎自己的装载器（`engine/stencil.rs`）校验格式版本、标识唯一、默认尺寸与路径合法性，并把每个符号按默认尺寸展开一遍。转换脚本改了格式就同步改装载器与 `SCHEMA_VERSION`。
- 转换产物沿用 drawio 的许可：Apache-2.0，且不得用于 Atlassian 生态——这条说明随包写进 `source.license` / `source.notice`，分发时不要删。产物默认放 `design/stencils/`，不随仓库提交；哪些包随产品分发，另行决定。
- 运行时装载已接通（见「架构边界」的「符号包在运行时装载」）：桌面端启动时读应用数据目录下的 `stencils/*.json`，目录不存在就什么都不装；联调桥 `pnpm dev:webui` 默认带 `--stencils design/stencils`。符号库面板按「加入了的分类」显示，目录里新出现的包默认加入（面板记的是「加入了的」和「见过的」两份列表，只有用户移出去的才一直藏着）。文档里引用了没装载的符号时，图形照内置替身画、内容不丢。
- 导入符号包（`stencil_import`，入参 `StencilImportRequest { json }`）：面板的「导入符号」选一个符号包文件，内容原样交给引擎——校验 → 存进 `EngineState.stencils_dir`（文件名是包标识 `<id>.json`，先写临时文件再改名，写一半失败不会留下坏包）→ 登进全局库；同标识的包替换。先落盘再登记，任何一步失败都不留痕迹，原因随 `invalid_input` / `io` 回给界面。没配目录（联调桥不带 `--stencils`）时只在本次运行有效，返回 `persisted: false`。它只认本产品的符号包 JSON，不认其他软件的格式。

## 浏览器联调桥

`pnpm dev:webui`（先构建前端，再以 `--webui --stencils design/stencils` 启动后端）在 `http://127.0.0.1:20178` 同时提供页面与 `POST /ipc/:command`，处理函数与桌面端相同。用途是不装桌面壳的调试，以及将来的 Playwright e2e；只监听本机，不是产品功能。

- 数据库：不带 `--db` 时用内存库，每次启动都是干净现场（e2e 要的就是可重复）；要跨重启保留数据就指定库文件：`cargo run -p edraw-mage -- --webui [port] --stencils design/stencils --db <path>`。
- 前端改完只要 `pnpm exec vite build`（联调桥按请求读 `dist/`，再刷新页面）；改了 Rust 才要重启联调桥。`pnpm build` 是桌面打包，不要拿它重建前端。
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
| 符号包 / 转换脚本 | `pnpm exec vitest run scripts/lib/stencil-pack.test.mjs` + `cargo test --lib stencil`；转出来的包用 `--check-stencils` 过一遍；动了装载或渲染再起联调桥（带 `--stencils`）在真实浏览器里走一遍插入 / 点选 / 替换 / 撤销 |
| 画布交互 / 视口 / 手势 | 起联调桥在真实浏览器里冒烟（jsdom 没有布局、也测不出指针捕获与「松开先到」）；符号引用这类要落库的内容，再带 `--db` 重启一次确认能恢复 |

### 阶段收尾与提交前

- `pnpm verify` 一键全量：`cargo fmt --check`、`cargo clippy -D warnings`、`cargo test --lib`、`pnpm typecheck`、`pnpm lint`、`pnpm test:unit`、`pnpm architecture:check`、`pnpm knip`、绑定与 Rust 定义一一对应且已提交。全绿才能提交。
- 提交说明用中文，形如 `feat: …` / `fix: …` / `chore: …`；推送走 HTTPS（本机 SSH 对 GitHub 被拒）。

## 素材与版权

- 不把参考软件的符号 / 模板 / 图标 / 字体文件带进产品；`design/ref/` 仅作本地参考，不进仓库。
- 代码、注释、文案、文档、脚本与提交说明里都不写参考软件的具体名称，统一称「参考软件」；脚本用参数接收它的安装路径，不写死在代码里。
- 自绘符号 + 自有配色为主；可转换 drawio 开源符号库（Apache-2.0，不得用于 Atlassian 生态产品），做法与许可见「符号库与 drawio 转换」。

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
- edraw-mage 对照参考实现做审计时的导航：/Users/chenxing/Documents/work/edraw/drawio 是新版 mxgraph 命名空间包——单元素缩放/旋转在 mxgraph/src/handler/mx…
- edraw-mage 的对照审计参考实现在 /Users/chenxing/Documents/work/edraw/（excalidraw、drawio、drawnix、next-ai-draw-io）：drawio 的撤销 / 重做实现…
- edraw-mage 直角连接线避障（`routing::route_around_boxes`，只在没有用户拐点时启用）：两端所在元素的外接框照绕（出线方向与另一端相反时不再穿过自己的图形），途中障碍取其他图形 / 文字的呈现外接框、包含…
- edraw-mage 视口平移与页面长大的约定：平移是前端状态（CanvasStage 的 pan），页面在视口里居中、页外四周各留 PAN_OVERSCROLL 可滚，`pagePlacement` 算原点、`zoomedPan` 以指针…
- edraw-mage 在真实浏览器里冒烟的工具经验（内置浏览器 + node_repl）：每次 js 调用都是新内核，先 bootstrap 再按 id `tabs.get`；内置浏览器不支持系统文件选择框，选文件用 DataTransfe…

（受管块：gromang 自动维护，手改会被覆盖）
<!-- gromang:project-memory:end -->
