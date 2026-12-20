import type { LucideIcon } from "lucide-react";
import {
  AArrowDown,
  AArrowUp,
  Anchor,
  AppWindow,
  Baseline,
  Bold,
  Box,
  Calendar,
  Camera,
  CaseSensitive,
  ChartColumn,
  ChartGantt,
  ChartLine,
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  ChevronsDown,
  ChevronsLeft,
  ChevronsRight,
  ChevronsUp,
  CircleDot,
  CircleHelp,
  ClipboardPaste,
  Clapperboard,
  Component,
  Contrast,
  Copy,
  Database,
  Download,
  Droplet,
  Eraser,
  Eye,
  EyeOff,
  File,
  FileArchive,
  FileCog,
  FileLock,
  FilePlus,
  Files,
  FolderInput,
  FolderOpen,
  FolderPlus,
  Frame,
  Fullscreen,
  GalleryHorizontal,
  GanttChart,
  Grid3x3,
  Hash,
  Highlighter,
  History,
  Home,
  Image as ImageIcon,
  ImagePlus,
  Import,
  Italic,
  IterationCw,
  LayoutPanelLeft,
  LayoutTemplate,
  Layers,
  Library,
  Link,
  List,
  ListOrdered,
  LockOpen,
  Map as MapIcon,
  Maximize,
  Maximize2,
  Menu,
  MessageSquare,
  MonitorPlay,
  MoreHorizontal,
  MousePointerClick,
  Move,
  MoveHorizontal,
  PaintRoller,
  Paintbrush,
  Palette,
  Paperclip,
  PenTool,
  Pencil,
  Pilcrow,
  Pin,
  Play,
  Plus,
  Proportions,
  QrCode,
  Rows3,
  Ruler,
  Save,
  Scaling,
  Scan,
  Scissors,
  Search,
  Send,
  Settings,
  Settings2,
  Share2,
  Shapes,
  Sigma,
  Sparkles,
  SpellCheck,
  SquareDashed,
  Star,
  Sticker,
  Strikethrough,
  Subscript,
  Sun,
  Superscript,
  Table,
  Trash2,
  Type,
  Underline,
  Undo2,
  Redo2,
  UnfoldVertical,
  User,
  WandSparkles,
  Waypoints,
  Workflow,
  X,
  Zap,
  ZoomIn,
  ZoomOut,
} from "lucide-react";

import { cn } from "@/lib/utils";
import { customIcons, type IconDraw } from "./customIcons";
import { templateIcons } from "./templateIcons";

type IconDef = { lucide: LucideIcon } | { draw: IconDraw };

/**
 * 线性图标：直接取 lucide（同属 24 网格、2px 描边），统一走 icon-ink 色。
 * 自绘双色图标见 customIcons.tsx；首页模板目录的小图标（「全部」与各子分类）见 templateIcons.tsx。
 */
