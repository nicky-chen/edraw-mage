# edraw-mage · 项目约定

桌面图示编辑器：**Tauri 2 + Rust（引擎）+ React（视图）**，pnpm + Cargo workspace。界面与交互对标参考软件，基准材料在本地 `design/ref/`。
任何改动动手前先读本文；设计层契约另见 `DESIGN.md`。

## 架构边界（必须遵守）

- **Rust 是大脑**：`src-tauri/src/engine/` 是纯 Rust 模块（不依赖 tauri），承载文档与页面模型、历史、几何、连接点、布线、吸附、文本排版、符号几何、主题、渲染列表。几何、排版、布线、吸附、选择结果只在 Rust 计算。
- **持久化只用本地 SQLite**：`src-tauri/src/database/`（`rusqlite`，bundled）是唯一落盘去处，同样不依赖 tauri。库文件是应用数据目录下的 `edraw-mage.db`，连接由 `EngineState` 独占持有——文档的内存状态与库内的行在同一把状态锁下保持一致。表结构版本写在 `PRAGMA user_version`（`schema.rs` 的 `SCHEMA_VERSION`）：未上线阶段直接改幂等建表语句；上线后升版，并在 `migrate` 里补「从上一版升上来」的步骤。读写写成 `impl Database`，按表放 `database/dao/`。单测与联调桥默认用内存库（`EngineState::in_memory()`），`cargo test` 不碰真实库文件。`engine/` 与 `database/` 不得引用 tauri（有测试断言）。
- **文档的开合记在库里，编辑器只装当前那一份**：`EngineState.editor` 是 `Option<Editor>`，`doc_new` / `doc_new_from_template` 让新文档占住编辑器、原来的留在标签条上（`documents` 表的 `open / opened_at`，`source` 记它从哪来，读写都在 `database/dao/documents.rs`）。文档的每次修改都已自动落库，所以 `doc_open` / `doc_close` 换文档时直接换一个新的 `Editor`（`commands/doc.rs` 的 `new_editor`，撤销层数取自「选项」）——撤销栈只属于本次编辑、不跟文档走，别指望切回来还能撤销。`doc_close` 对一笔没画的空白文档（`source` 是 `blank` 且每页内容都是 `[]`，`blank_document_is_untouched`）直接删行，其余只收起标签、能从「打开」里找回来；关的是当前文档时由引擎切到相邻的标签，一个都不剩就没有当前文档了（`scene` 为 `None`）。`doc_restore` 恢复的是最近打开的那一份（`latest_open_document`），标签都收起了就返回 `None`、前端进首页。列表的顺序由 SQL 定（开着的按打开先后在前，其余按最近修改），前端不要重排；这几列是未上线阶段用 `schema::migrate` 里的 `ensure_column` 给旧的开发库补的，`SCHEMA_VERSION` 没动。
- **多文档的前端分工**：外壳（`src/App.tsx`）只管「当前在哪一份、停在首页还是编辑器」——标题栏的标签条（`app-shell/TitleBar.tsx`：首页标签 + 开着的文档标签 + 「+」）与「打开」对话框（`app-shell/OpenDialog.tsx`）；场景与文档列表在会话里（`useEditorSession` 的 `docs` / `openDoc` / `closeDoc` / `refreshDocs`，换场景统一走 `adoptScene`：先收掉悬着的手势，迟到的手势帧不会把刚换上的场景盖掉）。视口按文档记在外壳（`layout.ts` 的 `DocView`，经 `EditorView` 的 `rememberedView` / `onViewChange` 回传），编辑器按文档 id 换 `key` 整份重挂——编辑器的界面状态不跨文档保留，要保留的只能放进视口或落库。「文件」弹层的新建 / 打开 / 关闭文档经 `EditorActions` 的 `newDocument` / `openDocument` / `closeDocument` 接到外壳，编辑器自己不直接开合文档。
- **React 是视图**：`src/` 只做三件事——按渲染项设置 DOM 属性；靠 DOM 识别点中了哪个元素或手柄（节点带 id，不做几何运算）；手势期间给元素组打 `translate` 做即时预览。
- **命令处理函数只依赖引擎状态**（`store.rs` 的 `EngineState`），不碰 `AppHandle`。桌面 IPC 与浏览器联调桥（`ipc_bridge/`）共用同一处理函数；新增命令必须同时注册到 Tauri 的 `generate_handler!` 与 `ipc_bridge` 路由表，`cargo test` 里有注册断言防漏。
- **类型契约用 ts-rs**：命令入参与返回类型标 `#[derive(ts_rs::TS)]` + `#[ts(export, export_to = "../../src/lib/types/bindings/<Name>.ts")]`（路径相对 `src-tauri/src/`）。改了类型跑 `pnpm bindings:gen` 并提交生成物（`pnpm verify` 校验生成物与 Rust 定义一一对应且已提交）。前端从 `@/lib/types/bindings/<Name>` 导入，禁止手写镜像类型。给已有的类型加字段加在末尾：Rust 侧 `#[serde(default)]`、ts-rs 侧 `#[ts(optional)]`（`Option<T>`），旧文档与旧请求才读得回来——`engine/model.rs` 里 `old_json_without_*` 的测试钉着各字段的缺省值。`EditorActions` 同理：新字段加在接口与空实现（`EMPTY_ACTIONS`）的末尾，各测试文件里构造它的辅助函数（如 `ribbon/testActions.ts`）同步补上。
- **新增命令四处一起改**：`commands/` 里写 `handle_*` 处理函数与 `#[tauri::command]` 薄封装；`lib.rs` 的 `generate_handler!`；`ipc_bridge::routes`（参数名与命令形参名一致）；`src/lib/ipc.ts` 加带类型的包装函数。`COMMAND_NAMES` 同步，测试会按真实注册表把每个命令经 IPC 调一遍。
- **视口（缩放 / 平移）是前端状态**，随手势事件带给 Rust。原点、可平移范围与以指针为锚的缩放都在 `src/editor/layout.ts`（`pagePlacement` / `zoomedPan`）：页面在视口里居中，页外四周各留 `PAN_OVERSCROLL` 可滚；滚轮平移、Ctrl / Cmd + 滚轮在指针处缩放、空格或中键拖拽、滚动条拖动都只改同一份 `pan`。
- **连接点只有一个来源**（`engine/ports.rs`）：`PortRef::Index { index }` 是第 index 个固定端口——内置形状与没声明连接点的符号是四边中点（上、右、下、左），符号包里声明了连接点的符号是第 index 个声明点、端口数取声明数（`ports::port_count`），胶点、端点解析、出线方向都从同一张表取。周界投影（`PortRef::Auto`）是从元素中心朝另一端打到画出来的轮廓上；镜像与旋转都在解析里算好。按方向找端口（快速添加的「+」所在边）用 `ports::port_facing`：镜像过的元素第 i 个端口未必还在第 i 边，声明点的顺序也未必是上右下左，不要拿边的下标直接当端口下标。
- **直角折线绕开途中的图形**（`routing::route_around_boxes`）：两端所在元素的外接框照绕（出线方向与另一端相反时不再穿过自己的图形）；途中的障碍取其他图形 / 文字的呈现外接框，其中包含任一端点的框算背景（图形放在容器 / 大底板上）、不绕。只在两端包围盒周围 `CORRIDOR_REACH` 内取至多 `MAX_OBSTACLES` 个障碍，在「出线点 + 障碍各边」的稀疏网格上按「长度 + 拐弯代价」找路；标准净空挤不下（障碍紧贴端口）就逐级缩小净空再试，找不到退回普通肘形折线。带用户拐点时按段处理：头一段从起点所在的框沿出线方向出来、最后一段逆着终点端口的朝向进到终点所在的框（这两段照样绕开途中的障碍），中间的段是用户定的路。自动端口的位置与出线方向都朝着路线上的下一点（相邻拐点，没有就是另一端）。两头钉在同一个元素上的直角线走自环（`routing::self_loop`），不横穿元素。连接线标注放在路线的弧长中点（`routing::polyline_midpoint`），竖直段上放到线的右侧。
- **页面可以随内容长大**：页面的「自动扩展」开关（`Page.auto_expand`，落库）打开时，经 `commit_change` 的修改应用完就按内容外扩页面（四周留 `CONTENT_MARGIN`），折成一步整页变更与这次修改同入撤销栈；「适应到绘图」（`PageAction::FitToDrawing`）把页面缩到内容外接框。内容范围由 `ops::content_bounds` 算，随场景的 `content_bounds` 下发。
- **页面操作都是 `PageAction` 的变体**：加页 / 切换 / 重命名 / 删除 / 复制 / 移动 / 尺寸 / 背景色 / 自动扩展 / 适应到绘图一律经 `page` 命令（`commands/arrange.rs` 的 `handle_page`，开头先 `abandon_gesture`），每步各是一条撤销记录。复制与移动都在 `ops` 里：`duplicate_page` 给副本新的页面 id、页内元素重编 id（连接线端点与组一并映射到副本），插到源页之后并切过去；`move_page` 写成「删掉 + 按新下标插回」两条记录，挪完仍停在原来那一页（按页面 id 认，不按下标）。状态栏的页面标签（`src/editor/StatusBar.tsx`）拖动排序、右键菜单（`buildPageMenu`）里的左移 / 右移都只是发 `move`，不要在前端自己排页面。
- **幻灯片演示不动文档**：`pages_render` 让 Rust 只读地渲染任意一页（`PagePreview`），演示与自定义放映只拿它来画，不切页、不进历史。
- **手势协议**：`gesture_begin / update / end` 三段式，外加 `gesture_cancel`（拖动中按 Esc：页面回到手势开始前的样子、不入撤销栈）。状态位由前端随手势带上来：`GestureBeginRequest.copy`（按住 Ctrl / Cmd 拖动 = 选中的原地留一份副本，拖的是副本）；`GesturePoint.shift`（移动锁主轴、缩放等比、旋转 15° 步进、框选加选）、`alt`（缩放以中心为锚：被拖的边 / 角跟住指针、对边镜像，尺寸变化是指针位移的两倍；其余手势临时不吸附）、`snap`（吸附开关，`false` 不吸）。拖拐点：`Bend { index: None }` 新增一个拐点（落在按下点到路线的最近点上，按弧长位置决定排在第几个），`Some(i)` 直接拖第 i 个拐点；拐点按「指针 − 抓取偏移」走，贴着线条起拖不跳；拐点被拖回线上（去掉它路线不变）就收掉。两头都钉在元素上的连接线不开拖动手势。按手柄缩放以选区框为基准（全部选中元素的呈现框，手柄就画在上面）：单个形状 / 文本沿自身的边伸缩，选了多个时整组缩放（`geom::resize::GroupScale`），连接线的自由端点与拐点跟着同一映射走，选区里有旋转过的元素就整组等比。框选不选把框整个包住的元素（容器 / 大底板）。点选时组里的成员等于整组；选区已经在这个组里时再点一个成员就只选它（二次点击进组）。非手势的修改一律经 `commands::commit_change`（撤销 / 重做、页面操作同样先调 `abandon_gesture`）——它会先放弃悬着的手势，迟到的收尾就不会拿旧快照盖掉其间的修改。不要绕开它直接改页面。
- **画布指针事件的两条经验**：按下时视口捕获了指针，随后的 click / dblclick 目标是视口本身，识别元素要靠按下时的目标；拾取与开手势要等引擎往返，松开可能先到，开完手势必须立刻收尾（`CanvasStage` 的 `startGesture`：先到的松开记在 `releasedEarly`，手势一开完就按它收尾）。画布交互改动后要起联调桥在真实浏览器里冒烟，jsdom 测不出这两类问题。
- **绘图工具落图不找空位**：`InsertShapeRequest.exact` 让 `element_insert` 就按给定矩形落（`commands/edit.rs` 的 `drawn_rect`）——`x / y` 是按下点，`width / height` 是到当前指针的有向距离，按住 Shift 的等比归一（取长的那条边、朝指针所在的方向伸出）与反向拖动都在引擎里做；不给 `exact` 才级联偏移找空位。线条工具复用拉线手势：`GestureKind::Connect { plain: true }` 是两头不带箭头、不钉到图形上的直线，`connector` / `avoid` 是这条线的线型与避障初值（不给就取默认连接线的线型、按避障开）；新线短于 `MIN_CONNECTOR_LENGTH` 抬手即丢。工具是前端状态（`EditorActions` 的 `tool` / `drawTool` / `connectorKind` / `repeatTool`，`Tool` 比从前多了 `"draw"`），画布上的橡皮筋只是预览，几何以引擎落的为准。
- **扩组与否由请求里的 `nested` 说了算**：点选 / 框选默认把组成员扩成整组，`PickRequest.nested` 或 `GestureKind::Marquee { nested }` 为真时只选成员（工具下拉里的「嵌套选择」，前端状态 `nestedPick`）。`selection_all` / `selection_by_kind`（`SelectionKindRequest.kinds`，取值与渲染项的 `kind` 是同一组 `ElementKindTag`）同样只选未锁定的元素、成组的按整组选。会话 hook 没有封装带 `nested` 的拾取和带 `exact` 的插入：`CanvasStage` / `EditorView` 直接调 `lib/ipc.ts` 的包装，再经 `session.loadScene` 重取场景（`EditorView` 的 `runThenRefresh`）——场景只经会话才会换掉画布手里的那份，直接拿命令的返回值是不够的。
- **自动避障是每条连接线自己的开关**（`ConnectorElement.avoid`，旧文档缺省按开）：`render::route_of` 只在开着时走 `routing::route_around_boxes`，关了就是普通肘形折线——不绕两端所在的元素，也不绕途中的图形。工具里的「自动避障」只改新线的默认值（前端 `avoidObstacles`）；选中的全是连接线时它反映那几条的现状，改的是它们（`StyleRequest.avoid`）。
- **引擎不碰系统剪贴板**：应用内剪贴板在 `Editor.clipboard`，`clipboard_export` / `clipboard_import` 是它与外界交换内容的唯一通道；系统剪贴板只由 `src/lib/systemClipboard.ts` 用浏览器的异步剪贴板 API 读写（自定格式 `application/x-edraw-mage+json`，环境不认就退回带签名的 Base64 信封）。粘贴的次序是「先看系统剪贴板，读不到或引擎不收再退回应用内剪贴板」（`EditorView` 的 `paste`）：是我们的图形数据就 `clipboard_import({ json })`，是别的纯文本就 `clipboard_import({ text, within })` 按行粘成文本框；复制 / 剪切成功后把引擎剪贴板写进系统剪贴板，写不进去不影响复制。「选择性粘贴」只是先探一遍两边剪贴板里有什么（`pasteFormats`），再按选中的格式走同一条粘贴路径，不要另开一条。每个系统剪贴板调用都带时限（`CLIPBOARD_TIMEOUT_MS`）：有的内核在窗口不是键盘焦点时 Promise 既不返回也不报错，不能让粘贴被卡住。「粘贴到此处」是 `ClipboardRequest.at`（把剪贴板内容的包围盒中心落到给定点、不逐次错位，`ops::elements_center`）。
- **右键菜单的模型是纯函数**：`src/editor/contextMenus.ts` 的 `buildElementMenu` / `buildCanvasMenu` / `buildPageMenu` 只按传进来的场景与开关算出 `ContextMenuEntry[]`（建模型时用 `false` / `null` 表达「这一项现在不出」），浮层是业务无关的 `src/components/ui/ContextMenu.tsx`——画布、页面标签、状态栏的下拉与标尺单位共用，挂在 body 下，按键在 document 的捕获阶段截断（菜单开着时方向键不会变成微调、Esc 不会清掉选择集）。新增菜单项在纯函数里加并用单测盖住，别在组件里拼。画布的右键同样按按下时的目标识别元素，按住右键拖出阈值再松开不弹菜单（`CanvasStage` 的 `rightPress` / `pendingMenu`）。
- **快捷键有三张表，各管一段**：`editor/shortcuts.ts` 的 `SHORTCUTS` 是编辑器与演示真正响应的键（键盘处理与菜单提示共用，平台判定 `isMacPlatform` 以 `app_info` 为准）；`lib/styleOptions.ts` 的 `SHORTCUTS` 是排列类快捷键（功能区菜单的提示与 `EditorView` 的 `arrangeShortcut` 共用）；`lib/shortcuts.ts` 的 `EDITOR_SHORTCUTS` / `SLIDESHOW_SHORTCUTS` 只给操作指南列清单，应用级测试会逐条按下清单里的键——新接了快捷键要补一行，没接的不要写。加全局按键前先查这三张表，并留意同一个组合会不会被两个 `window` 监听各处理一次。
- **视口相关的纯计算都在 `src/editor/layout.ts`**：标尺（`rulerScale` 按「1 / 2 / 5 × 10ⁿ」随缩放自适应刻度、`rulerTicks`；单位 mm / cm / in / pt 只是显示换算，文档坐标始终是 pt，记在本地的 `editor.rulerUnit`）、页面导航器（`navigatorWorld` / `viewportRect` / `fitBounds` / `panCenteredAt`，在里面拖动只改同一份 `pan`）与插入落点的可视区（`visibleRect` / `insertArea`）。显示开关 `ViewSettings` 里「参考线」（`guides`）只管吸附命中时画不画对齐线，「粘附」（`snap`）才管吸不吸附（关了手势帧带 `snap: false`），两个各记在本地。取色色带（`src/lib/colorBand.ts` 的 `COLOR_BAND`，是内容数据、不走界面令牌）画在 `CanvasStage` 的 `ColorStrip` 里：作用范围与 ⇧ 决定点色块改填充还是线条，右端的齿轮打开「选项」。
- **文字编辑框按渲染项的 `text_box` 定位**：引擎给带文字的元素下发文字块（形状的文字区 / 文本框自身 / 连接线的标注块，局部坐标），`CanvasStage` 的 `textBoxPlacement` 只把它换算到屏幕上；连接线没有标注时也给一块、位置就是将来标注的位置，所以输了字不会跳。不要在前端按元素框自己推编辑框的位置。
- **前端模块依赖走白名单**：`architecture-policy.json` 规定每个顶层模块能 import 谁（`pnpm architecture:check`，零基线）。`components` 是通用基座、不依赖业务模块；业务模块只向下依赖 `components` / `i18n` / `lib`。功能区与面板要驱动编辑器时，经 `lib/editorActions.ts` 的上下文拿动作（编辑器视图在顶层 Provide），不 import `editor`。新增顶层模块先在策略里声明；只有 `editor` 可以组合 `ribbon` / `library` / `panels`（编辑器视图把它们拼在一起），反过来它们不 import `editor`。
- Node 脚本（`scripts/`）是开发工具链，不算引擎逻辑。
- **形状只有一个来源**：内置符号全在 `engine/shapes/`——`mod.rs` 的 `symbol_table!` 登记分类、默认尺寸、轮廓路径、细节线与文字区；轮廓一律是 SVG 路径（`path.rs` 负责解析 / 展平 / 镜像 / 缩放），命中判定、周界、连接点都从它推导。新增形状：先加表项，再 `pnpm i18n:sync` 补三语的 `shape.<id>`。外部符号包（`engine/stencil.rs`）是 drawio 符号库的转换产物：路径写在单位框里，装载时校验、按尺寸展开；轮廓可以由多个环组成（nonzero 填充），圆角矩形按实际尺寸算圆角，符号可以声明连接点。两者的几何入口是同一个 `Geometry`（内置 `ShapeKind` 或符号包符号，符号包符号连同它声明的连接点）：轮廓、细节线、文字区、命中、连接点一律经它取，不要按 `ShapeKind` 另开分支。镜像经 `Geometry::flipped` 得到的视图算（坐标是图形实际画出来的位置）：轮廓、细节线、文字区、命中、连接点都从视图取，不对称的符号翻转后它们才跟着翻到同一侧，不要自己拿 `flip_h` / `flip_v` 翻坐标。圆角半径按短边成比例（`Geometry::corner_radius`，画轮廓、命中、周界用同一个值）；等比符号塞进不等比的框时图形居中缩小，文字区与连接点的回退以视觉框（`Geometry::visual_box`）为准。
- **符号包在运行时装载**：启动时把符号包目录里的 `*.json` 登进进程级的 `StencilLibrary`（桌面端读应用数据目录下的 `stencils/`，联调桥用 `--stencils` 指定；坏包跳过并在日志里报出来）。符号是应用级素材、不是文档状态，文档里的图形只用 `包/符号` 引用它（`ShapeElement.stencil`）；包没装载时图形退回 `shape` 字段里的内置替身，内容不丢。符号目录在五个内置分类之后追加已装载的包：组标识 `pack/<包标识>`、组名是包名，符号标识 `包/符号`、名字取自包里（内置分类与符号的名字留空，界面按标识翻译）。插入与替换形状的入参都是 `shape` + `stencil` 两个字段（`lib/symbolNames.ts` 的 `splitSymbolId` 负责拆）。
- **内置模板是静态定义、现搭现用**：模板全在 `engine/templates/`——`registry.rs` 是目录（分类 → 子分类 → 模板），各分类文件用 `dsl.rs`（节点 / 连接线 / 文字 / 泳道 / 表格，外加纵向流程、横向流程、树形、泳道、中心辐射几套排布；`finish` 负责放大与居中）搭图。全部自绘：只用内置符号表与连接线，颜色只从内置主题取，文字是模板内容（中文，不走 i18n）；分类、子分类、模板的标识是界面翻译用的键（子分类标识全库唯一，界面按扁平的 `start.sub.<id>` 取名）。每个分类的第一项固定是「全部」：登记表里不写，搭目录时自动汇总（其余子分类的并集，去重、保持首次出现的顺序）；精选推荐是跨分类的集合，它的子分类引用各分类里已有的模板。`template_catalog` 用现有渲染器把每个模板的第一页画成 SVG 片段当缩略图（进程内只算一次）；`doc_new_from_template` 每次重新搭一份新文档（元素 / 页面 / 文档的 id 都是新发的），标题取请求里的 `title`，没给就用模板名。新增模板：在分类文件里写一个构造函数并登进 `registry.rs`（带中文名），`cargo test --lib templates` 会把版面查一遍（出界、重叠、压字、连接线穿图）；目录有增减就用 `EDRAW_TEMPLATE_CATALOG_EXPORT=<文件> cargo test --lib templates::tests::export` 导出词条表，照它补三语语言包。
- **样式只有一个入口**（`element_style_set`，`commands/style.rs` 的 `handle_element_style_set`）：补丁里为 `None` 的字段不改；形状吃填充 / 描边 / 阴影，文本框吃文字后面的底与边框（`TextElement.style: TextBoxStyle`，线宽 0 就是没有边框），连接线吃线条 / 箭头 / 线型 / 自动避障；`text_color` 让快速样式把填充、线条、文字色并成一步撤销。透明度（`Fill.opacity`、`Stroke.opacity`、`LineStyle.opacity`）与线性渐变（`FillKind::Gradient`：起始色是 `Fill.color`，终止色与角度在 `Fill.gradient`）都在模型里；色值进命令层先过 `theme::validate_color`，不透明度夹回 0–1。渲染项随之下发 `fill_opacity` / `gradient` / `stroke_opacity`——界面回显一律读渲染项（`lib/styleOptions.ts` 的 `fillOf` / `strokeOf`），不要拿请求反推。
- **文字块属性不在样式补丁里**：自动换行（`TextProps.wrap`，关了排版宽度无限、每段一行，见 `render.rs` 的 `wrap_width`）与「文本框大小随文字走」（`auto_fit: AutoFit::ResizeShape`）是文字块的属性，经 `TextStyleRequest.wrap / auto_fit` 下发（`handle_text_style_set`），改了就按新排版重新定高（`commands/style.rs` 的 `fit_to_text`：文本框的高度跟着文字块，图形只在装不下时长高）。缺省按元素类型分：图形里的文字与连接线标注不随文字变（`TextProps::new`），文本框一直是高度跟内容走（`TextProps::for_text_box`；旧文本框没有这个字段时由 `TextElement` 的自定义反序列化补上）。
- **按钮置不置灰只从 `lib/selectionCaps.ts` 算**：`selectionCaps`（选择集里有什么，多选回显取最后选入的）、`styleCaps`、`arrangeCaps`、`quickStyleKind` 只做计数与分类，不做几何；功能区、右键菜单、右侧面板都靠它们。排列的每种操作是 `ArrangeAction` 的一个变体（以 `engine/dto.rs` 为准）：对齐 / 分布带 `target`（选区包围盒或整页，对齐到页面单选也能用）、`DistributeBasis`（不给 = 等间隙）、`SetSize`（`keep_ratio` 以宽度为基准，前端「锁定纵横比」的开关记在本地）/ `SetPosition` / `SetRotation` / `MakeSame`（向最后选中的那个看齐）。只选了锁定元素、组里有锁定的成员、分布不足三个单元时是空变更——按钮可点但无事发生，不报错、不入撤销栈，前端不要为此弹提示。
- **取值控件与选项表只有一份**：功能区弹层与右侧样式面板共用 `components/StyleControls.tsx`（`FillEditor` / `LineEditor` …），线宽 / 线型 / 箭头档位、透明度与色值的换算、渐变的默认角度都在 `lib/styleOptions.ts`——改档位只改这里；`ribbon/styleMenus.tsx` 的 `SplitMenu`（主体与箭头的分离按钮是 `RibbonControls.tsx` 的 `SplitMenuButton`）只管「当前选择集是什么、改完记成上次使用的值、底部的『…选项』打开面板」。分离按钮的主体一键套用「上次使用的值」（`LastUsedStyle`）：`EditorView` 记在本地，读回时经 `parseLastUsedStyle` 逐项校验，存坏了的那一项按没用过算、退回当前主题的默认值（`lastUsedOrTheme`）。
- **快速样式与「主题颜色」是主题派生的**：`engine/theme.rs` 的 `quick_styles`（图形 / 连接线 / 文本框三类）与 `theme_colors`（每个基准色 5 档亮暗变体，`THEME_COLOR_VARIANTS`）经 `quick_style_catalog` / `theme_catalog` 下发，全部取自主题的配色，套了主题画廊就跟着换；前端按当前主题取（`EditorView` 里 `themeId` 一变就重取），没套过主题按 `default`，当前套的是哪一套由 `lib/styleOptions.ts` 的 `matchQuickStyle` 比对渲染项得出。主题颜色的列数与亮暗算法在前端有一份镜像（`styleOptions.ts` 的 `THEME_COLOR_VARIANTS` / `shadeColor`），改引擎的 `tint_shade` 要同步它。「当前主题」只是 `EditorView` 的前端状态（按文档与页面 id 记），不落库。
- **格式刷是前端状态**：`style_copy` 只管把源的样式套到给定目标上；「吸取 → 选区一变就套用 → 用完即收」的流程在 `EditorView`（`EditorActions` 的 `formatBrush` / `formatBrushLocked`），双击锁定后连着套到后面选中的元素上，Esc 或源元素没了自动退出。同类元素整套套用、类型不同只套对得上号的部分（`commands/style.rs` 的 `copy_style_across`），几何一律不动。

