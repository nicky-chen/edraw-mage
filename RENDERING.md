# 画布分层与交互协议

桌面使用 Tauri 2。macOS 新配置默认启用原生 GPU。WebUI 保留作本地预览与自动化测试，默认 SVG，依赖本机 Rust 联调桥。已有用户的选择以本地偏好为准。编辑器底部可切换「SVG」和「原生 GPU（实验性）」。桌面正常启动无需运行 HTTP 服务。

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
                        └─ 离屏读回 → RGBA 二进制响应
```

命令层协调内存文档和数据库。引擎与数据库均不依赖 Tauri。桌面和预览共用命令处理函数，AI 应用结果也走编辑命令。`src/rendering` 独立于编辑器、工具栏与属性面板。打印、演示和缩略图沿用 SVG，不受编辑视口裁剪影响。

## 九项实现和边界

| 工作 | 实现位置 | 生效范围 |
| --- | --- | --- |
| 1. 常驻场景与空间索引 | `engine/scene.rs` 的 SceneGraph | 当前页保留渲染顺序、id 索引、绘制及内容包围盒树。增量帧更新叶与祖先，全量快照重建树 |
| 2. 统一命中与裁剪 | `commands/edit.rs`、`commands/canvas.rs` | 原生模式由 Rust 查询候选并按层序精确命中，支持只读 scene_hit。SVG 模式仍可用 DOM 识别目标，选区由引擎计算 |
| 3. 矢量编码与缓存 | `canvas/mod.rs`、`canvas/vector.rs` | 直接构建 Vello 场景，复用可见图元、字形、图片和输出纹理。轮廓仍传递路径字符串，缓存未命中时解析 d 段 |
| 4. 桌面原生画布 | `canvas/metal.rs` | 主线程在 WKWebView 下安装 CAMetalLayer，按视口和像素密度定位。目前限 macOS |
| 5. GPU 直接呈现 | `canvas/present.rs` | wgpu 在显卡内将纹理复制到窗口表面并 present。直呈成功返回空响应，无 CPU 像素读回。WebUI 的 GPU 模式需读回 |
| 6. 手势与选区 | `CanvasStage.tsx`、`SceneSurface.tsx`、`canvas/vector.rs` | GPU 可在手势中绘制内容、选框与矩形框选，无普通图形命中 DOM。指针捕获、手柄、胶点、角标、文字输入及浮层仍在 WebView |
| 7. 内容与特效 | `canvas/vector.rs` | 使用 Rust 字体度量和字形轮廓、资源解码、渐变、图案与阴影。部分图块和阴影蒙版在 CPU 上生成，再由 GPU 合成 |
| 8. SQLite 增量写入与配置 | `engine/history.rs`、`database/dao`、`src/preferences` | 固定位置的小范围改动按图元写，结构变化按页或整份保存。偏好启动时从库读取，串行写入 |
| 9. 大图验证 | `commands/canvas_scale.rs`、`scripts/smoke/render-performance.mjs` | 测量 1 万和 10 万带字矩形。复杂拓扑、特效密集场景和跨平台性能需另外验证 |

上表 Rust 文件均相对于 `src-tauri/src/`。macOS 桌面遇到背景图片、页面装饰或背景淡化时使用离屏路径。单边超过 4096 物理像素、面积超过 8,388,608 像素、设备不可用或绘制失败时回到 SVG。编码超过 256 项后检查 3 秒预算，设备初始化、取图元、渲染和传输另计。Windows 和 Linux 尚无窗口直呈实现。

## 从打开文档到一次撤销

1. 打开或切换文档取得完整 SceneDto。点击正处在启动恢复中的同一文档会复用读取。当前页超过 200 个渲染项且没有手势时保留 scene_key。初次建场、首次 IPC 和客户端内存仍随全页规模增长。
2. GPU 请求通过 indexed 和视口变换让 Rust 选择可见项。SVG 按引擎下发的 paint_bounds 过滤，保留编辑中和交互中的图元。同一视口内的小批量更新复用可见集合。视口变化仍可能扫描完整客户端列表。
3. 鼠标按下先捕获指针。GPU 下等待引擎命中时暂存最新移动和提前到达的松开。拾取、移动、缩放、旋转与框选等可用 scene_interaction，结构改变时按需使用完整命令。
4. gesture_frame 通过手势标识隔离迟到的更新。绘制最多一个请求在途，后续保留最新请求。同一次拖动且视口不变时可先显示完成的离屏帧。切页、更换手势、松手或视口改变后丢弃过期读回。
5. 无分组、锁定、连线、图层等依赖的大页可从兄弟子树合并静止范围，按行列查询吸附参照。关联边、绕障、跳线、编号和任务等使用通用更新路径。手势过程中不逐帧落库，取消时恢复起手状态。
6. 松手回传变动项、历史摘要与新场景键。满足条件的单个独立图元平移可以增量撤销和重做，其他类型保留通用命令。页内超过 200 个元素、一次最多 256 个原位置替换且没有图片资源替换时，可按原下标写入 page_edits。重开时把差量叠加到页面，整页保存时合并差量。旧程序无法读取该表，避免用旧程序编辑已有差量的新库。
7. view_preferences 保存界面偏好。启动仅迁移白名单内的旧键，以库内现值优先。迁移写入成功后再清理迁入的旧值，读取失败时只保留会话缓存。预览和桌面若使用不同数据库，各自保存配置。

## 选中态与参考证据

原生客户端的 IDEF 节点及流程图截图提供了控件形状和距离。Qt 语言资源包含 Drill、Stop Drill、Toggle、Stop Toggle 四项，另有悬浮添加图形提示。可定位的 Vue 源码映射属于嵌入页面，未发现主画布选择器的完整实现。下列分支规则是本项目按有向连线作出的实现选择。

- 普通选框的 8 px 方块中心在虚线上，描边 1 px。屏幕边长不足 24 px 时省略该边中点。旋转箭头距上边中点 25 px。控件距离不随缩放变大。
- 单选矩形四个空心圆距边 12 px。控件按真实端口顺序排列，圆点位置只供显示。按下后用原端口序号拉线，落点仍由 Rust 解析。悬停快速添加箭头距边 40 px，使用与图形相同的局部变换。
- 对单选、未成组且未锁定的有向连接形状，按入线和出线分别显示上、下收展控件。选中控件经 `ArrangeAction::SetBranchFold` 写入根节点方向，撤销和重开可恢复。共享汇合点仍有其他分支使用时保留。引擎重建隐藏集合，不把临时可见性写进文件。
- 专用图种、无连线图形、组内子选择、受保护图形和复杂回环的表现仍需逐类与实机对照。当前做法没有把两枚三角强加给所有元素。

## 参考仓库与取舍

| 本地仓库与入口 | 项目中的落点 |
| --- | --- |
| drawio，`mxgraph/src/view/mxGraphView.js` 的 invalidate、validateCellState | 受影响图元集合包含关联边。布线与形状计算保留在 Rust |
| excalidraw，`packages/excalidraw/scene/Renderer.ts` 的可见集和交互偏移 | 视口过滤、拖动保留、内容和交互分层 |
| drawnix，`packages/react-board/src/board.tsx` 与 `wrapper.tsx` | 视口和事件归编辑宿主，绘制后端不调度工具栏 |
| next-ai-draw-io，`components/canvas/canvas-stage.tsx` 及 `lib/drawio/editor-bridge.ts` | 宿主和画布之间有明确接口，应用通过生成的 IPC 契约交换场景 |

## 实测与复现

Apple M4，Metal，Rust 调试构建。样本是规则排列的带中文文字矩形。以下为单次运行观察值，不构成帧率保证。

### Rust 引擎和离屏 GPU

使用内存 SQLite，1280 × 800 物理像素。静态命中取 1,000 次平均，视口查询取 100 次平均。带吸附拖动采集 15 帧，P95 按向上取整取第 15 个值。引擎更新和离屏绘制分别计时，后者包含资源准备和像素读回。重开只算数据库加载。

| 图元 | 可见 | 建场 | 只读命中 | 视口查询 | 手势 P50 / P95 | 离屏 P50 | 收尾含保存 | 重开 |
| ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 10,000 | 81 | 1.07 s | 1.79 µs | 80.5 µs | 3.28 / 3.51 ms | 5.43 ms | 3.87 ms | 211 ms |
| 100,000 | 54 | 9.09 s | 1.47 µs | 50.7 µs | 4.22 / 4.46 ms | 4.14 ms | 7.38 ms | 2.14 s |

同一 10 万图元样本在单项移动优化前，手势更新中位数为 170.60 ms，收尾含保存为 446.85 ms。

### Chrome 与真实桌面

Chrome 1440 × 900，临时 SQLite 文件，本地 HTTP。先以 SVG 打开，再切到 100% 并记录普通图元挂载数，随后切换 GPU，检查普通图元 DOM 为零。点选和移动包含真实输入、请求、响应解析和两次动画帧等待。移动首帧包括三步鼠标移动，撤销检查实际像素是否回到原位。启动恢复与点击标签可能重叠，两段时间应结合看。

| 图元 | 启动至标签 | 点标签至总览 | 总览 / 100% 挂载 | 切换 GPU | 点选 | 移动首帧 | 松手 | 撤销 |
| ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 10,000 | 1,860 ms | 473 ms | 8,000 / 108 | 868 ms | 66 ms | 84 ms | 39 ms | 35 ms |
| 100,000 | 847 ms | 15,683 ms | 9,120 / 96 | 873 ms | 64 ms | 233 ms | 55 ms | 50 ms |

1 万图元另测带吸附的单项更新，单帧 JSON 2,648 字节，12 次请求中位数 1.11 ms。10 万图元移动后撤销，改用增量命令前为 13,677 ms，改后两次分别为 61 和 50 ms。大图首次打开与首个交互帧仍有明显等待，下一步应分别测量排版、场景构建、初始传输和总览绘制。

macOS 桌面用调试窗口、内存库和流程模板实测，确认文字、连线、选框与控件对齐，日志记录 1394 × 1292 直接呈现且无读回。Chrome 另测 1024 × 600 离屏输出，每次 2,457,600 字节，冷启动 454 ms、预热后中位数 6.7 ms，并验证服务报错回退。浏览器数据不能用于推算窗口直呈帧率。复杂文字、专用图种、输入法和其他系统仍需实机验证。

### 复现命令

```sh
pnpm verify
pnpm build:renderer
cargo build --locked
node scripts/smoke/preferences.mjs
node scripts/smoke/selection-controls.mjs

# 需要硬件 GPU 和足够的内存，单独运行
cargo test --lib --locked hardware_ -- --ignored --nocapture
cargo test --lib --locked large_canvas_pipeline -- --ignored --nocapture
node scripts/smoke/native-canvas.mjs
EM_NATIVE=1 EM_GRID=100 EM_SNAP=1 node scripts/smoke/render-performance.mjs
EM_NATIVE=1 EM_LARGE=1 node scripts/smoke/render-performance.mjs
```

浏览器脚本使用本机 Chrome，创建临时库并在结束时关闭联调桥。桌面手工验证可用 `EDRAW_DESKTOP_SMOKE=1 pnpm dev` 启动调试环境，打开「画布验证」标签并检查选中、拖动和窗口缩放。
