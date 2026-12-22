# 画布分层与交互协议

桌面使用 Tauri 2。macOS 与 Windows 新配置默认启用原生 GPU。WebUI 保留作本地预览与自动化测试，默认 SVG，依赖本机 Rust 联调桥。已有用户的选择以本地偏好为准。编辑器底部可切换「SVG」和「原生 GPU（实验性）」。桌面正常启动无需运行 HTTP 服务。

```text
React + TypeScript   Ribbon、菜单、面板、模板、本地 AI
  ├─ CanvasStage     视口、输入捕获、手柄、文字编辑和浮层
  ├─ SceneSurface    SVG / 离屏 Canvas / 桌面窗口合成
  └─ useEditorSession、lib/ipc、ts-rs
          │ Tauri IPC 或本地联调桥
     commands、EngineState
       ├─ engine     文档、历史、几何、布局、布线、吸附、排版、场景树
       ├─ database   SQLite 文档、页面、差量、资源、偏好
       └─ canvas     Vello → wgpu 纹理
                        ├─ macOS 窗口表面 → Metal
                        ├─ Windows → DX12 → DirectComposition
                        └─ 离屏读回 → RGBA 二进制响应
```

命令层协调内存文档和数据库。引擎与数据库均不依赖 Tauri。桌面和预览共用命令处理函数，AI 应用结果也走编辑命令。`src/rendering` 独立于编辑器、工具栏与属性面板。打印、演示和缩略图沿用 SVG，不受编辑视口裁剪影响。

## 九项实现和边界

| 工作 | 实现位置 | 生效范围 |
| --- | --- | --- |
| 1. 常驻场景与空间索引 | `engine/scene.rs` 的 SceneGraph | 当前页保留渲染顺序、id 索引、绘制及内容包围盒树。增量帧更新叶与祖先，全量快照重建树 |
| 2. 统一命中与裁剪 | `commands/edit.rs`、`commands/canvas.rs` | 原生模式由 Rust 查询候选并按层序精确命中，支持只读 scene_hit。SVG 模式仍可用 DOM 识别目标，选区由引擎计算 |
| 3. 矢量编码与缓存 | `canvas/mod.rs`、`canvas/vector.rs` | 直接构建 Vello 场景，复用可见图元、字形、图片和输出纹理。轮廓仍传递路径字符串，缓存未命中时解析 d 段 |
| 4. 桌面原生画布 | `canvas/metal.rs`、`canvas/composition.rs` | 宿主主线程管理 Metal 层或 Windows 合成树。WebView 处理输入，画布按视口和像素密度定位 |
| 5. GPU 直接呈现 | `canvas/present.rs` | wgpu 在显卡内将纹理复制到窗口表面并 present。直呈成功返回空响应，无 CPU 像素读回。WebUI 的 GPU 模式需读回 |
| 6. 手势与选区 | `CanvasStage.tsx`、`SceneSurface.tsx`、`canvas/vector.rs` | GPU 可在手势中绘制内容、选框与矩形框选，无普通图形命中 DOM。指针捕获、手柄、胶点、角标、文字输入及浮层仍在 WebView |
| 7. 内容与特效 | `canvas/vector.rs` | 使用 Rust 字体度量和字形轮廓、资源解码、渐变、图案与阴影。部分图块和阴影蒙版在 CPU 上生成，再由 GPU 合成 |
| 8. SQLite 增量写入与配置 | `engine/history.rs`、`database/dao`、`src/preferences` | 固定位置的小范围改动按图元写，结构变化按页或整份保存。偏好启动时从库读取，串行写入 |
| 9. 大图验证 | `commands/canvas_scale.rs`、`scripts/smoke/render-performance.mjs` | 覆盖 1 万和 10 万带字矩形、三千条避障线和 240 个带特效的图形。各平台性能需分别测量 |

上表 Rust 文件均相对于 `src-tauri/src/`。两种桌面遇到背景图片、页面装饰或背景淡化时使用离屏路径。单边超过 4096 物理像素、面积超过 8,388,608 像素、设备不可用或绘制失败时回到 SVG。编码超过 256 项后检查 3 秒预算，设备初始化、取图元、渲染和传输另计。Windows 直呈请求失败后，该画布改用离屏 GPU，再失败时保留 SVG。Linux 仍走离屏或 SVG。

## 从打开文档到一次撤销

