# edraw-mage 设计契约（DESIGN.md）

> 面向 coding agent 与人类协作者：**任何 UI 改动前先读本文。** 令牌本体在
> `src/styles/index.css`，本文是契约说明；两者冲突时先改本文再改令牌。
> 视觉基准：参考软件的运行截图（`design/ref/screens/`）与界面树（`design/ref/ax/`）。

## 一、颜色

只允许使用 CSS 变量映射出的 Tailwind 色名（`bg-primary`、`text-muted-foreground` …），禁止手写十六进制色值。

| 令牌 | 色名 | 值 | 用途 |
|---|---|---|---|
| `--primary` | `primary` | `#017fff` | 品牌蓝：选中态文字、主按钮、滑块、页面标签 |
| `--secondary` | `secondary` | `#f2f4f9` | 窗口框架色：标题栏、快捷访问栏、状态栏、首页边栏 |
| `--background` | `background` | `#ffffff` | 功能区、面板、弹窗 |
| `--foreground` | `foreground` | `#191919` | 主文字 |
| `--muted-foreground` | `muted-foreground` | `#515a6e` | 次级文字、分组名 |
| `--accent` | `accent` | `#d9ecff` | 选中底色（列表项、图标按钮） |
| `--border` | `border` | `#e1e1e1` | 分隔线、输入框与卡片边框 |
| `--canvas-workspace` | `canvas-workspace` | `#ecebf1` | 页面外的工作区 |
| `--canvas-paper` | `canvas-paper` | `#ffffff` | 页面 |
| `--canvas-grid` | `canvas-grid` | `#dcdcdc` | 网格线 |
| `--canvas-selection` | `canvas-selection` | `#017fff` | 选中框与缩放手柄 |

## 二、圆角按嵌套层级递减

容器越深圆角越小，同层一致：

- 弹窗 / 浮层最外层：`rounded-xl`；
- 卡片 / 面板：`rounded-lg`；
- 卡片内嵌块 / 输入框 / 按钮：`rounded-md`（按钮实际用 `rounded-md`，4–6px）；
- chip / 圆点：`rounded-sm` 或 `rounded-full`。

**禁止**在深层容器使用比其父容器更大的圆角。

## 三、按钮尺寸契约

`src/components/ui/button.tsx` 的 size 集合是唯一合法档位，禁止任意值尺寸按钮（`h-[Npx]`、行内 `className="h-9"` 覆盖）：

| size | 规格 | 用途 |
|---|---|---|
| `default` | h-8 px-4 | 常规操作 |
| `sm` | h-7 px-3 text-xs | 工具栏 / 紧凑区 |
| `lg` | h-9 px-6 | 主 CTA / 弹窗主按钮 |
| `icon` | h-8 w-8 | 图标按钮 |

顶栏等特殊密度区的图标按钮允许微调，但同一容器内必须一致。

## 四、间距 4px 基数

水平 / 垂直间距取 Tailwind 刻度（`gap-1/1.5/2/3/4/6`）。禁 `p-[13px]` 类任意值；确需破格必须带注释说明来由。

## 五、海拔克制：背景分层优先于阴影

层级表达优先用背景阶梯 + 边框；`shadow-*` 只用于真正漂浮在内容之上的层（弹窗、下拉浮层、toast）。

## 六、编辑器外壳尺寸（按参考软件 1454×902 逻辑点窗口实测）

| 区域 | 尺寸 |
|---|---|
| 标题栏 | 28 |
| 快捷访问栏 + 选项卡行 | 32 |
| 功能区内容 | 80（标题栏到功能区底合计 168） |
| 左侧竖排图标栏 | 宽 44，图标项 32×48 |
| 符号库面板 | 宽 214 |
| 右侧图标条 | 宽 33 |
| 右侧面板 | 宽 361 |
| 状态栏 | 高 32；缩放滑块 96×18 |
| 滚动条 | 15 |

## 七、回归锁

以上契约由 `src/lib/designBaseline.test.ts` 固化（二期接入：圆角刻度、按钮 size 集合、任意值尺寸与色值扫描）。改契约先改本文，再改令牌，最后改锁。
