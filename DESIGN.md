# edraw-mage 设计契约（DESIGN.md）

> 面向 coding agent 与人类协作者：**任何 UI 改动前先读本文。** 令牌本体在
> `src/styles/index.css`，本文是契约说明；两者冲突时先改本文再改令牌。
> 视觉基准：参考软件的运行截图（`design/ref/screens/`）与界面树（`design/ref/ax/`）；
> 下文尺寸均为逻辑点（pt），由截图像素 ÷ 0.88 与界面树坐标实测。

## 一、颜色

只允许使用 CSS 变量映射出的 Tailwind 色名（`bg-primary`、`text-muted-foreground` …），禁止手写十六进制色值。

| 令牌 | 色名 | 值 | 用途 |
|---|---|---|---|
| `--primary` | `primary` | `#017fff` | 品牌蓝：选中态文字与下划线、主按钮、滑块、页面标签 |
| `--secondary` | `secondary` | `#f2f4f9` | 框架色：快捷访问栏、状态栏、首页边栏 |
| `--chrome-title` | `chrome-title` | `#e0e2e5` | 标题栏（比框架色略深） |
| `--background` | `background` | `#ffffff` | 功能区、左栏、符号库、右侧面板、首页内容区 |
| `--foreground` | `foreground` | `#191919` | 主文字 |
| `--muted-foreground` | `muted-foreground` | `#515a6e` | 次级文字 |
| `--tertiary` | `tertiary` | `#8f8f8f` | 弱文字：功能区组名、标尺数字 |
| `--disabled` | `disabled` | `#bababa` | 不可用状态的图标与文字 |
| `--accent` | `accent` | `#d9ecff` | 选中底色（列表项、图标按钮） |
| `--border` | `border` | `#e1e1e1` | 分隔线、输入框与卡片边框 |
| `--scrollbar-thumb` | `scrollbar-thumb` | `#d2d2d2` | 滚动条滑块 |
| `--badge` | `badge` | `#f28b2b` | 首页「NEW」角标底色 |
| `--hero-from/mid/to` | `hero-*` | `#4bc0fc` → `#3aa0fe` → `#4186ff` | 首页横幅横向渐变 |
| `--icon-blue` | `icon-blue` | `#2b84f6` | 自绘图标主色 |
| `--icon-blue-light` | `icon-blue-light` | `#cfe3ff` | 自绘图标浅色填充 |
| `--icon-ink` | `icon-ink` | `#3d4655` | 自绘图标 / 线性图标描边色 |
| `--icon-yellow` / `--icon-orange` | `icon-yellow` / `icon-orange` | `#f7c443` / `#f28b2b` | 自绘图标点缀色 |
| `--icon-gray` | `icon-gray` | `#b5bcc6` | 自绘图标次要色 |
| `--canvas-workspace` | `canvas-workspace` | `#ecebf1` | 页面外的工作区 |
| `--canvas-paper` | `canvas-paper` | `#ffffff` | 页面 |
| `--canvas-grid` | `canvas-grid` | `#dcdcdc` | 网格线 |
| `--canvas-selection` | `canvas-selection` | `#017fff` | 选中框与缩放手柄 |

图标色只用于 SVG 图形内容（`fill-icon-*` / `stroke-icon-*`；图标组件内部可用 `text-icon-ink` 设 `currentColor`），各处内联的 SVG 图形同样适用。界面的文字、背景、边框不得使用图标色——需要新配色时先在 `:root` 加语义令牌（如 `--badge`），再映射到 `tailwind.config.cjs`。

## 二、圆角按嵌套层级递减

容器越深圆角越小，同层一致：

- 首页横幅：左上角 `rounded-tl-lg`；
- 弹窗 / 浮层最外层：`rounded-xl`（12px）；
- 卡片 / 面板 / 首页主按钮：`rounded-lg`（8px）；
- 卡片内嵌块 / 输入框 / 按钮 / 功能区按钮：`rounded-md`（6px）；
- chip / 圆点 / 色块：`rounded-sm`（4px）或 `rounded-full`。

刻度本体在 `tailwind.config.cjs` 的 `borderRadius`：sm 0.25rem / md 0.375rem / lg 0.5rem / xl 0.75rem；禁止 `rounded-[Npx]` 任意值圆角。

**禁止**在深层容器使用比其父容器更大的圆角。

## 三、按钮尺寸契约

`src/components/ui/button.tsx` 的 size 集合是唯一合法档位，禁止任意值尺寸按钮（`h-[Npx]`、行内 `className="h-9"` 覆盖）：