1. 打开或切换文档取得完整逻辑场景。页面 JSON 达 8 MiB 后尝试分段解码，最多 6 个工作线程，分段失败退回整体解析。doc_open 和 doc_restore 请求 compact 时，至少 1,000 项的场景按样式样本和实例传输，最近 16 份样本按字段比较。前端按原顺序展开，未请求压缩的调用者沿用原协议。点击正处在启动恢复中的同一文档会复用读取。当前页超过 200 个渲染项且没有手势时保留 scene_key。初次建场、首次 IPC 和客户端内存仍随全页规模增长。
2. GPU 请求通过 indexed 和视口变换让 Rust 选择可见项。SVG 按引擎下发的 paint_bounds 过滤，保留编辑中和交互中的图元。同一视口内的小批量更新复用可见集合。超过 200 项时，按绘制顺序每 64 项缓存一组引擎绘制范围。平移时跳过整组不可见的元素，移动时只重建受影响的组。旧项缺少范围时逐项检查。长连线或乱序排布使每组都跨过视口时仍可能退化为全页扫描。
3. 鼠标按下先捕获指针。GPU 下等待引擎命中时暂存最新移动和提前到达的松开。拾取、移动、缩放、旋转与框选等可用 scene_interaction，结构改变时按需使用完整命令。
4. gesture_frame 通过手势标识隔离迟到的更新。绘制最多一个请求在途，后续保留最新请求。同一次拖动且视口不变时可先显示完成的离屏帧。切页、更换手势、松手或视口改变后丢弃过期读回。
5. 无分组、锁定、连线、图层等依赖的大页可从兄弟子树合并静止范围，按行列查询吸附参照。含至少 200 个图元和 64 条连线的页面，单项平移可复用静止障碍索引，更新关联边、经过旧位置或新位置的避障线路和受影响的跳线。跳线的受影响集合超过 128 条、可见性改变或存在任务及编号依赖等情况回到通用路径。手势过程中不逐帧落库，取消时恢复起手状态。
6. 松手回传变动项、历史摘要与新场景键。满足条件的单个独立图元平移可以增量撤销和重做，其他类型保留通用命令。页内超过 200 个元素、一次最多 256 个原位置替换且没有图片资源替换时，可按原下标写入 page_edits。重开时把差量叠加到页面，整页保存时合并差量。旧程序无法读取该表，避免用旧程序编辑已有差量的新库。
7. view_preferences 保存界面偏好。启动仅迁移白名单内的旧键，以库内现值优先。迁移写入成功后再清理迁入的旧值，读取失败时只保留会话缓存。预览和桌面若使用不同数据库，各自保存配置。

## 选中态与参考证据

原生客户端的 IDEF 节点及流程图截图提供了控件形状和距离。Qt 语言资源包含 Drill、Stop Drill、Toggle、Stop Toggle 四项，另有悬浮添加图形提示。可定位的 Vue 源码映射属于嵌入页面，未发现主画布选择器的完整实现。下列分支规则是本项目按有向连线作出的实现选择。

- 普通选框的 8 px 方块中心在虚线上，描边 1 px。屏幕边长不足 24 px 时省略该边中点。旋转箭头距上边中点 25 px。控件距离不随缩放变大。
- 单选矩形四个空心圆距边 12 px。控件按真实端口顺序排列，圆点位置只供显示。按下后用原端口序号拉线，落点仍由 Rust 解析。悬停快速添加箭头距边 40 px，使用与图形相同的局部变换。
- 对单选、未成组且未锁定的有向连接形状，按入线和出线分别显示上、下收展控件。选中控件经 `ArrangeAction::SetBranchFold` 写入根节点方向，撤销和重开可恢复。共享汇合点仍有其他分支使用时保留。引擎重建隐藏集合，不把临时可见性写进文件。
- 专用图种、无连线图形、组内子选择、受保护图形和复杂回环的表现仍需逐类与实机对照。当前做法没有把两枚三角强加给所有元素。

### 原生模块的可核实调用

在本机安装包中，地图页面的源码映射能定位到 `src/App.vue` 的搜索与插入。主画布的依据来自 `libObjectModule.dylib` 的 arm64 符号和调用指令。它们只能确认部分调用关系，无法据此恢复完整源代码、缓存策略或性能参数。

