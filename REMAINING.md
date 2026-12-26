# 离线编辑器遗留事项

原 11 组 34 个子项已验收 30 项，剩下 4 项需要 Windows 实机证据。[实施计划复查](#实施计划复查)的 5 处实现差异和 6 组补验已在本机通过。离线入口 172 项均有 Chrome 和 WebKit 回归记录，范围不含第三方服务质量或真机打印。

## 左栏逐页复查

在参考软件的空白文档逐一切换模板、符号、文字、图片、图标、贴纸、图表和组件。复核本机离线索引的 LeftTemplateWidget、LibraryWidget、TextWidget、PictureWidget、IconFontWidget、ChartWidget 和 PluginsWidget，以及本地 edraw 的 grapheditor/Sidebar.js 中的分组、检索和延迟预览。

- [左栏基础操作](scripts/smoke/left-materials.mjs)覆盖三语的键盘检索、点击、拖入、撤销和原位替换。[分栏内容](scripts/smoke/material-shelves.mjs)覆盖模板子类、放大预览、符号筛选、文字按项数排版、15 类本地插图、图标颜色及尺寸、贴纸主题、图表类型、组件操作和拖入空框。在 Chrome 与 WebKit 的 SVG 和 GPU 模式分别运行。
- 本地图库使用自绘资源。参考软件的在线图库、社区详情、授权下载和生成服务没有接入。文字页用可编辑智能形状排版，参考软件的完整预设目录仍有差异。
- 图表左栏和插入窗口共用 28 种图表。[常规 22 种](scripts/smoke/chart-gallery.mjs)按类型验证图例、样式及回编。[专用 6 种](scripts/smoke/special-charts.mjs)在三语下验证左栏直接插入、拒绝无效数据、双击改值、再次回读及两步撤销。盒须图和 K 线固定统计列，热力图与瀑布图允许负值，桑基图按两端流量矩阵、旭日图按两层分类绘制。专用图种依据参考索引补齐，参考版本实机 Echart 页未列出这六种。
- 参考端实测堆叠柱状图为两列缩略图、单击直接插入，右侧显示三系列三类别的编辑数据表。已实现相同入口和样例值，补充拖放、CSV 和 XLSX 进出、草稿撤销、关闭及应用。客户端采用明确点击应用后写入文档，参考端逐格提交时机未确认。

### 左栏差异复核

| 位置 | 复核依据 | 处理与边界 |
|---|---|---|
| 图标颜色 | 参考端实测为色环菜单，索引列出取色器和更多颜色。原先直接进入系统选色。 | 复用应用色板，支持最近色、主题色、标准色、十六进制、取消回焦。系统不提供屏幕取色时打开精确选色。 |
| 图片生成 | 图片面板索引有生成入口，客户端原先仅在插入菜单和 AI 页提供。 | 从图片页打开同一生成工作区。生成依赖已配置服务，未用真实请求验证输出。 |
| 图片、贴纸、组件 | 本地素材面板切换会重置折叠，参考实现的图库会恢复分组状态。 | 分文档和面板保留折叠，搜索临时展开，清除后恢复。重复相同搜索也能看到分组。 |
| 贴纸 | 实测参考端总览为两列九宫格封面，详情四列，头像套组有 30 张。参考端总览有 82 个入口，含重名项。 | [本地 10 套共 105 张](scripts/smoke/sticker-packs.mjs)，含 57 张透明底原创插画和 48 张徽章。支持进入套组、返回原位置、检索、按组展开和拖动缩略图。单选完整匹配的旧贴纸可以原位校正并撤销。生成入口带入搜索词或示例，未调用生成服务，未接入同款生成。 |
| 资源范围 | 参考端提供在线内容，实测图标列表和本地素材不同。 | 保留本地自绘资源，不接入外部素材、社区和授权下载。文字预设、在线内容和图表逐格提交时机仍有差异或未证实。 |

## 待验收的 4 项

用隔离安装目录、临时 SQLite 库和测试文档。每项记录系统与应用版本、设备、输入、预期、实际结果和复跑方法。只有所有条件满足才能勾选，附上证据链接。

- [ ] C1.4 原生文件框与写入中断。在 Windows 打开、另存、取消、同名覆盖，测试只读目录、目录失效和写到一半终止进程。核对取消后标签和历史未变，失败后原件字节不变且能重开，重试后副本可编辑。macOS 已验文件框和异常保存，已有[中断回归](src-tauri/src/commands/export.rs)。
- [ ] E3.3 导出与系统打印。在 Windows 核对参考软件当前版本是否有多页 TIFF、PS、EPS 入口，逐项复测选区、当前页、指定页、全部页、透明背景、倍率、离线 HTML 导航和横竖混排打印。macOS 已打印到 PDF，尚未实际出纸。Chrome、WebKit 与 Mac 客户端的输出边界见[导出回归](scripts/smoke/export.mjs)。旧版搜索词条不能证明当前版本有入口。
- [ ] D2.3 显卡与屏幕。已有 [M4 内外屏采样](RENDERING.md#display-density)。在 Windows 和其他显卡上复测发布版，记录驱动、像素比、缩放、实际呈现路径、帧间隔 P95 和慢帧。覆盖五千与十万图元、平移折返、拖拽、快速缩放、连线播放、跨屏、GPU 初始化失败和恢复。检查纸面与图元同步、文字无闪动、纸外灰底和标尺不透底。模拟合成不抵实机。
- [ ] F1.3 安装、升级与终验。macOS 已隔离升级并重开旧库，Windows x64 仅核过安装包内容。按[构建与检查](RENDERING.md#win-check)在 Windows 首装、从旧版本升级、重开既有库并校验内容，检查 WebView2 合成、输入法、剪贴板和原生文件框。另跑[托管安装测试](.github/workflows/windows.yml)，同版本重装不替代跨版本升级。完成下方全量回归并记录差异。

## 逐项核对与专注模式

- [功能区控件采集](scripts/smoke/ribbon-inventory.mjs)分基准与 `EM_EXTENDED=1` 两批。Chrome、WebKit 各跑简中、繁中、英文，1100 和 1454 两档宽度，空选、单图、图线、锁定、单线、文本、图片、多图、全选和样式保护共 120 组。6,072 次展开、548,976 次命中检测、1,248 次固定、1,200 次斜移检查。控件检查不代表逐个执行命令。
- [离线核对表](scripts/ref/detail_report.py)用 `--chrome`、`--webkit` 分别接收以上两批 JSON，`--templates` 依次接收对象、Chrome、WebKit 浮栏结果，`--shortcuts` 接收两内核快捷键结果，`--symbols` 读取[符号操作](scripts/smoke/symbol-operations.mjs)生成的结果，`--out` 指定仓库外 HTML。覆盖 175 项功能、227 条搜索路径、276 个结构节点、471 组 7,837 条文案及 97 组原生标识和方法。保留重复文案、同名方法与不同语言控件。未匹配的文案不等同于缺失的功能，仍需结合实际场景核对。
- [模板对象](scripts/smoke/template-objects.mjs)逐一验证 57 个模板内 1,388 个对象的选择、拖动取消、移动及撤销。[模板浮栏](scripts/smoke/catalog-workspaces.mjs)以每个模板的代表对象核对 1454、960、595 三档宽度。双内核合计 342 组，1,972 个可用控件均能命中，6 个禁用项是进度已达 100% 的甘特任务。设置 `EM_TEMPLATE_TOOLS` 可输出记录。
- [快捷键](src/ribbon/HelpMenu.tsx)参照 ShortcutWidget 和本地 grapheditor/Actions.js。可搜索、录制 139 项，沿用已有键位。恢复默认和离开改动草稿前确认，失败保留草稿。写入上限 256 项，超限保留旧设置。[双内核录制](scripts/smoke/insert.mjs)逐行分配独立按键、保存、重开核对并清空，实际触发地图和 PDF 文件下载，`EM_SHORTCUT_RESULTS` 可导出命令与名称。[三语取消](scripts/smoke/advanced-cancel.mjs)验证冲突、返回、取消和放弃。[分发测试](src/ribbon/RibbonTop.test.tsx)用空选、单图、多图、锁定四类场景验证 138 个命令触发或拦截，另核对表格对话框。动作替身不代表 139 个操作均已在参考端执行。
- 对照 FloatEChartWidget、FloatMapWidget 和本地 grapheditor/Format.js 方位选项。[图表图例](src/library/renderChart.test.ts)补齐左上、左中、左下、右下，21 类非仪表图分别验证八个位置与隐藏，检查 SVG 图例命中区与源数据回读。[图表回编](scripts/smoke/chart-gallery.mjs)逐个走 22 类图表的编辑、插入、双击、取消与撤销，仪表图不显示图例。[地图](scripts/smoke/data-map.mjs)逐个落图验证四角、横竖与三档大小共 24 个组合，检查尺寸、间距、数值及撤销。
- 参考端实机以临时空白图核对专注模式空选、左侧顺序、右下缩放和 Esc 退出。结合 FullScreenToolBar 索引、本地 grapheditor/InlineToolbar.js 和 EditorUi.js，补[专注编辑及缩放](scripts/smoke/focus-tools.mjs)。浮栏可拖动，快速形状支持点选、拖放及取消。浏览器隐藏标签，桌面保留窗口控制。两内核和两种画布模式分别验证三语、四档窗口、九个菜单、段落、颜色、尺寸、对齐、层级、撤销、聚焦和退出。
- [层级历史](src-tauri/src/engine/ops.rs)修复置顶、置底、上移、下移撤销时误选让位对象。五个图形的 31 种非空选区、三种分组、四个方向共 372 组往返。历史数量改为实际参与层级操作的对象数。
- 对照 FloatImageWidget、FloatSwimLaneWidget 及本地 grapheditor/Dialogs.js、Format.js。[图片下载](scripts/smoke/image-click.mjs)按原资源输出，浏览器比对 PNG 字节，五种格式的桌面参数与取消路径由[导出单测](src/lib/export.test.ts)验证。[泳道](scripts/smoke/workspaces.mjs)补测横向整组宽度、竖向单列宽度和整组高度、撤销与分割线样式。参考端未在原图执行修改。

## 流向、连接线与浮栏操作复查

- [流向设置](src/ribbon/FlowSettings.tsx)对应参考索引 AnimationWidget 和 ShapeFloatMenu。视图、选线浮栏、搜索和 Mac 菜单共享设置。保留默认细引线，加入箭头、圆点、蚂蚁线、三档密度与速度、反向、颜色、显示时机和启动偏好。颜色、速度和密度属于本地视图，导出维持原规则。见[设置与取消](scripts/smoke/flow-settings.mjs)、[移动和追踪](scripts/smoke/flow-follow.mjs)、[删除和撤销](scripts/smoke/flow-delete.mjs)。
- [线条菜单](src/ribbon/StylePalette.tsx)在原有粗细、虚线和箭头旁补充五种路径和自动避障。混选只对可编辑线回显并应用，避障半选点击统一开启。见[快速格式](scripts/smoke/format-toolbar.mjs)和[键盘子菜单](scripts/smoke/ribbon-branches.mjs)。
- [格式刷](scripts/smoke/format-brush.mjs)核对两处入口、单次和连续、空选、保护、撤销、Esc 和源消失。修复锁定后对同一目标反复写入。Chrome 和 WebKit 原先一次选择在约 180 毫秒内触发 27 次、21 次调用，现均为一次。
- [浮栏跟随](scripts/smoke/toolbar-position.mjs)依据参考窗口多选浮栏和本地 InlineToolbar.js。按画布实际比例与引擎选区定位，优先在上方居中，空间不足或遮挡时避让。固定保留位置，取消固定恢复跟随。双内核验证 SVG 和 GPU 的平移、缩小、固定和上缘避让。
- 参考端实机核对了多选浮栏、已绑定水平线和菱形手柄。动画参数来自索引，具体速度和密度为本地取值。系统取色器跨应用采样仍缺实机证据。

## 选区浮栏与填充复查

对照 Mac 参考软件的单选浮栏、右侧填充页、参考索引 `offline-audit.json` 中的浮动菜单固定拖动说明，以及本地 edraw 的 `grapheditor/InlineToolbar.js`、`EditorUi.js` 和 `Format.js`。参考原图未编辑。参考端本次重新点选图形时窗口没有响应坐标操作，固定拖动以索引为依据，键盘微调和窄窗收纳为本地补充。

- [快速格式](src/editor/FormatToolbar.tsx)用于普通图形、文本和连线。连接线保留线条与流向，隐藏填充。基本流程图等有图种操作的工具条提供快速格式和返回入口，表格、泳道和任务等专用工具优先。Mac 隔离客户端实点图形与线条切换、固定拖动、缩小、色板和 Esc。4213 实点订单模板的快速格式、更多操作及返回，恢复原选区，16 个图元和历史无变化。
- [浮栏定位](src/editor/ToolbarFrame.tsx)只改视口内的位置，单选与多选共享固定、手动位置和缩小状态。按 Esc 取消拖动，取消固定后重新自动避让。新位置随侧栏和窗口变化限制在有效视口内。594 宽时普通矩形的固定浮栏从 150 降至 108 像素，缩小后为 68 像素。
- [填充编辑](src/components/StyleControls.tsx)重复选择当前类型时保留外观，混合选区可统一。切换有色填充保留主色亮度与透明度，图案和纹理互换时保留背景及其亮度，改用对应类型的默认样式。
- [快速格式回归](scripts/smoke/format-toolbar.mjs)和[多选回归](scripts/smoke/selection-tools.mjs)覆盖 Chrome、WebKit 的 SVG 和 GPU、三语、三档窗口。另测样式权限、画布手势、选区手柄、组合、连线编辑、流向跟随与删除，以及 40 个子分类和 57 个模板的入口。模板入口检查不代表逐模板执行了所有命令。

## 右栏与符号页复查

在 Mac 参考软件实点样式和符号页，核对空选禁用、六个布尔按钮的名称和次序，并查看操作指南「页面设置」的五个主题。对照本地索引 `offline-audit.json` 的右栏搜索路径 198–205 和功能 134–139，结合本地 edraw 的 `grapheditor/Format.js`、`Menus.js`、`Actions.js` 和 `Graph.js` 中的页面操作和复制逻辑。参考端未动原图，未实测两个方向剪除后的样式继承。

- [右栏页面区](src/editor/SelectionFeedback.tsx)保留空选时的样式页签，另提供背景色和图片的独立移除、水印、主题试色、整份文档的页码和日期。背景图读取及上传在换页或关闭后失效，失败可重试。当前 Mac 参考窗口未显示旧索引中的全部右栏入口，直接入口是本地补充。
- [页面指南](src/panels/PageGuide.tsx)在普通文档和模板指南首页均可进入。页面操作、页面布局、页面视图、背景与图层、水印分别可打开页面预览、设计页、网格和页边距、图层、自定义水印。Mac 隔离客户端实点网格窗口、右栏水印和保留开关。4213 检查最小化功能区、空选页码菜单、二级展开及两次 Esc，原图 16 个图元和历史未变。
- [页面和指南回归](scripts/smoke/page-inspector.mjs)在 Chrome、WebKit 以简中 1440、繁中 960、英文 595 检查焦点、菜单边界、上传、背景移除、整份文档字段、撤销、选区切换及指南跳转。[主题回归](scripts/smoke/themes.mjs)两内核均检查预览、应用和撤销。[模板检查](scripts/smoke/catalog-workspaces.mjs)两内核各通过 40 个子分类和 57 个模板。
- [布尔运算](scripts/smoke/boolean.mjs)在两内核检查六种替换、保留原图时的搜索联合和工具栏拆分、选区、历史和重开。旧名称「剪裁顶层」仍可搜到「剪除顶层」。[引擎测试](src-tauri/src/commands/arrange.rs)检查六种保留模式、反向点选、图层、附着线、受保护图形和空交集。
- [工具栏采集](scripts/smoke/ribbon-inventory.mjs)覆盖文件和七页签。三语、两档宽度、四种选区，每个内核 24 组、展开 1,188 次、命中检查 115,026 次、固定拖动和斜移各 222 次，未报异常。简中 1454 宽的 [163 条路径对照](scripts/ref/ribbon_comparison.py)两内核结果一致。另测 19 档宽度，已修正英文符号页在 1100 宽时溢出 23 像素。
- [图形逐项脚本](scripts/smoke/symbol-operations.mjs)通过引擎联调桥测试 2,340 个符号，轮廓拾取 9,360 次、手柄 18,188 个、端口及重接各 11,889 次。此项未通过鼠标逐个操作界面。全量验证通过，Rust 1,679 通过、7 忽略，前端 1,477 通过，320 个绑定一致。复核清单时仍以设备条件逐项验收，以上结果没有替代 Windows 与实体打印测试。

## 本轮导出比对

macOS 实际打开参考软件六组系统菜单和导出窗口的十个格式页签。交叉核对本地索引的 WPSGraphicsPage、WPSPDFPage、OfficePage、HtmlPage，以及本地 edraw 的 diagramly/EditorUi.js、Menus.js、Dialogs.js。参考端只读观察，没有向桌面写文件。当前 Mac 图片下拉只见 JPG、PNG，本地继续保留 TIFF、PS、EPS。离线网页始终嵌入图片。快速导出整份 PDF 仍可用，另设范围和格式窗口。

Chrome 和 WebKit 使用双页样例复核[导出内容](scripts/smoke/projects.mjs)。指定第二页的工作表保留该页文字，PPT 支持标准与宽屏，网页可关标题和导航，图片与矢量 PDF 裁后都是 162.7 × 103.7 pt，独立阅读器解析并渲染，拆分文件名保留源页号。三语复核[CAD 选区](scripts/smoke/dxf.mjs)、[图片倍率、网格、裁边](scripts/smoke/image-export.mjs)、[动图与切页](scripts/smoke/gif.mjs)。取消、错误、空选和过期选区均不会修改文档。最终全量验证 Rust 1677 通过、7 忽略，前端 1474 通过。设备验收仍按上文单列。

参考端点击图片的「自动分页」，本地 WPSGraphicsPage 和 WPSPDFPage 说明以设计页尺寸切开溢出内容。本地 edraw 的 diagramly/EditorUi.js 打印分幅沿用原始页面精度。实现见[引擎分幅](src-tauri/src/engine/render.rs)，默认关闭，每个源页最多 256 张。Chrome 与 WebKit 三语测试跨页矩形，PNG 接缝两侧均为同一绿色，两种 PDF 各输出两张，独立阅读器验证第二张有内容。Rust 补验负坐标、边界裁切、隐藏层及超限。Mac 测试版验证 PDF 切图片、开启分页、预览和取消。4213 上的订单图启用分页、网格和裁边，预览从 1190 × 1684 变为 899 × 1470，退出后 16 个图元、选区和历史均未改变。

参考软件的对象及页签右键已再次实点，当前 Mac 窗口采集和辅助功能树均未提供菜单文字，无法确认逐项次序。此处只记本地功能与测试证据。

## 已修复，待原生复验

[打印预览](src/editor/PrintDialog.tsx)支持全部、当前、指定页和选中图形。参考软件本地 PrintWidget::updatePrintRange、PrintDialog::updatePreview 仅确认存在范围与预览逻辑。本地 edraw 的 `drawio/src/main/webapp/js/diagramly/EditorUi.js` 提供选区和分页处理参考。本项目沿用引擎的选区墨迹边界。Chrome 与 WebKit 三语[打印回归](scripts/smoke/print.mjs)已验证取消、空范围、指定第 1 和 3 页、选区裁切及文档不变。Chrome PDF 经 Poppler 复核纸型、水印、图片与底色。[组件回归](src/editor/PrintSheet.test.tsx)覆盖资源缺失、改选与延迟返回。新版原生面板及实际出纸随 E3.3 复验。

桌面 PNG 和 JPG 批量导出的后续文件重名、另存时补扩展名后重名，均按最终路径重新打开系统另存框。取消保留已导出页数，停止生成后续页。自动命名的目标在写入期间被其他程序创建时也不覆盖。核对 C1.4 时，额外验证已有第二页文件、用户改名、明确替换、取消、只读目录及多个进程同时写入。见[保存逻辑与中断测试](src-tauri/src/commands/export.rs)和[进度测试](src/ribbon/ExportMenu.test.tsx)。

参考软件本地元数据可确认 QFileDialog::getSaveFileName 和同名替换提示，无法确认其并发写入方式。本地 edraw 工作区的 `drawio/src/main/webapp/js/diagramly/LocalFile.js` 在 saveFile 检查覆盖意图和文件修改时间。本项目对自动生成的路径采用文件系统的禁止覆盖操作。联调脚本显式传入路径时保留原有写入行为。Chrome 与 WebKit 的三语图片导出、工程重开和保护副本测试通过。Windows x64 通过交叉编译检查，原生文件框仍待实测。

## 项目与功能区复查

[智能形状回归](scripts/smoke/smart-shape.mjs)在屏蔽 HTML 拖放事件的环境下，双内核均能从弹窗图库拖入槽位，拖动交换主要元素与重复元素，再反向换回。拖动中 Esc 保留窗口，取消后画布不变，确定后一次撤销还原。另用[行业图库回归](scripts/smoke/industry.mjs)覆盖三语和 SVG、GPU 画布下专业符号的拖入、预览和取消。

左侧模板与首页共用收藏和最近使用，双列优先显示最近两项，目录失败可重试。右栏默认带属性，隐藏设置可保存与还原。[素材测试](scripts/smoke/left-materials.mjs)与[侧栏测试](scripts/smoke/rail-settings.mjs)覆盖三语、窄窗、重载和键盘。视图及状态栏均可输入缩放比例，[功能区测试](scripts/smoke/ribbon-widths.mjs)覆盖七个选项卡、19 档窗口宽度，另测 137% 输入、非法值及取消后保留比例和选区。

Mac 桌面左栏拖放已复验。旧版拖菱形未落图，改用窗口内指针后从基本形状和最近使用拖入菱形与椭圆，中心分别落在松手位置。拖至功能区不插入，单击一次后形状数为 3，逐步撤销回 0。[图库回归](scripts/smoke/symbol-placement.mjs)另拦截浏览器拖放事件，检查快速释放、拖回源、失焦、中断和预览落点。[容器回归](scripts/smoke/container-drop.mjs)核对框内放置与随动。

本节记录尚需补测的差异和优化建议，沿用上面的验收编号，不增加 34 项的分母。早期报告列出的页面丢失、背景图片回收、PDF 文字、SVG 行首和重复水印已有修复及回归。最早的 34 处占位调用是历史代码计数，与验收子项数无关。

参考路径 1.3.3.2「图标」、1.3.3.3「剪切画」现可从[图片下拉](src/ribbon/RibbonTabs.tsx)和命令搜索直达本地图标、彩色贴纸。参考索引只给出菜单路径，本地 edraw 的 `drawio/src/main/webapp/js/grapheditor/Menus.js` 将图片插入放在下拉。这里沿用现有自绘素材，未计入联网图库。[三语素材回归](scripts/smoke/left-materials.mjs)在 Chrome 和 WebKit 验证折叠后打开、搜索、键盘插入、拖放、原位替换、撤销与重做，窗口宽度为 1440、960 和 820。

[导出图片](src/lib/export.ts)按引擎输出的图片引用逐项读取、解码和内嵌，错误带页号和资源标识。[整份 PDF](src-tauri/src/commands/export.rs)对实际显示的正文图、卡片照片和背景图执行检查，缺图或解码失败时停止。参考索引仅确认导出入口，本地 edraw 的 `drawio/src/main/webapp/js/diagramly/EditorUi.js` 使用 convertImages 内嵌图片。[三语浏览器回归](scripts/smoke/image-export.mjs)在 Chrome 和 WebKit 验证坏页报错后能改选正常页。另用临时 SQLite 库分别破坏和删除第 2 页 PNG，PDF 两次均拒绝生成，页名及资源定位正确，原场景未改。自定义幻灯片仍按源页检查资源。

[完整场景回显](src/editor/useEditorSession.ts)已覆盖按类型选取、移除一类、系统剪贴板粘贴、粘贴到此处、文本换行与自适应。参考索引确认 pasteActionTriggered，未展示请求开销。本地 edraw 的 `drawio/src/main/webapp/js/grapheditor/Actions.js` 将普通粘贴与指定落点交给同一入口。复测[粘贴命令](scripts/smoke/clipboard-entries.mjs)，简中单文本样例的场景响应由 2 次降到 1 次，SVG 从 9,446 降到 4,723 字节，GPU 从 9,348 降到 4,674 字节。Chrome、WebKit 三语均未重复取场景。另验失败回退、切页、切文档、取消手势、撤销和重做。

### 复杂文件与布局

[符号回归](scripts/smoke/import-symbols.mjs)在 Chrome、WebKit 检查 36 个外部符号、255 个连接点、无包重开和导入。提示按缺失包去重，保留原始引用。人工折点、锁定组和布局间距见 P1-3。密集跳线、中文长文字与多页图片的读取、序列化和浏览器提交时间见[分阶段采样](RENDERING.md#complex-documents)。样本未覆盖全部外部语法和字体组合。

### 参考实机和证据边界

- macOS 实机复查了快速访问区、视图、符号页。参考窗口 1454px 宽时，视图五组右界约为 268、413、870、1057、1273px。[功能区回归](scripts/smoke/ribbon-widths.mjs)检查宽窗分组、五页共 27 个大按钮的下拉箭头与文字基线，并检查方向键移动焦点、放大到选区及返回。额外保留更多视图选项、流向动效与空选新建智能形状。参考软件的快速访问浮层未能读到完整条目，右键自定义和可选的新建、另存为、打印是本机扩展，见[快捷栏回归](scripts/smoke/quick-access.mjs)。
- [图库失败与重试](scripts/smoke/ribbon-keyboard.mjs)分别模拟服务器错误、空值和截断的 JSON。Chrome 和 WebKit 在替换形状菜单内都能重新加载图库，键盘焦点回到可选图形，原选择与撤销记录保持不变。
- 旧搜索路径 1.2.2.8、1.2.2.14 均称「开始 → 字体和段落 → Paste」。macOS 万兴图示空白绘图的剪贴板上排是剪切、格式刷，下排是复制、粘贴分体按钮。「编辑」菜单有粘贴和选择性粘贴。字体组未见两个独立粘贴按钮，保留现有分体入口。
- 1.6.3.3、1.6.3.6 的搜索名同为「剪除」，本机功能表有 cutTop、cutBottom 两个方向。项目的剪裁顶层保留下层样式，剪除底层保留上层样式。[输出回归](scripts/smoke/path-output.mjs)复测互换层级、逆序点选、孔洞、空结果、单步撤销。未在参考软件上执行剪除，不能据名称判断样式继承与参考一致。
- [菜单对照](scripts/ref/ribbon_comparison.py)按完整路径核对 163 条，120 条同名、19 条归入锁定下拉、15 条改名或移位、3 条离线排除。另有 2 条 Paste、2 条剪除、粘贴分体下拉和移入视图的嵌套选择。图片下拉的「图标」「剪切画」以箭头子项计，其他位置同名控件不能替代。

- 在 1100 × 700、1440 × 900、1454 × 902 下用同字体、同纸型和同缩放复核原生窗口。比较首页横幅、模板、侧栏切换时的纸面锚点、标尺、浮栏与输入法候选。焦点、换行、旋转文字和连接线标签需要对照编辑前后。
- [编辑器回归](scripts/smoke/editor.mjs)已操作单线沿路径排字、样式翻页及返回。[布尔回归](scripts/smoke/boolean.mjs)实测同层双图形的六个动作。[图片任务](scripts/smoke/ai-entries.mjs)核对真实选区和入口，服务协议另用[本地测试服务](scripts/smoke/ai.mjs)。真实模型的抠图、消除、清晰化输出质量仍需用对应服务复核。

### 菜单复测基线

macOS Chrome、WebKit，订单流程模板，简中、繁中和英文，宽度 1100 和 1454，四种选区每个内核共 24 组，各展开 1,188 次，固定拖动 222 次，斜移 222 次，命中 115,026 次，无异常。下表为简中 1454 × 902 的结果。文件菜单与七个页签共 222 个顶层控件。采集涵盖展开、命中、关闭与归焦，未逐一执行菜单命令。Chrome 与 WebKit 另测 7 页签 × 19 档宽度，覆盖空选、混选和下拉。

| 选区 | 打开菜单 | 控件中心命中 | 斜移进入 | 固定并拖动 | 异常 |
| --- | ---: | ---: | ---: | ---: | ---: |
| 空选 | 43 | 3578 | 7 | 5 | 0 |
| 单选 | 58 | 6218 | 11 | 14 | 0 |
| 图线混选 | 57 | 6252 | 11 | 14 | 0 |
| 锁定 | 40 | 3123 | 8 | 4 | 0 |

首次打开时等待字体和符号目录就绪，避免将加载提示当作菜单内容。Chrome 与 WebKit 简中空选在 1100 和 1454 宽下复测均命中 3,578 次。内置浏览器 1454 × 902 下开始页五组右界为 89、460、650、1064、1421，符号页为 105、740、985、1296、1377。

使用临时目录查看当前控件和参考路径差异。第二个 Python 命令需要本机参考索引。可固定菜单逐一拖动到四角并取消固定，顶部快捷访问栏另跑 `node scripts/smoke/ribbon-quick.mjs`。

```sh
report_dir=$(mktemp -d)
EM_LANG=zh EM_WIDTH=1454 EM_INVENTORY="$report_dir/menu.json" node scripts/smoke/ribbon-inventory.mjs
python3 scripts/ref/ribbon_inventory.py "$report_dir/menu.json"
python3 scripts/ref/ribbon_comparison.py "$report_dir/menu.json"
```

## 实施计划复查

沿用 2026-12-20 实施计划的 13 个编号。P0 为收尾，P1 为主要功能，P2 为交互对齐，P3 为质量与工程。按实际操作和已有测试判断完成情况。下列 5 处实现差异、6 组补验独立跟踪，不与上面的 34 项相加。P1-2、P1-3 共用「复杂文件与布局」样例，P2-1、P2-5 共用「需要参考实机确认」的样例。

| 原里程碑 | 复查范围 | 当前判断 |
| --- | --- | --- |
| M1 | P0-1、P0-2 | 背景图和图片导出已有设计断言与回归。 |
| M2 | P1-1、P1-2 | 工程往返、外部图导入、缺失符号包和复杂工程切换已复测。 |
| M3 | P1-3、P2-3 | 默认样式、自动布局入口、五种模式的几何与性能已核对。 |
| M4 | P2-1、P2-2 | 数列饼图、布尔和路径输出、十个插入项已复测。 |
| M5 | P2-4、P2-5、P3-1 至 P3-3 | 放映、模型配置、重启回读、导出、分体按钮和连续操作已复测。 |

### 已处理的 5 处实现差异

- [x] **P1-3 自动布局入口**。「开始 → 排列」右下角直接打开同一对话框。[启动器测试](src/ribbon/StyleArrange.test.tsx)覆盖空页和单选。[导入布局回归](scripts/smoke/layout-imports.mjs)核对预览、应用和撤销。
- [x] **P2-2 用数列生成原生饼图**。[引擎测试](src-tauri/src/engine/templates/chart.rs)覆盖全零拒绝、零值图例、整圆、十二项和闭合。[素材栏](scripts/smoke/left-materials.mjs)验证三语操作，[命令回归](scripts/smoke/data-pie.mjs)验证独立元素、占比、一步撤销、重做、SVG、PDF 和同库重启。
- [x] **P2-5 本机 AI 状态**。[工作区](src/components/LocalAi.tsx)按任务和附件检查文本、视觉、生图或图片编辑模型。未配置时禁发并保留设置，任务缺能力时显示缺失字段，服务故障允许重试。没有密钥的本机服务仍可用。[三语入口](scripts/smoke/ai-entries.mjs)覆盖两档宽度。
- [x] **P3-3 导出格式登记**。[格式表](src/lib/export.ts)供文件菜单、快捷导出、图片设置、工程保存及命令搜索使用。[搜索测试](src/ribbon/RibbonTop.test.tsx)核对扩展名以及保存和另存的不同参数。
- [x] **P3-3 分体按钮**。[设计页](src/ribbon/designGroup.tsx)复用[通用分体按钮](src/ribbon/RibbonMenu.tsx)，保留上下排布。[键盘回归](scripts/smoke/ribbon-keyboard.mjs)三语每种各 60 次展开，检查焦点和 Esc。[宽度回归](scripts/smoke/ribbon-widths.mjs)检查窄窗标签、溢出和命中。

### 已完成的 6 组补验

- [x] **P1-3 布局性能和几何**。[500 节点和 499 条连线](src-tauri/src/engine/layout.rs)覆盖五种模式，检查不同尺寸、间距、锁定组及手工折线绕障。已修复重排后折返点消失和尾段穿过起点图形。发布版每模式 200 ms 上限随 EM_VERIFY_PERF 执行。
- [x] **P2-1 布尔和钢笔输出**。[六种布尔及撤销](scripts/smoke/boolean.mjs)、[锚点和曲柄](scripts/smoke/path.mjs)及[独立解码](scripts/smoke/path-output.mjs)通过。SVG 经 librsvg 转 PDF 与直接 PDF 分别用 Poppler 栅格化。六种运算、孔洞和曲线的红填蓝边分类像素差均为零。去掉描边后三次曲线面积为 42,420，积分值 42,400，其余样例精确一致。
- [x] **P2-2 插入项**。下表列出界面、IPC 和实际检查内容。

- [x] **P2-4 区域放映过渡**。[区域放映](scripts/smoke/slides.mjs)在 Chrome 和 WebKit 均读到 animVal 中间值与终点，连续翻页和减少动态效果通过。[整页跨页](scripts/smoke/slideshow.mjs)无残余动画。
- [x] **P3-1 标签顺序重启回读**。[标签拖动](scripts/smoke/doc-tabs.mjs)检查偏好落库、同库重启和部分标签关闭重开。[行高列宽](scripts/smoke/table.mjs)检查实际鼠标拖动、一步撤销、重做与重启。Chrome、WebKit 均通过。
- [x] **P3-2 连续端到端回归与 M5 门禁**。[编辑流程](scripts/smoke/editor-journey.mjs)加入 pnpm smoke。同一空白文档拖入两个形状、从胶点连线、输入文字、撤销重做、下载 PDF 并独立解码检查文字区域。Chrome 和 WebKit 都跑了 SVG、默认渲染两种配置。常规 pnpm verify 与 pnpm smoke 分开执行。[可选性能门禁](scripts/verify.mjs)包含五种布局、5,000 图元和复杂工程采样。

### 插入项逐项证据

下表的界面用例来自[插入回归](scripts/smoke/insert.mjs)，跨进程回读来自[持久化回归](scripts/smoke/insert-persistence.mjs)。测试只读写临时库。

| 项目 | 界面组件 | IPC 与核对结果 |
| --- | --- | --- |
| 图表 | EChartForm、MaterialPane | image_insert、image_replace 核对两组数据、图例、堆叠、回编和撤销。原生数列另走 template_insert，见[饼图回归](scripts/smoke/data-pie.mjs)。 |
| 时间线 | TimelineDialog | template_catalog、template_insert 核对 11 种、键盘插入、定位与取消。 |
| 地图 | MapDialog | element_insert 核对 natural_earth 地图、城市定位、四种分类与撤销。 |
| 模板元素 | MaterialPane | template_insert 核对[素材栏](scripts/smoke/left-materials.mjs)键盘与拖放。[逐对象回归](scripts/smoke/template-objects.mjs)经 doc_new_from_template 在 57 个模板上检查 1,388 个对象的选择、移动、取消和撤销。 |
| 竖排文字 | VerticalDialog、RibbonTabs | vertical_text_render 用于排版。text_style_set 核对[图形内文字](scripts/smoke/editor-journey.mjs)和独立文本框的方向、撤销与重启。 |
| 公式 | FormulaDialog | image_insert、image_replace 核对矩阵、五种导出、错误拦截、双击更新与撤销。 |
| 页码 | PageFieldMenu | page.set_page_fields、page.move 核对页面重排后的序号和总数。 |
| 日期 | PageFieldMenu | page.set_page_fields 核对 18 项格式、换页、移位与重启后的创建日期。 |
| 附件 | AttachmentDialog | element_attachments_set、asset_get 核对预览、删除、批量撤销与同库重开后的原始字节。 |
| 评论 | CommentsPanel | doc_comments 核对回复、解决、筛选、删除、同库重开及绘图历史不变。 |

### 已落实的范围和原计划的开放问题

- P0-1、P0-2 已有[设计断言](src/lib/designBaseline.test.ts)、[背景图与 PDF 冒烟](scripts/smoke/export.mjs)和仓库验证说明。本轮复跑 57 个模板、三种背景摆放、图片内嵌、撤销重做和高密度平铺通过。
- P1-1 使用 [ZIP 工程包](src-tauri/src/engine/file_format.rs)，上限 50 MiB，含清单和资源。[往返测试](scripts/smoke/projects.mjs)覆盖导回与错误回滚。P1-2 [外部图导入](src-tauri/src/engine/drawio/mod.rs)按几何可编辑、样式子集交付，上限 100 页、每页 5,000 个单元、展开后 16 MiB。复杂样例的测量条件见前文。
- P2-3 已有[默认样式和作用范围说明](src/ribbon/DesignDefaults.tsx)。P2-5 已有离线 HTML，在线短链和托管发布继续排除。P3-1 的渐进 JPEG、GIF、WebP、SVG、背景平铺、表格合并与局部样式、二维码标志及配色、类图、状态图和 ER 图均已有实现，格式边界见[导出回归](scripts/smoke/export.mjs)。
- P2-1 已增加「保留原图形」，默认关闭，切换文档后重置。这是本地扩展。六种运算使用相同的几何结果，开启后在最上方所选图形之后插入结果，只选中新轮廓，原图形和端口绑定不变。原计划提出的具体命令名、数据库列名和外部服务方案均不单独计缺口。

## 已知限制和补测范围

- **浏览器证据**。参考版本 15.1.9 的 175 个入口中，172 个有离线回归记录，另核对 18 组专业面板。原先只记 Chrome 的 56 项已补跑 WebKit，对应 14 份入口脚本，见[回归索引](scripts/ref/offline-coverage.tsv)的 browser 列。C 为 Chrome，C/W 为 Chrome 与 WebKit。第 68、158–163 项原测试只覆盖任务入口，真实本机模型限固定样例。第 157 项使用合成画面。不同平台的系统字体、输入法与原生窗口仍要分机复查。
- **数据与图种**。本地数据刷新需重新选文件。表格上限 20 × 20，汇总为静态值。图表最多 100 类、8 个系列。甘特图最多 24 个月、512 项、16 层。数据地图覆盖 34 个省级地区，普通地图城市为点位。矩形房间一门一窗，墙段不会自动闭合。代码图只支持已实现的语法子集。
- **互通与保真**。外部符号缺包时可能回退为矩形，复杂分组与富文本需逐样例比对。图片编辑后保存为静态 PNG。Office 和 Visio 输出多以整页图片呈现，无法逐个编辑图元。详见[多页导出实现](src/lib/exportBook.ts)。
- **性能**。四个按需字形模块仍超过 500 kB。大纸张采用分区补画，密集连线只局部优化。不同设备须分别测量首次打开、峰值内存、手势延迟和掉帧。
- **范围**。触控按用户决定暂缓。第 67、174、175 项为联网图库、在线分享、托管发布，排除在离线验收之外。

## 复查与交付

每次补缺先查本机参考软件的逆向资料及源码映射（索引在 `design/ref/extracted/`），再查 `/Users/chenxing/Documents/work/edraw` 对应实现、测试和样例。记录实际路径、证据边界和采用的行为。只有类名、词条或静态图时明确说明，不推断方法体。独立实现，不引入未授权素材。

交互改动先更新 [设计契约](DESIGN.md)。在 1100 宽和 1454 × 902 窗口核对简中、繁中、英文，画布操作覆盖 Chrome、WebKit 的 SVG 和 GPU。读操作核对页面、选区与历史未变，写操作复查取消、撤销、重做和重开。固定预览 4213 的用户原图只读。

Rust 改动补单测，命令同步注册桌面端和联调桥，并补 IPC 参数与注册测试。类型变化运行 `pnpm bindings:gen` 并提交生成物。界面文案运行 `pnpm i18n:sync` 并核对三语。

运行 `python3 scripts/ref/test_offline_audit.py` 检查索引与回归脚本。每批定向回归及 `pnpm verify` 通过后单独本地提交。最终从干净构建运行 `pnpm verify`、`pnpm smoke`、`EM_VERIFY_PERF=1 pnpm verify`，附平台、样例、结果和未验证范围。

参考核对范围包括本机 `design/ref/extracted/offline-audit.json` 中的图示图表、嵌入图表、连接线和一键布局条目，以及 `/Users/chenxing/Documents/work/edraw/drawio/src/main/webapp/js/grapheditor/` 下的 `Menus.js` 排列子菜单与 `Graph.js` 手动折点处理。索引只证明入口，扇区、间距与折线路径由本项目独立计算。

本轮另查本机索引的表格、图表、钢笔、布尔、文件导出和 AI 条目。对照本地 edraw 的 drawio 工程中 grapheditor/Graph.js 的符号注册与人工折点、grapheditor/Menus.js 的编辑和文件菜单、diagramly/EditorUi.js 的页面操作与放映，以及 next-ai-draw-io/components/model-selector.tsx 的模型可用状态。参考索引未提供方法体，行为证据以上述实测和本项目回归为准。

### macOS 编辑器菜单和大模板落点

参考软件桌面实查文件、编辑、插入三组菜单及空选禁用项。本机 `design/ref/extracted/ui-tree.json` 提供页码、日期、时间线与视图入口清单，未提供方法体。另核对本地 edraw 的 `drawio/src/main/webapp/js/grapheditor/Menus.js` 文件、编辑与缩放命令。后续已在参考端展开系统编辑、视图和窗口菜单。空选时剪切、复制、位置四项、组合两项和一键锁定均不可用。视图含两个放映起点、专注、页宽、整页及 400% 至 25% 八档比例。窗口含最小化、窗口缩放和单文档时置灰的前后文档命令。

本项目独立测试客户端验证左栏拖入菱形只新增一个对象，一步撤销清空。系统菜单打开表格后取消，形状数和历史保持不变。键盘快捷键窗口正常打开，⌘W 仅关闭当前空白标签。见[菜单命令测试](src/editor/macCommands.test.ts)与[菜单切换测试](src/editor/useMacMenu.test.ts)。Chrome、WebKit 在[插入流程](scripts/smoke/insert.mjs)复测时间线、附件角标、页码日期和撤销。另用[左栏素材](scripts/smoke/left-materials.mjs)检查八类拖放，用[符号遍历](scripts/smoke/symbol-placement.mjs)逐项键盘插入和撤销 2340 个符号，检查 48 个图像素材。逐项键盘测试不代表每个符号都做过鼠标拖放。

### 四向直角线箭头

参考软件本机 `design/ref/extracted/ui-tree.json` 的连接线菜单只提供线型清单，不能确定吸附容差。另核对本地 edraw 的 `drawio/src/main/webapp/mxgraph/src/shape/mxConnector.js`，其中 `createMarker` 从相邻两点取方向。实测旧版从底边向下拉 120 pt、横向偏差 −0.4 pt 就会让箭头朝左。新拉和重拖自由端复用已有 8 屏幕像素容差，目标图形连接点优先。按 Alt 或关闭粘附时保留自由坐标。已有长直角线把短于箭头的末端偏移放到中段，避免箭头横转，保留手工折点与避障设置。

macOS 测试客户端原图重开后，末尾偏左的 0.422 pt 移至中段，箭头朝下，两个端点坐标不变。Chrome 和 WebKit 在 1100、1454 宽、三语、SVG 和 GPU 下完成[四向拖线](scripts/smoke/connector-directions.mjs)，检查预览、落位、重拖、箭头尖端和撤销。另跑选中控件、折线编辑、流向跟随及删除回归。Rust 的 `port_wire` 用例覆盖不同缩放、避障开关、重做、精确落点、明确转弯和连接到新图形。


### 多文档窗口切换

本机参考菜单确认上一个、下一个文档的名称与单文档禁用状态。参考索引 `design/ref/extracted/ui-tree.json` 和本地 edraw 的 `drawio/src/main/webapp/js/grapheditor/Menus.js` 可核对显示与缩放，未给出跨文档排序算法。这里与 Ctrl+Tab 共用实际标签顺序并首尾循环。原生菜单保留系统窗口操作。见[原生回调测试](src/editor/useMacMenu.test.ts)、[快捷键与重排测试](src/App.test.tsx)和[窄窗口标签回归](scripts/smoke/doc-tabs.mjs)。Chrome 和 WebKit 已复测文档与标签操作。

### 视图开关与命令搜索

本机参考软件的系统视图菜单到八档显示比例为止，功能区的视图、显示和缩放入口另按 `design/ref/extracted/ui-tree.json` 核对。本地 edraw 的 `drawio/src/main/webapp/js/grapheditor/Menus.js` 在视图中也提供图层、网格、参考线和连接点。保留参考端系统菜单的首组顺序，额外提供显示和更多选项。扩展项不计为参考软件原有命令。

[共享视图开关](src/lib/viewOptions.ts)覆盖 8 项显示及 8 项更多选项。命令搜索补齐嵌套选择、仅框选完全包含对象、路径高亮、页面导航、自定义缩放和放大，背景视图切到设计页。自动扩展沿用设计页的同一条搜索记录。已复测[命令搜索](src/ribbon/RibbonTop.test.tsx)、[页签](src/ribbon/OtherTabs.test.tsx)、[系统命令](src/editor/macCommands.test.ts)。Chrome、WebKit 检查视图显示、页面设置、键盘导航、三级菜单、19 档宽度、流向跟随与删除，以及选择工具。

### 工具下拉、保护和最近命令

本机参考索引 `design/ref/extracted/ui-tree.json` 记录选择、连接线、组合与保护条目。实机编辑菜单另核对空选状态，帮助菜单有键盘快捷键、视频教程、在线客服、图文教程、反馈、新功能。本项目提供快捷键、新功能及本地操作指南，未接入远程服务。另核对本地 edraw 的 `drawio/src/main/webapp/js/grapheditor/Actions.js` 的选择、锁定和组合命令。搜索半选与预设回显属于本项目改进。

[命令搜索](src/ribbon/commandSearch.tsx)与工具下拉共用避障、三项文字设置和 18 项保护，锁定图层不参与。混选支持解除锁定。自由曲线绘制结束保留主按钮图标，重新启用才在菜单中标为当前工具。Chrome、WebKit 三语运行[搜索执行检查](scripts/smoke/search-tools.mjs)，逐项读取引擎结果，验证空选预设不写历史、所选线避障开关、全部保护、清除及撤销恢复。另复测[编辑器](scripts/smoke/editor.mjs)中的素材、样式和默认值。模板与素材按完整名称定位，避免误点同名收藏按钮。

### 插入、设计与统计的二级入口

按参考软件本机 `design/ref/extracted/ui-tree.json` 对照表格、形状、容器、页码、日期、主题、背景和页面设置。另核对本地 edraw 的 `drawio/src/main/webapp/js/grapheditor/Actions.js` 中 pageSetup 与 backgroundColor 打开选择器的方式。索引没有提供搜索的执行逻辑。这里让搜索打开原面板，分体按钮只展开箭头。超链接、附件和注释随选区可用，模板直达左栏。

[二级入口回归](scripts/smoke/search-panels.mjs)覆盖 6 个插入菜单、12 个设计菜单、形状统计窗口。Chrome、WebKit 各跑三语和两种功能区状态，验证搜索后实际展开、窄窗横向边界、Esc 逐级退出和图纸历史不变。见[搜索与最小化测试](src/ribbon/RibbonTop.test.tsx)。

### 格式与排列入口

参考索引 `design/ref/extracted/ui-tree.json` 中字体、字号、加粗、行距、高光、快速样式、填充、线条、阴影与排列逐项匹配。本地 edraw 的 `drawio/src/main/webapp/js/grapheditor/Menus.js` 对应字体与字号，`Actions.js` 对应文字开关和上下标。搜索结果与功能区共用[文字格式动作](src/ribbon/fontGroup.tsx)及[选区限制](src/lib/selectionCaps.ts)。8 项格式命令覆盖空选预设、字号上限、只读选区和已选文字的当前值。

[二级入口回归](scripts/smoke/search-panels.mjs)增加开始页 17 个入口，与上一批合计 36 个。两内核、三语、功能区展开与最小化共 432 次直达和退出，检查操作后页面属性、内容及撤销历史。纯线选区检查路径文字，图形选区检查填充、线条、阴影、位置、翻转、旋转、对齐与大小。全量菜单采集数字见上表。

### 窗口菜单重复注入

本机参考窗口菜单保留最小化、缩放和两个文档切换命令。参考索引与本地 edraw 的 `drawio/src/main/webapp/js/grapheditor/Menus.js` 都没有提供 AppKit 的窗口注册逻辑。测试客户端复现旧版切换两次文档后出现三组 Fill、Center 与 Move & Resize。核对本机 Tauri 的窗口子菜单注册，改为[独立的窗口菜单](src/editor/useMacMenu.ts)，最小化和缩放仍由系统执行，编辑器不再注册重复的关闭窗口快捷键。

更新同一测试客户端后，从首个标签逐个切回原标签，三个标签的形状数依次为 0、5、1。逐次展开窗口菜单均只有四条命令。进入命令搜索时恢复系统编辑菜单，搜索「页面大小」回车直达 A4，Esc 后撤销仍禁用，窗口菜单仍为四条，最后回到开始页。见[切换与语言菜单回归](src/editor/useMacMenu.test.ts)。

### 顶部工具栏和其他搜索路径

本地参考索引 `design/ref/extracted/offline-audit.json` 共 227 条搜索路径。除上述 163 条功能区路径外，按顺序另有 5 条菜单栏操作、26 条顶部工具栏、23 条右侧、6 条底部、3 条图库和 1 条右键菜单。另核对本地 edraw 的 `drawio/src/main/webapp/js/grapheditor/Menus.js` 文件菜单中的导入与导出。自定义快捷栏新增导入和导出，旧索引中的 Bold 也可以选择，初始布局不变。导出菜单在两个位置之间移动，沿用原来的格式与打印动作。右侧保留四个常驻面板，部分参考命令由设计页、视图页和相应图种工具承载。

[快捷栏回归](scripts/smoke/ribbon-quick.mjs)覆盖三语、两种宽度、移到下方、还原、36 步撤销和重做。Mac 测试客户端核对新增项默认未勾选，固定导出后仅一处入口，菜单包含十种导出选项及打印，取消固定恢复原位且撤销仍禁用。Chrome 和 WebKit 补跑侧栏、左栏、图种工作区、平面图、甘特时间轴与表格、表格、图表及三组导出脚本。WebKit 连续执行保护命令时曾先收到 IPC 响应、再恢复焦点，测试等待浏览器完成绘制后重新验证通过。

[离线入口索引](scripts/ref/offline-coverage.tsv)按另一套编号对应 175 个功能，172 个离线入口关联的 21 份浏览器脚本两内核均通过。脚本通过表示所列场景成立，无法由搜索项名称推断每种参数、平台和图形组合都与参考端一致。

### 底栏页面预览与空选样式

实机核对参考软件底栏的页面预览和视图页开关互通，预览带避开右侧面板。空选时仍可浏览三个样式页签，填充选项禁用。本地对照索引第 195–197、218 项和 edraw 工作区的 diagramly/Pages.js 页面标签实现。保留本地页面设置和预览卡片右键菜单。[页面操作](scripts/smoke/page-transfer.mjs)与[侧栏](scripts/smoke/rail-settings.mjs)在 Chrome、WebKit 三语实测，覆盖预览双入口、键盘焦点、跳页菜单、右面板高度和空选样式。另复跑页面设置、选区浮条与画布快捷工具。参考端的页面右键菜单未能从当前窗口读到，未将本地菜单记为逐项相同。

### 图层弹窗与打印

参考软件底栏实机展开图层，核对固定图标、名称、数量、可见、锁定、当前层和打印控件。另查本地参考索引和 edraw 工作区 grapheditor/Dialogs.js 的 LayersWindow。保留本地排序和移入操作，图层可见与打印分别设置。Chrome、WebKit 的[导入图层](scripts/smoke/import-layers.mjs)检查隐藏层计数、固定与点外关闭、解锁和撤销。[打印](scripts/smoke/print.mjs)三语验证四种范围和选区全被排除，Chrome 另用 PDF 检查纸张。未发送到实体打印机。
[命令测试](src-tauri/src/commands/layers.rs)覆盖图层打印设置的撤销、重做、重复设置、存储和重开。Mac 隔离客户端核对空选样式、5 个图元和固定后切换预览，4213 核对 16 个图元和单页菜单。打印开关的持久化及输出规则按本地设计验证，未改参考端图纸。

### 当前页、选区导出与跨图层右键操作

本地参考索引 MainWindow、PageWidget、PagePreviewWidget 中核对选区导出、当前页导出、发送至图层和页面操作，同时参考 edraw 工作区的 grapheditor/Dialogs.js 图层子菜单及 diagramly/Pages.js 页签。参考端页面菜单的项序未获实机确认。项目将图片导出接到当前页签和当前页缩略图，未激活的页面只保留原有另存与转移操作。选区右键直接以选中范围预览导出，单对象可打开属性，多图层可移动选区。

[图片回归](scripts/smoke/image-export.mjs)在 Chrome 和 WebKit 三语核对当前、非当前页签和选区的默认范围与取消，原有多格式下载及尺寸检查通过。[图层回归](scripts/smoke/import-layers.mjs)在两内核从画布右键打开数据面板、核对隐藏层和锁定层禁用、移入默认层并撤销。Mac 隔离客户端从页签实测导出当前页，4213 从当前页缩略图打开导出预览并取消，原图内容和历史不变。

### 图层删除、转移与撤销菜单

本地参考软件的 DeleteLayerDialog 有删除内容、转移到其他层两种选择。对照本地 edraw 工作区 grapheditor/Dialogs.js 的 LayersWindow 和 Editor.js 的撤销处理。参考端图纸未执行删除，保留优先和跨层连线原位脱开是本项目的安全选择。图层操作在快捷栏的撤销与重做菜单中分别命名。

[图层命令](src-tauri/src/commands/layers.rs)验证转入顺序、无效目标、数量变化、锁定、端点与删除保护、一步撤销、重做及重开。[双内核实测](scripts/smoke/import-layers.mjs)覆盖取消、Esc 焦点、内容保留与删除、从历史菜单恢复、重做行名及导入往返。Mac 隔离版对 1 个形状及 4 条线执行新建、移入、取消、转回默认层，再回退三步，SQLite 页面记录逐行一致。4213 的原图默认层 16 个图元、选区和历史保持不变。

### 最小化功能区的键盘焦点与启动图库

参考软件 RibbonWindow 的展开、最小化入口及本地 edraw 工作区 grapheditor/EditorUi.js 的面板切换用于对照。旧版在 Chrome 和 WebKit 键盘执行「整页」后均丢失焦点。修复后[键盘回归](scripts/smoke/ribbon-keyboard.mjs)在每个内核各三种语言、三个窗口尺寸组合，分别验证 180 次展开、退出，另验证普通命令和缩放预设选完回到页签，选区与历史未变。Mac 隔离客户端用回车确认 100%，焦点回到视图，再按 Home 到开始，恢复原有展开偏好。

首次图库读取在会话重挂时去重，卸载时丢弃未完成的请求。应用测试覆盖开发模式的重复挂载和立即卸载，双内核复查加载失败重试、图库筛选、快捷访问、搜索直达、图层历史。全量检查通过，Rust 1673 通过、7 忽略，前端 1473 通过，318 个生成绑定一致。

### 嵌入图表与选中工具复查

参考软件的临时空白图中确认了「插入」图表分体入口，未能进入实际的参数窗。结合本机 FloatEChartWidget、FloatChartWidget、ChartPage 索引和本地 edraw 工作区 grapheditor/Format.js 的线条、颜色和间距控件检查本项目。索引用于定位功能，未据此认定参考端的布局、默认值或其他图表引擎一致。

- 选中后可直达标题和背景、标签、图例、坐标轴与系列。按图种过滤可用设置，重复选择当前图种保留自定义系列和堆叠。临时预览不写回文档。
- 新增独立刻度、轴上下限与分段、柱间距、系列线宽和线型、扇区标签与玫瑰图模式。纵向非百分比图可设左右轴，标题、单位和上下限分开。数据表仍保存原始数值。
- [图表交互回归](scripts/smoke/chart-gallery.mjs)覆盖 22 个图种、三种语言和两种浏览器内核，逐个插入、回编、浮栏修改与两次撤销。另覆盖双轴混合图和小窗口菜单。820 × 366 时旧菜单底部超出 46 像素，修复后可在菜单内滚动到最后一项。
- [渲染回归](src/library/renderChart.test.ts)核对实际 SVG 路径、标题颜色、刻度及单位，[数据回归](src/lib/chartSpec.test.ts)覆盖旧图回读与非法设置。[模板工作区回归](scripts/smoke/catalog-workspaces.mjs)设定 EM_TEMPLATE_TOOLS 后按 1454、960、595 三档宽度检查 57 个模板代表对象的浮栏命中。此项仅说明入口可达。

### 图表数据表与导入复查

参考本地 ChartDataWidget、EditChartDialog 和系列设置索引，并对照本地 edraw 工作区 grapheditor/Menus.js、Format.js 的按当前位置增删行列。数据表支持表内撤销重做、样例数据恢复和行列移动，系列样式、轴侧与单系列类别颜色跟随数据。重导入按名称和同名顺序匹配，所有名称均改变时按位置保留。新增 UTF-8 逗号或制表符 TXT，未扩展到旧版二进制工作簿。[草稿回归](src/lib/chartGridDraft.test.ts)覆盖所有图种和第一百个类别，[交互回归](scripts/smoke/chart-gallery.mjs)另验重排后导入、恢复原序、不合法文件保留草稿与表内历史隔离。图例重名只在显示时编号，原表名称不改。