| size | 规格 | 用途 |
|---|---|---|
| `default` | h-8 px-4 | 常规操作 |
| `sm` | h-7 px-3 text-xs | 工具栏 / 紧凑区 |
| `lg` | h-9 px-6 | 主 CTA / 弹窗主按钮 |
| `icon` | h-8 w-8 | 图标按钮 |

功能区按钮、左栏图标项、状态栏控件属于「工具条控件」，由各自组件固定规格（见第七、八节），不走 `Button` 的 size。顶栏等特殊密度区的图标按钮允许微调，但同一容器内必须一致。

## 四、间距 4px 基数

水平 / 垂直间距取 Tailwind 刻度（`gap-1/1.5/2/3/4/6`）。禁 `p-[13px]` 类任意值；确需破格必须带注释说明来由（参考软件实测值除外，实测值以常量形式写在组件顶部）。

## 五、海拔克制：背景分层优先于阴影

层级表达优先用背景阶梯 + 边框；`shadow-*` 只用于真正漂浮在内容之上的层（弹窗、下拉浮层、toast）与画布上的页面——幻灯片演示里放大的那一页同样是「画布上的页面」（`shadow-md`），其余位置一律不用阴影。

## 六、编辑器外壳尺寸（实测，窗口 1454×902）

| 区域 | 尺寸 |
|---|---|
| 标题栏 | 高 36；文档标签宽约 157、上圆角 4，下沿与快捷访问栏相接 |
| 快捷访问栏 + 选项卡行 | 高 32；搜索框 365×24；选项卡文字 12、选中项蓝色文字 + 2px 下划线 |
| 功能区内容 | 高 100，下边框 1 |
| 左侧竖排图标栏 | 宽 44，白底，右边框 1；图标项 32×48（x=12，间距 16） |
| 符号库面板 | 宽 226；内容宽 184；底部主按钮 184×32 |
| 标尺 | 厚 21（画布顶部与左侧） |
| 滚动条 | 15 |
| 取色色带 | 高 16，位于画布底部、水平滚动条下方；色块 8 宽 |
| 右侧图标条 | 宽 33，白底，左边框 1；图标项 33×35 |
| 右侧面板 | 宽 361，白底，左边框 1；标签行 32，两个等宽标签 |
| 状态栏 | 高 32；缩放滑块 96×18；右侧控件间距 8–10，右边距 16 |

从上到下：标题栏 / 快捷访问栏 / 功能区 合计 168；画布列自上而下：标尺 + 工作区 / 水平滚动条 15 / 取色色带 16；最底为状态栏 32。

## 七、首页尺寸（实测，同一窗口）

| 区域 | 尺寸 |
|---|---|
| 边栏 | 宽 207，框架色；主按钮宽 166（左右边距约 20），走 `Button` 的 `lg` 档高 36（参考实测高 41，是否增设档位待视觉验收后定） |
| 横幅 | 顶部距标题栏 55，高 216，右边距 25；搜索框 750×40 居中；分类圆形图标直径 50，选中项外环 60 |
| 分类卡片 | 214×52，5 列，列距 28（`gap-x-7`）、行距 16（`gap-y-4`）；选中项 1.5px 品牌蓝边框 |
| 模板缩略图 | 216×136，1px 边框 |

## 八、功能区控件规格

| 控件 | 规格 |
|---|---|
| 大按钮 | 图标 32 + 下方 12 号标签；整体约 48×58；右上角 8px 灰色下拉箭头（仅有下拉的按钮） |
| 小按钮 | 图标 16 + 12 号文字，一行；高 24 |
| 分组 | 左右内边距 8，组间 1px 竖分隔线；组名 12 号弱文字居中贴底；右下角对话框启动器 10×10 |
| 选中 / 悬停 | 选中：`bg-accent` + 品牌蓝文字；悬停：`bg-secondary` |
| 不可用 | 图标与文字用 `disabled` 色 |
| 画廊 | 可视宽 240（`w-gallery`，约五个缩略图），其余横向滚动；右侧上下箭头各滚一格，不显示滚动条 |
| 下拉框 | 高 24、字号 12、1px 边框；窄的（字号）宽 56（`w-14`），宽的（字体）宽 150（`w-combo-wide`）；点开是 `listbox` 浮层 |
| 对话框 | 720×520（`w-dialog-w` / `h-dialog-h`），最外层 `rounded-xl`；允许 `shadow-lg` 的界面层只有对话框、功能区下拉菜单浮层（`ribbon/RibbonMenu.tsx`，fixed 定位）与编辑器的错误提示横幅（`editor/ErrorBanner.tsx`） |

## 九、回归锁

以上契约由 `src/lib/designBaseline.test.ts` 固化（圆角刻度、按钮 size 集合、任意值尺寸与色值扫描、外壳尺寸常量）。改契约先改本文，再改令牌，最后改锁。