| 观察到的调用 | 本项目的实现选择 |
| --- | --- |
| `EDDocument::loadStructureFrom` 调用页面结构构建与插入，`EDPage::onBuildChild` 调用 `parseConnects` | 文档读取、场景生成、跨进程传输分开测量，保留 SQLite 存储格式 |
| `EDItem::dragUpEvent` 与 `lastMoveEvent` 的调用点均先出现 `updateAutoConPoint2`，再出现 `EDRouter::GenOrthogonalPoints`。另有 `EDSelectTool::processHandler` 调用 `spawnFixedRoutePoints` | 模板自动线在落位后选端口，再按端口法线布线。手工指定端口和手动折点优先。调用顺序不能确定选边的精确权重 |
| `EDRouter::GenRightAngleRoutePoints2` 调用 `GenerateStaticOrthogonalVisGraph`、`AStarPath` 和按 id 取对象。构图涉及避障框与隐藏图层 | Rust 共享端点与障碍索引，在稀疏网格上用曼哈顿下界搜索 |
| `EDPage::spawnJumps` 读取线路点，调用矩形求交与 `canAddJump` | 先分格筛选，再精确求交，保留跳线归属 |
| `EDSelectTool::updateMoveDirtyRect` 调用 `EDTool::updateToolRect`，`EDImage::updateEffectCache` 调用 `ImageUtil::applyImageEffect` | 跟踪拖动沿途涉及的连线。阴影按局部轮廓、变换与样式缓存，复用表限 128 项和 32 MiB，独立图案表限 64 项。可见场景自身仍会持有引用 |

### 流程图连接点

`engine/flow_routing.rs` 以端口表解析当前点和模板偏好。候选路线复用普通直角线的障碍索引与寻路器。默认端口能直连时保留，其余路线分别按短线优先和长线优先分配，选择重叠、交叉、折点及总长度代价较低的方案。移动、缩放和旋转收尾时才比较候选，端口变化与节点几何记为同一历史步骤。达到 200 个图元时仅为移动节点的关联自动线重选端口，保留共享节点的相邻线路作为参照。其它直角线继续按原有障碍索引避开移动后的图形。

同侧有多条自动线竞争时，先为手动端口和已有固定线保留位置，再比较中点与沿实际轮廓错开的候选。`PortRef::Flow.lane` 是可省略的偏移方向，旧文档按中点处理。选边和错开都属于图形移动的同一笔历史。当前订单样本由 7 个折点和 1 处交叉降至 6 个折点、无交叉。参考客户端的代价权重没有公开，此处只比较可重现的路径结果。

大页拖动区分单层可索引和元素互不依赖两种条件。满足单层条件但带连接线的页也能按下标获取选区与层序，仍计算连接依赖。跳线按旧路径和新路径相交的邻居扩展，超过 128 项回退整页。其余情况复用邻居查询时已算出的路线，保留原层序判定跨线归属。用 `local_route_updates_match_full_repaint` 对比每项、内容范围、层序能力与自定义端口。

## 参考仓库与取舍

| 本地仓库与入口 | 项目中的落点 |
| --- | --- |
| drawio，`src/main/webapp/mxgraph/src/view/mxGraphView.js` 的 invalidate、validateCellState | 受影响图元集合包含关联边。布线与形状计算保留在 Rust |
| drawio，`src/main/webapp/mxgraph/src/view/mxEdgeStyle.js` 的端口方向约束 | 区分固定端口和可调整端口，实际连接点与方向仍取 Rust 端口表 |
| excalidraw，`packages/excalidraw/scene/Renderer.ts` 的可见集和交互偏移 | 视口过滤、拖动保留、内容和交互分层 |
| drawnix，`packages/react-board/src/board.tsx` 与 `wrapper.tsx` | 视口和事件归编辑宿主，绘制后端不调度工具栏 |
| next-ai-draw-io，`components/canvas/canvas-stage.tsx` 及 `lib/drawio/editor-bridge.ts` | 宿主和画布之间有明确接口，应用通过生成的 IPC 契约交换场景 |
| gromang，`src/App.tsx`、`src/components/ui/dialog.tsx` 和 Windows 打包设置 | 主窗口采用其显式指定的黄、绿、红顺序。窗口控件留在左侧，标题栏其余空白区域允许拖动。MSVC x64 主线程栈预留 32 MiB |

## 实测与复现

Apple M4，Metal。引擎专项使用调试构建。打开测试使用规则排列的带中文文字矩形。以下为单次运行观察值，不构成帧率保证。

### Rust 引擎和离屏 GPU

