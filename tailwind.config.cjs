/** @type {import('tailwindcss').Config} */
// 外壳实测尺寸（pt）。名字即区域，改值先改 DESIGN.md。
const shellSizes = {
  "flip-popup": "196px",
  "rotate-popup": "340px",
  "align-popup": "184px",
  "size-popup": "290px",
  "palette-chip": "18px",
  "style-panel": "238px",
  "tool-row": "30px",
  "shape-popup": "180px",
  "text-popup": "192px",
  "connector-popup": "144px",
  "ai-home": "860px",
  "ai-panel": "399px",
  "ai-input": "183px",
  "chrome-title": "36px",
  ribbon: "100px",
  "ribbon-tall": "76px",
  "combo-wide": "150px",
  "gallery": "248px",
  "quick-gallery": "271px",
  "quick-thumb": "31px",
  "search-box": "365px",
  "dialog-w": "720px",
  "dialog-h": "520px",
  "traffic-lights": "78px",
  "start-gap": "55px",
  "start-inset": "25px",
  "hero-search": "750px",
  "cat-icon": "50px",
  "cat-icon-active": "60px",
  "cat-card-h": "52px",
  "thumb-h": "136px",
  rail: "56px",
  library: "216px",
  ruler: "21px",
  scrollbar: "15px",
  "colorstrip": "16px",
  "rail-item": "48px",
  "strip-item": "35px",
  "right-strip": "35px",
  "right-panel": "361px",
  "start-sidebar": "207px",
  "start-btn": "166px",
  hero: "216px",
  "cat-card": "214px",
  "thumb": "216px",
};
// 颜色全部来自 src/styles/index.css 的 CSS 变量（取色自参考软件的运行截图，见 design/ref/screens）。
// 这里只做「变量名 → Tailwind 色名」的映射，不写死色值。
module.exports = {
  content: ["./index.html", "./src/**/*.{ts,tsx}"],
  darkMode: ["selector", ".dark"],
  theme: {
    extend: {
      spacing: { "quick-gap": "9px" },
      screens: { expanded: "1420px" },
      colors: {
        "menu-hover": "hsl(var(--menu-hover))",
        background: "hsl(var(--background))",
        foreground: "hsl(var(--foreground))",
        card: {
          DEFAULT: "hsl(var(--card))",
          foreground: "hsl(var(--card-foreground))",
        },
        popover: {
          DEFAULT: "hsl(var(--popover))",
          foreground: "hsl(var(--popover-foreground))",
        },
        primary: {
          DEFAULT: "hsl(var(--primary))",
          foreground: "hsl(var(--primary-foreground))",
        },
        secondary: {
          DEFAULT: "hsl(var(--secondary))",
          foreground: "hsl(var(--secondary-foreground))",
        },
        muted: {
          DEFAULT: "hsl(var(--muted))",
          foreground: "hsl(var(--muted-foreground))",
        },
        accent: {
          DEFAULT: "hsl(var(--accent))",
          foreground: "hsl(var(--accent-foreground))",
        },
        destructive: {
          DEFAULT: "hsl(var(--destructive))",
          foreground: "hsl(var(--destructive-foreground))",
        },
        border: "hsl(var(--border))",
        input: "hsl(var(--input))",
        ring: "hsl(var(--ring))",
        // 窗口框架与文字层级
        "chrome-title": "hsl(var(--chrome-title))",
        tertiary: "hsl(var(--tertiary))",
        disabled: "hsl(var(--disabled))",
        badge: "hsl(var(--badge))",
        "scrollbar-thumb": "hsl(var(--scrollbar-thumb))",
        // 首页横幅渐变
        hero: {
          from: "hsl(var(--hero-from))",
          mid: "hsl(var(--hero-mid))",
          to: "hsl(var(--hero-to))",
        },
        // 自绘 SVG 图标专用
        icon: {
          blue: "hsl(var(--icon-blue))",
          "blue-light": "hsl(var(--icon-blue-light))",
          ink: "hsl(var(--icon-ink))",
          yellow: "hsl(var(--icon-yellow))",
          orange: "hsl(var(--icon-orange))",
          gray: "hsl(var(--icon-gray))",
          green: "hsl(var(--icon-green))",
          teal: "hsl(var(--icon-teal))",
          purple: "hsl(var(--icon-purple))",
          red: "hsl(var(--icon-red))",
        },
        // 编辑器专用：画布与图形
        canvas: {
          workspace: "hsl(var(--canvas-workspace))",
          paper: "hsl(var(--canvas-paper))",
          grid: "hsl(var(--canvas-grid))",
          selection: "hsl(var(--canvas-selection))",
        },
      },
      borderRadius: {
        // 界面圆角 4–6px（按参考截图实测）
        sm: "0.25rem",
        md: "0.375rem",
        lg: "0.5rem",
        xl: "0.75rem",
      },
      // 外壳实测尺寸（见 DESIGN.md 第六、七节）：同时登记为宽度与高度刻度，避免任意值
      margin: {"start-inset":shellSizes["start-inset"]},
      minWidth: shellSizes,
      fontSize: { menu: ["13px", "18px"] },
      width: shellSizes,
      maxWidth: { "search-box": shellSizes["search-box"] },
      height: shellSizes,
      fontFamily: {
        // 图形内文字用微软雅黑 10pt；macOS 上回落到苹方
        sans: [
          "-apple-system",
          "BlinkMacSystemFont",
          '"Segoe UI"',
          "Roboto",
          '"PingFang SC"',
          '"Microsoft YaHei"',
          '"Helvetica Neue"',
          "Arial",
          "sans-serif",
        ],
        mono: ["ui-monospace", "SFMono-Regular", "Menlo", "Consolas", "monospace"],
      },
    },
  },
  plugins: [],
};