const lucideIcons = {
  // 快捷访问栏与通用
  back: ChevronLeft,
  menu: Menu,
  undo: Undo2,
  redo: Redo2,
  save: Save,
  caretDown: ChevronDown,
  caretUp: ChevronUp,
  chevronRight: ChevronRight,
  chevronsUp: ChevronsUp,
  chevronsDown: ChevronsDown,
  chevronsLeft: ChevronsLeft,
  chevronsRight: ChevronsRight,
  search: Search,
  export: Download,
  share: Share2,
  send: Send,
  settings: Settings,
  themeToggle: Sun,
  close: X,
  plus: Plus,
  more: MoreHorizontal,
  check: Check,
  // 剪切板
  cut: Scissors,
  copy: Copy,
  paste: ClipboardPaste,
  painter: PaintRoller,
  // 字体和段落
  bold: Bold,
  italic: Italic,
  underline: Underline,
  superscript: Superscript,
  subscript: Subscript,
  strike: Strikethrough,
  lineSpacing: UnfoldVertical,
  bullets: List,
  numbering: ListOrdered,
  highlight: Highlighter,
  fontColor: Baseline,
  fontUp: AArrowUp,
  fontDown: AArrowDown,
  // 插入
  page: File,
  pageAdd: FilePlus,
  table: Table,
  template: LayoutTemplate,
  image: ImageIcon,
  chart: ChartLine,
  timeline: GanttChart,
  map: MapIcon,
  mermaid: Workflow,
  container: Box,
  shapePart: Shapes,
  vectorText: Type,
  verticalText: Rows3,
  formula: Sigma,
  symbolFont: Pilcrow,
  pageNumber: Hash,
  date: Calendar,
  hyperlink: Link,
  attachment: Paperclip,
  comment: MessageSquare,
  qr: QrCode,
  // 设计
  beautify: WandSparkles,
  theme: Palette,
  color: Baseline,
  connectorStyle: ChartGantt,
  textStyle: CaseSensitive,
  bgGrid: Grid3x3,
  bgSolid: Contrast,
  bgColor: Paintbrush,
  bgImage: ImagePlus,
  borderTitle: Frame,
  watermark: Droplet,
  autoExpand: Maximize2,
  fitToDrawing: Move,
  orientation: Proportions,
  pageSize: AppWindow,
  jumper: Waypoints,
  unit: Ruler,
  // 视图
  slideshowFirst: MonitorPlay,
  slideshowCurrent: Play,
  slideshowCustom: Clapperboard,
  normalView: LayoutPanelLeft,
  backgroundView: ImageIcon,
  ruler: Ruler,
  pageBreak: Files,
  guides: Pin,
  margins: Frame,
  grid: Grid3x3,
  gridBorder: SquareDashed,
  actionButton: MousePointerClick,
  quickLink: Zap,
  zoomOut: ZoomOut,
  zoomIn: ZoomIn,
  pagePreview: GalleryHorizontal,
  fitWidth: MoveHorizontal,
  fitPage: Maximize,
  pageFit: Scaling,
  // 符号
  newLibrary: FolderPlus,
  predefinedLibrary: Library,
  penTool: PenTool,
  pencil: Pencil,
  moveAnchor: Move,
  addAnchor: Anchor,
  deleteAnchor: Eraser,
  convertAnchor: IterationCw,
  portTool: CircleDot,
  symbolData: Database,
  smartShape: Sparkles,
  saveSymbol: Save,
  // 高级
  historyVersions: History,
  fileRecovery: FileArchive,
  fileEncrypt: FileLock,
  spellCheck: SpellCheck,
  find: Search,
  dataShapes: Database,
  screenshot: Camera,
  // 左侧图标栏
  railTemplate: LayoutTemplate,
  railSymbols: Shapes,
  railText: Type,
  railImage: ImageIcon,
  railIcon: Star,
  railSticker: Sticker,
  railChart: ChartColumn,
  railComponent: Component,
  // 右侧图标条与面板
  guide: CircleHelp,
  layers: Layers,
  pageSettings: FileCog,
  // 图层对话框
  eye: Eye,
  eyeOff: EyeOff,
  unlock: LockOpen,
  intoLayer: FolderInput,
  // 状态栏
  focus: MonitorPlay,
  slideshow: Play,
  pageNav: Scan,
  fitWhole: Fullscreen,
  shapeCount: Layers,
  // 首页
  open: FolderOpen,
  home: Home,
  import: Import,
  options: Settings,
  profile: User,
  help: CircleHelp,
  sparkles: Sparkles,
  // 符号库面板
  manage: Settings2,
  trash: Trash2,
} satisfies Record<string, LucideIcon>;

const registry: Record<string, IconDef> = {
  ...Object.fromEntries(
    Object.entries(lucideIcons).map(([name, icon]) => [name, { lucide: icon }]),
  ),
  ...Object.fromEntries(Object.entries(customIcons).map(([name, draw]) => [name, { draw }])),
  ...Object.fromEntries(Object.entries(templateIcons).map(([name, draw]) => [name, { draw }])),
};

export type IconName =
  keyof typeof lucideIcons | keyof typeof customIcons | keyof typeof templateIcons;

export interface IconProps {
  name: IconName;
  /** 边长（px）。小按钮 16，大按钮 32，左栏 20。 */
  size?: number;
  strokeWidth?: number;
  className?: string;
}

export function Icon({ name, size = 16, strokeWidth = 1.75, className }: IconProps) {
  const def = registry[name];
  const classes = cn("shrink-0 text-icon-ink", className);
  if ("lucide" in def) {
    const LucideIcon = def.lucide;
    return <LucideIcon size={size} strokeWidth={strokeWidth} className={classes} />;
  }
  return (
    <svg
      viewBox="0 0 24 24"
      width={size}
      height={size}
      fill="none"
      stroke="none"
      strokeWidth={1.8}
      strokeLinecap="round"
      strokeLinejoin="round"
      className={classes}
      aria-hidden="true"
    >
      {def.draw()}
    </svg>
  );
}
