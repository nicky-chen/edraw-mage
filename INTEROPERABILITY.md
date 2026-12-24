# 文件互通实测

使用 macOS、Chrome 和 WebKit 的临时数据库。固定样例为 [flow.drawio](src-tauri/src/engine/drawio/fixtures/flow.drawio) 的「订单」「复核」两页。需要继续编辑图元、连线和分页时请保留工程副本。

| 格式 | 方向 | 可继续编辑的内容 | 实测与边界 |
| --- | --- | --- | --- |
| .emage | 读取、保存、另存 | 本应用的原生图元、文字、端点、关系、图层和资源 | 下载后导回，改动后撤销、重启，核对多页、背景资源去重、受保护副本和错误回滚。撤销栈属于编辑会话 |
| .drawio / mxGraph XML | 导入 | 支持的几何、文字、连接点、连线、图片、层 | 多页及压缩输入可编辑。复杂标记会简化，图片标签可拆成独立文本，未安装且无对应库的符号回退，外部图片地址不联网。保存使用 .emage |
| .svg | 当前页导出、图片置入 | 独立矢量文件可以在外部编辑路径，置入后是一个图片对象 | 导出根尺寸 600 × 450 pt，回读 800 × 600 px。内嵌资源。阅读器字体可影响文字外观 |
| .emf | 当前页导出 | 整页位图 | 核对文件头、长度、位图及独立渲染，阅读器可另选纸型 |
| .docx / .pptx | 多页导出 | 每页一张图片，可操作图片 | 两张 Word 行内图片、两张幻灯片各一张 PNG，版式按目标纸型或幻灯片适配 |
| .xlsx | 多页导出，支持另行读取表格数据 | 工作表中的文字单元格、整页图片 | 两个同名页签，各一张图，读取首表多行文字、改写第二表 B3 后另存重开，图片不会随单元格重绘 |
| .vsdx | 多页导出 | 每页一张 PNG，整图可选 | 逐页解包检查 ForeignData。LibreOffice 25.8.3 转 Draw 后保留两张图片及各自宽高，转 PDF 时两页统一为第二页纸型。无原生 Visio 连接关系 |
| .dxf | 当前页导出 | CAD 线稿 | ezdxf 1.4.2 读取与审计。保留轮廓线，不含其他页面与流程连接语义 |
| .html | 多页导出 | 离线浏览 | 两页内嵌图片，按页名切换，无网络请求 |
| PDF、PNG、JPG、GIF | 输出，图片也可置入 | 版面或像素 | 分别核验文字与水印、透明背景和尺寸、指定页面范围、动图解码。PDF 与打印走独立输出路径 |

## 复验

构建可运行的联调桥及前端后，在项目根目录执行下列检查。独立读取需要 Python 的 Pillow、python-docx、python-pptx、openpyxl，以及 PATH 下的 soffice、pdfinfo、pdftoppm。脚本为每轮创建独立 LibreOffice 配置，逐页检查非空渲染并允许纸面测量有 2 pt 取整误差。未设置 EM_OFFICE_PYTHON 时只跑基础下载、结构、回插与工程往返。

```sh
EM_OFFICE_PYTHON="$(command -v python3)" node scripts/smoke/projects.mjs
EM_BROWSER=webkit EM_OFFICE_PYTHON="$(command -v python3)" node scripts/smoke/projects.mjs
```

其他固定用例在 [scripts/smoke](scripts/smoke/) 的 protected-project、import-images、import-layers、import-nested、import-symbols、industry-import、import-bpmn、layout-imports、export、dxf、gif、image-export 和 print。检查打印预览不向物理打印机发任务。上述第三方验证限于列出的独立工具，未在微软桌面应用中验收。