使用内存 SQLite，1280 × 800 物理像素。静态命中取 1,000 次平均，视口查询取 100 次平均。带吸附拖动采集 15 帧，P95 按向上取整取第 15 个值。引擎更新和离屏绘制分别计时，后者包含资源准备和像素读回。重开只算数据库加载。

| 图元 | 可见 | 建场 | 只读命中 | 视口查询 | 手势 P50 / P95 | 离屏 P50 | 收尾含保存 | 重开 |
| ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 10,000 | 81 | 336 ms | 1.66 µs | 86.33 µs | 3.09 / 3.49 ms | 4.32 ms | 3.66 ms | 226 ms |
| 100,000 | 54 | 2.07 s | 1.45 µs | 51.23 µs | 4.19 / 4.46 ms | 3.92 ms | 7.44 ms | 623 ms |

前一版 10 万图元建场约 9.09 秒，重开约 2.14 秒。四个硬件专项串行运行，字体与 GPU 已预热。

### 高密度连线与特效

1,500 组，每组四个固定端口节点、一个障碍物和两条交叉的直角线。合计 10,500 图元。先关跳线，再开弧形跳线，第二次会复用预热资源。240 个混合特效图形交替使用渐变、图案以及外、内、透视阴影，先用一个图形预热设备。特效计时包含离屏读回。

| 专项 | 优化前 | 复测 |
| --- | ---: | ---: |
| 3,000 条直角避障线建场 | 10.95 s | 368 ms |
| 同一页开启弧形跳线 | 10.73 s | 190 ms |
| 特效整组首次绘制 | 1,468 ms | 18.65 ms |
| 同组原位重绘 | 21.74 ms | 8.93 ms |
| 整组平移 | 1,483 ms | 6.23 ms |

带吸附移动单个障碍，12 次引擎更新中位数 15.70 ms，每次至多返回 5 项。另有小样本逐帧与整页重算对照，包含移出障碍、取消和撤销。全页连线密集相交、每项阴影各不相同的场景仍可能失去复用收益。

### Chrome 与发布版 WebUI

Chrome 1440 × 900，临时 SQLite 文件，本地 HTTP。从页面导航开始计时，启动恢复和标签点击会重叠，统一记录到 SVG 总览可见为止。再切至 100% 和 GPU，检查普通图元 DOM 为零，并用鼠标拖动后撤销核对原位像素。移动首帧含三步输入和两次动画帧等待。

| 构建与图元 | 启动到总览 | 恢复响应字节 | 总览 / 100% 挂载 | 切换 GPU | 点选 | 移动首帧 | 松手 | 撤销 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 原调试版 100,000 | 18,946 ms | 140,021,462 | 9,120 / 96 | 867 ms | 66 ms | 216 ms | 39 ms | 44 ms |
| 新调试版 100,000 | 4,441 ms | 17,433,799 | 9,120 / 96 | 863 ms | 66 ms | 99 ms | 38 ms | 50 ms |
| 发布版 100,000 | 1,734 ms | 17,433,799 | 9,120 / 96 | 359 ms | 66 ms | 83 ms | 37 ms | 49 ms |
| 发布版 10,000 | 632 ms | 1,742,488 | 8,000 / 108 | 354 ms | 50 ms | 83 ms | 37 ms | 32 ms |

同为调试构建，10 万样本总览等待减少约 77%，响应减少约 87.5%。发布版另一次为 1,861 ms。样本含大量重复样式，首次建场和客户端展开仍随图元总数增长。1 万样本带吸附的单项更新响应 2,648 字节，12 次往返中位数 0.34 ms。

macOS 桌面用调试窗口、内存库和流程模板实测，确认文字、连线、选框与控件对齐，日志记录 1394 × 1292 直接呈现且无读回。Chrome 另测 1024 × 600 离屏输出，每次 2,457,600 字节，冷启动 454 ms、预热后中位数 6.7 ms，并验证服务报错回退。浏览器数据不能用于推算窗口直呈帧率。复杂文字、专用图种、输入法和其他系统仍需实机验证。

### 复现命令

```sh
pnpm verify
pnpm build:renderer
cargo build --locked
node scripts/smoke/preferences.mjs
node scripts/smoke/selection-controls.mjs

# 需要硬件 GPU 和足够的内存，单独运行
cargo test --lib --locked -- --ignored --nocapture --test-threads=1
node scripts/smoke/window-controls.mjs
node scripts/smoke/native-canvas.mjs
EM_NATIVE=1 EM_GRID=100 EM_SNAP=1 node scripts/smoke/render-performance.mjs
EM_NATIVE=1 EM_LARGE=1 node scripts/smoke/render-performance.mjs
cargo build --release --locked
EM_BIN=target/release/edraw-mage EM_NATIVE=1 EM_LARGE=1 node scripts/smoke/render-performance.mjs
```