## 目录

```
src-tauri/src/
  engine/     纯 Rust 引擎：model（文档模型）、geom/（几何·命中·手柄·缩放）、ops + history
              （可逆变更集与撤销栈）、text/（换行与字体度量）、ports（连接点）、routing（布线，含绕障）、
              snap（吸附）、shapes/（内置符号表 + 路径解析 + Geometry）、stencil（外部符号包：校验、展开、
              进程级符号库）、templates/（内置模板：dsl、registry 与各分类）、theme（主题、快速样式与颜色工具），
              render（渲染项与 SVG）、dto（命令契约与应用设置）
  database/   本地 SQLite：mod.rs 打开连接；schema.rs 表结构与版本（documents / pages / app_settings，给旧库
              补列的 ensure_column 也在这里）；dao/ 按表的读写：documents.rs（文档与页面、文档的开合）、
              settings.rs（应用设置，键值表）
  commands/   Tauri 命令（薄封装）：doc.rs（文档 / 场景 / 草稿恢复 / 页面预览 / 多文档的列表 · 打开 · 关闭）、
              edit.rs（选中（含嵌套选择）/ 删除 / 手势 / 文字插入 / 胶点 / 一步的撤销 / 重做，绘图工具的落图
              drawn_rect）、history.rs（一次撤销 / 重做多步：undo_to / redo_to）、
              arrange.rs（全选 / 按类型选择 / 排列 / 替换形状 / 剪贴板（含与系统剪贴板互通的导出 · 导入）/
              页面（自动扩展、适应到绘图、复制、移动）/ 连接线插入）、
              style.rs（样式（填充透明度 · 渐变 · 文本框的底与边框）/ 文字样式（含上标下标、高光）/
              文字块属性（自动换行 · 随文字调整）/ 文字提交 / 格式刷）、
              theme.rs（主题目录 / 套用 / 快速样式目录 / 字体）、symbols.rs（符号目录 / 导入符号包 / 「我的库」的存与删）、
              templates.rs（内置模板目录 / 从模板新建）、text_find.rs（查找和替换 / 形状统计）、
              settings.rs（应用设置「选项」）、mod.rs（命令名清单与共用辅助），现有 app_info
  ipc_bridge/ 浏览器联调桥：POST /ipc/:command + 静态 dist（开发与 e2e 用）
  lib.rs      装配层：开库、装载符号包、托管引擎状态、注册命令、解析启动参数（--webui / --stencils / --check-stencils）
  error.rs store.rs bindings_export.rs
src/
  lib/ipc.ts            唯一的后端调用入口：桌面走 Tauri invoke，浏览器走联调桥
  lib/editorActions.ts  功能区 / 面板驱动编辑器的动作上下文（ribbon、panels 不 import editor）；工具（Tool /
                        DrawTool）、显示开关（ViewSettings）与「上次使用的值」（LastUsedStyle）的类型也在这里
  lib/systemClipboard.ts  与系统剪贴板互通的唯一去处（引擎只经 clipboard_export / clipboard_import 交换内容）
  lib/styleOptions.ts   样式选项表：线宽 / 线型 / 箭头档位、透明度与色值的换算、排列类快捷键；功能区弹层与右侧面板共用
  lib/selectionCaps.ts  选择集的可用条件（功能区 / 右键菜单 / 面板据此置灰）
  lib/shortcuts.ts      操作指南的快捷键清单（只做说明，不响应按键）
  lib/colorBand.ts      取色色带的调色板（内容数据）
  lib/symbolNames.ts    符号标识 → 插入 / 替换入参；符号与分类的显示名
  lib/documentColors.json   界面用的文档色板（填充 / 线条 / 文字色、文字高光、阴影、快速样式）；ts/tsx 里不写色值
  lib/pageSizes.ts      页面纸型与方向
  lib/shadowPresets.ts  阴影预设
  lib/defaultSettings.json  应用设置的出厂默认值（「选项」的「恢复默认」；与引擎的 AppSettings::default() 有测试钉着一致）
  lib/types/bindings/   ts-rs 生成物（不要手改）
  lib/designBaseline.test.ts   设计契约回归锁
  app-shell/ 标题栏（文档标签条）、设置对话框（「选项」）、「打开」对话框、版本提示
  start/      首页
  ribbon/     功能区：自研 Tab / Group / 各档按钮 / 分离按钮 / Gallery / RibbonMenu 下拉浮层、符号选择器、
              命令搜索、FileMenu（「文件」弹层）；「开始」选项卡的分组各一个文件（homeTools 剪贴板与工具、
              styleGroup + styleMenus 样式、arrangeGroup 排列）
  library/    符号库面板、「文字」面板、库目录对话框、「存为符号」对话框
  panels/     右侧图标条、样式面板（填充 / 线条 / 阴影）与操作指南面板
  editor/     编辑器视图：左栏、画布（标尺、色带、手势、右键菜单、页面边距 / 分页符、滚动条与平移）、
              layout（视口 / 标尺 / 页面导航器的纯计算）、useEditorSession（会话 hook）、
              contextMenus（右键菜单模型）、shortcuts（编辑器快捷键表与平台判定）、
              StatusBar（页面标签、专注模式、放映、缩放）、PageNavigator（页面导航器）、
              Slideshow（幻灯片演示 / 自定义放映）
  components/ui/        shadcn 风格基座组件与通用浮层：ContextMenu（右键 / 下拉菜单）、Modal、NumberField
  components/icons/     自绘 SVG 图标与 Icon 组件
  components/            SymbolThumb（符号缩略图）、ThemePreview、ShadowChoices、StyleControls（功能区弹层与
                        样式面板共用的取值控件）、ColorMenu / ColorPickerDialog（取色）、
                        SelectByKindDialog / PasteSpecialDialog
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
- 多文档（`doc_list` / `doc_open` / `doc_close`）与启动恢复（`doc_restore`：开着的那几份里最近打开的一份）在联调桥里走同一条 `POST /ipc/:command`；内存库每次启动都是空的，要试跨重启的恢复就带 `--db`。
- 前端改完只要 `pnpm exec vite build`（联调桥按请求读 `dist/`，再刷新页面）；改了 Rust 才要重启联调桥。`pnpm build` 是桌面打包，不要拿它重建前端。
- Playwright e2e 骨架已后置（后续再接），现阶段不要为它铺路；界面行为用 `vitest` + jsdom 的组件级测试覆盖。

## 开发验证规范（dev-verify，强制）

- **改了就要测**：任何功能开发 / bug 修复 / 重构，完成后必须跑对应定向验证；仅编译通过不算完成自测。
- **修 bug 必须带针对性回归测试**（不可单测的除外，需说明原因）。
- 验证结果必须真实跑过并在回复中报告，不允许只陈述「应该没问题」。
- **能单测的逻辑不留在组件里**：右键菜单的模型（`editor/contextMenus.ts`）、视口与标尺的换算（`editor/layout.ts`）、可用条件（`lib/selectionCaps.ts`）、样式选项的换算（`lib/styleOptions.ts`）、系统剪贴板的读写（`lib/systemClipboard.ts`）都是纯函数加单测。画布交互（指针、手势、右键、剪贴板互通）在 jsdom 里测不全：组件测试盖能盖的部分，其余起联调桥在真实浏览器里冒烟。

### 定向验证表

| 改动范围                                       | 必跑命令                                                                                                                                                                                                                                                                                                      |
| ---------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Rust（`src-tauri/src/**`）                     | `cargo check` + `cargo test --lib <相关模块>`，为新逻辑补测试                                                                                                                                                                                                                                                 |
| Rust 数据库（`src-tauri/src/database/**`）     | `cargo test --lib database`（内存库）；涉及落库 / 迁移的改动再带 `--db` 起一次联调桥，用 sqlite3 实查库文件；跨重启才看得出的行为（草稿恢复、文档的开合）重启一次联调桥确认                                                                                                                                   |
| Rust 类型契约（带 `#[ts(export)]`）            | `pnpm bindings:gen` 并提交生成物                                                                                                                                                                                                                                                                              |
| 前端（`src/**` 的 ts/tsx）                     | `pnpm typecheck`                                                                                                                                                                                                                                                                                              |
| 前端有测试覆盖的模块                           | `pnpm test:unit`（或 `vitest run <文件>` 定向）                                                                                                                                                                                                                                                               |
| 文案                                           | `pnpm i18n:sync` + `pnpm test:unit`（五道 i18n 门禁在单测里）                                                                                                                                                                                                                                                 |
| 样式 / 令牌                                    | `pnpm lint` + `pnpm test:unit`（`designBaseline` 回归锁）                                                                                                                                                                                                                                                     |
| 模块结构 / 依赖增减                            | `pnpm architecture:check` + `pnpm knip`                                                                                                                                                                                                                                                                       |
| 符号包 / 转换脚本                              | `pnpm exec vitest run scripts/lib/stencil-pack.test.mjs` + `cargo test --lib stencil`；转出来的包用 `--check-stencils` 过一遍；动了装载或渲染再起联调桥（带 `--stencils`）在真实浏览器里走一遍插入 / 点选 / 替换 / 撤销                                                                                       |
| 画布交互 / 视口 / 手势 / 右键菜单 / 系统剪贴板 | 起联调桥在真实浏览器里冒烟（jsdom 没有布局、也测不出指针捕获与「松开先到」）；系统剪贴板互通依赖浏览器的异步剪贴板 API，jsdom 里没有、内嵌内核里可能既不返回也不报错（`lib/systemClipboard.ts` 靠时限退回应用内剪贴板，互通本身要在真实浏览器里看）；符号引用这类要落库的内容，再带 `--db` 重启一次确认能恢复 |
| 文档（`AGENTS.md` / `README.md`）              | `pnpm exec prettier --check README.md AGENTS.md`（Markdown 不在 `pnpm lint` 与 `pnpm format:check` 的范围内）。`README.md` 要干净；`AGENTS.md` 只允许剩 gromang 受管块里的空行差别——那几段由工具维护，不要为了格式手改                                                                                        |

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
- 还没接线的入口一律禁用并带统一的「即将推出」提示（`ribbon/PlannedButton.tsx`、`components/StyleControls.tsx` 的 `ComingSoon`），不留看着能点、点了没反应的控件，也不给它画下拉箭头。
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