浏览器脚本使用本机 Chrome，创建临时库并在结束时关闭联调桥。桌面手工验证可用 `EDRAW_DESKTOP_SMOKE=1 pnpm dev` 启动调试环境，打开「画布验证」标签并检查选中、拖动和窗口缩放。

## Windows x64 交付和验收

- Windows 10 / 11 需要 WebView2 Runtime。便携包解压后让 `edraw-mage.exe` 和 `WebView2Loader.dll` 位于同一目录，运行前者。数据库仍存放在系统应用数据目录。
- Windows 构建机安装 Visual Studio C++ 桌面工具、Windows SDK、Rust、Node 和 pnpm 后，在仓库根目录用 PowerShell 执行 `./scripts/build-windows.ps1`。脚本使用 MSVC x64 和锁定依赖，生成目录为 `target/x86_64-pc-windows-msvc/release/bundle/nsis/`。工作流 `.github/workflows/windows.yml` 同时运行测试并收集安装包。
- macOS 已完成 MinGW x64 发布版交叉构建、Windows 全目标 Clippy 和 PE 导入表检查。Chromium 使用模拟窗口事件验过左侧三灯的尺寸、间距、颜色、组悬停和四种动作。Windows 真机的 WebView2 透明合成、拖窗、100% 与 150% 之间跨屏缩放、最大化还原、休眠恢复、输入法和 NSIS 安装卸载仍待验证。便携包未签名。
- 直呈时合成目标挂在 WebView2 子窗口下方。UI 线程按物理像素定位，wgpu 选取与表面兼容的设备，提交交换链后再提交合成树。首帧成功前保留 SVG，背景图、页面装饰和淡化场景沿用离屏路径。Windows 上成功时可观察到 `data-present="dcomp"`，macOS 为 `metal`。

在装有 MinGW-w64 的 macOS 上生成便携包可运行以下命令。

```sh
pnpm install --frozen-lockfile
pnpm build:renderer
rustup target add x86_64-pc-windows-gnu
export CARGO_TARGET_X86_64_PC_WINDOWS_GNU_LINKER=x86_64-w64-mingw32-gcc
export CC_x86_64_pc_windows_gnu=x86_64-w64-mingw32-gcc
export AR_x86_64_pc_windows_gnu=x86_64-w64-mingw32-ar
export RC_x86_64_pc_windows_gnu=x86_64-w64-mingw32-windres
cargo clippy --target x86_64-pc-windows-gnu --all-targets --locked -- -D warnings
cargo build --release --locked --target x86_64-pc-windows-gnu --features custom-protocol
bash scripts/package-windows-gnu.sh
```

### 可选性能验收

运行 `EM_VERIFY_PERF=1 pnpm verify` 会在常规检查后构建发布版与前端，用独立临时库和 Chrome 检查 100 列 × 50 行的文本图形。需要本机 Chrome 和 python3。默认使用 SVG，在 100% 下平移、拾取、拖动和撤销；随后单独测量本地 HTTP 请求到 JSON 解析完成的时间。全量 5000 项限 500 ms，开启吸附的增量帧预热 2 次，后 12 次中位数限 16 ms，末帧只含 1 项且小于 50 KB。该上限用于发现回归，不代表显示器帧率。基础校验仍可在没有浏览器的机器上运行。

### 悬停与拖动的复测（第 204–205 批）

选择工具停在图形上 180 ms，WebView 发起一次 `hover_guides`。引擎从当前页空间树沿水平、竖直范围访问候选节点，比较旋转后的外接框。每个方向取距离最近的同中线或同侧边图形，最多返回四对端点。连接线、被隐藏的图形、重叠图形和页外旧选择不参与。脚本用 96 × 48 pt 的矩形，横纵节距为 144、90 pt，分别断言线段长 48、42 pt。滚动后旧提示应消失。手势开始后使用手势返回的参考线，Alt 暂停吸附，Shift 锁轴。浏览器用 `node scripts/smoke/canvas-interaction.mjs` 复测，设置 `EM_NATIVE=1` 可切换到 GPU。

在同一台 Mac 上，发布版联调桥与 Chrome 的一组样本如下。悬停列单独采样 11 次，从请求发出到解析返回 JSON，排除停留计时。十万图元使用 SVG 总览，缩放至 100% 后切到原生 GPU，切换另耗 383 ms。双列对照截图可用 `EM_SHOTS` 指定已存在的输出目录生成。

| 图元与交互模式 | 启动至总览 | 悬停查询中位数 | 拾取 | 开始拖动至首帧 | 撤销 |
|---|---:|---:|---:|---:|---:|
| 5,000 SVG | 630 ms | 0.99 ms | 50 ms | 83 ms | 33 ms |
| 100,000 原生 GPU | 1,960 ms | 1.03 ms | 64 ms | 100 ms | 49 ms |

第 193 批原先将 5000 图元的耗时断言放在大图提前返回路径里，旧结果只能说明完成了采样。第 205 批改为采样后校验原始数值。用 `scripts/performanceLimits.test.mjs` 覆盖阈值本身、略微超限、无效样本和未开启吸附，避免显示值四舍五入掩盖超限。

### 第 211 批复测

本机 Apple M4，发布版联调桥与 Chrome，使用临时库。从启动到十万带字矩形总览 1,483 ms，切换 GPU 362 ms，悬停命令中位数 0.76 ms，单次拾取 67 ms，拖动首帧 100 ms，撤销 60 ms。总览挂载 9,120 项，放大后 96 项。5,000 图元开启吸附时全场景往返 63 ms，增量帧中位数 0.28 ms，单项 2,648 字节。均为单次运行样本。

独立 Rust 调试测试通过 4 项。3,000 条连线在无跳线和圆弧跳线场景分别为 317 ms 和 180 ms，12 帧连线拖动中位数 18.51 ms，最多更新 5 项。240 项特效热帧 7.11 ms，移动后 6.68 ms。两种连线场景的测试顺序及缓存状态不同，不能从单次读数推断跳线加速。调试版连线拖动尚高于 60 Hz 的单帧预算。

<a id="latest-benchmarks"></a>

### 第 215 至 225 批复测

**启动路径。** 首次读完偏好后先取文档列表，再发一次恢复请求，和加载语言、界面模块重叠。两个命令共用引擎锁，先恢复大页会让标签等待解码与建树。早期试验中标签出现时间中位数因此升至 849 ms。当前按顺序预读，各自的结果与错误只供首次调用使用。标签已出现、画布还未恢复时，点同一个标签继续等待原请求。测试断言只有一次 `doc_restore`、零次 `doc_open`。Rust 建树时只对连续的下标和绘制范围分区，叶节点保留原层序。

**十万带字矩形。** Apple M4、发布版 WebUI、Chrome 1440 × 900，临时 SQLite 库。表内两版都用更新后的 `render-performance.mjs` 按动画帧检测标签、首个 SVG 节点与 GPU 画布，保留首屏两帧等待。旧脚本定位器的重试间隔会造成额外抖动，不能把不同采样方法的差值算作加速。两版都已包含视口分块。各自三次取中位数。

| 版本 | 导航到标签 | 点标签到总览 | 导航到总览的三次原值 | 总览中位数 |
|---|---:|---:|---|---:|
| 调整预读和建树前 | 261 ms | 1,147 ms | 1,412 / 1,442 / 1,356 ms | 1,412 ms |
| 调整后 | 118 ms | 1,181 ms | 1,402 / 1,216 / 1,298 ms | 1,298 ms |

标签更早可点，点开后仍要等文档恢复，单看点击后的时间增加了 34 ms。导航到总览的中位数减少 114 ms，约 8%。总览挂载 9,120 项，100% 缩放时挂载 96 项，响应仍为 17,433,799 字节。切 GPU、点选、拖动首帧和撤销中位数分别为 319、66、100 和 48 ms。这个样本样式高度重复，不涵盖十万个不同轮廓、不同文字和阴影。

**局部更新。** 同设备上 5,000 图元开吸附，整页往返 64 ms，增量帧中位数 0.48 ms，单项 2,648 字节。独立运行四项 Rust 调试版硬件测试，三千条避障线建场 350 ms，随后开启弧形跳线 171 ms。移动障碍物的 12 次引擎更新中位数由 17.41 ms 降至 8.85 ms，最多返回 5 项。240 个特效图形热帧 5.28 ms、移动后 6.31 ms。十万项建场 1.99 s、重开 616 ms、更新中位数 4.36 ms。计时不含完整的桌面输入与显示过程，不能据此保证持续帧率。
