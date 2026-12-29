import { commandKeys } from "@/lib/shortcuts";
import {
  pasteCaps,
  allowsStyle,
  canEditText,
  clipboardCaps,
  arrangeCaps,
  canMoveToLayer,
  canReorder,
  canSaveSymbol,
  hasSelectableKind,
  selectionCaps,
} from "@/lib/selectionCaps";
import type { AiTask } from "@/lib/types/bindings/AiTask";
import type { TFunction } from "i18next";
import { alignmentTarget, ALIGNMENTS, REORDERS, canArrange } from "@/lib/arrangeCommands";
import type { ArrangeAction } from "@/lib/types/bindings/ArrangeAction";
import { ARROWHEADS, shortcutLabel as arrangeKeys, type ShortcutId } from "@/lib/styleOptions";
import type { ClipboardAction } from "@/lib/types/bindings/ClipboardAction";
import type { ConnectorKind } from "@/lib/types/bindings/ConnectorKind";
import type { PageAction } from "@/lib/types/bindings/PageAction";
import type { Point } from "@/lib/types/bindings/Point";
import type { ElementKindTag } from "@/lib/types/bindings/ElementKindTag";
import type { SceneDto } from "@/lib/types/bindings/SceneDto";
import type { SymbolGroup } from "@/lib/types/bindings/SymbolGroup";

import {
  type ContextMenuEntry,
  type MenuCheckbox,
  menuSeparator,
  type MenuItem,
  type MenuSubmenu,
} from "@/components/ui/ContextMenu";
import { type StyleChange, styleChange, type Tool, type ViewSettings } from "@/lib/editorActions";
import { categoryName, splitSymbolId, symbolName } from "@/lib/symbolNames";

import { type Modifier, shortcutLabel } from "./shortcuts";

/** 翻译函数：i18next 的 `t`（组件里 `useTranslation()` 给的、模块里的 `i18n.t` 都是它）。 */
export type Translate = TFunction;
/** 菜单动作的最小集合：建模型时只管「点了做什么」，不碰编辑器。 */
export interface ElementMenuActions {
  openLayout?: () => void;
  openAi?: (task: Exclude<AiTask, "probe">) => void;
  clipboard: (action: ClipboardAction) => void;
  /** 「粘贴到此处」：把剪贴板内容的包围盒中心放到这个点。 */
  pasteAt: (at: Point) => void;
  openPasteSpecial: () => void;
  remove: () => void;
  editText: () => void;
  arrange: (action: ArrangeAction) => void;
  setStyle: (req: StyleChange) => void;
  openPanel: (panel: "style" | "guide" | "properties" | null) => void;
  openExport?: (kind: "image", scope: "selection") => void;
  moveToLayer?: (layer: string | null, ids: string[]) => void;
  /** 把选中的元素存成「我的库」里的符号；编辑器没有这个能力时不出这一项。 */
  saveSelectionAsSymbol?: () => void;
  /** 打开符号库目录对话框；没有这个动作时不出「打开符号所在的库」。 */
  openLibraryDialog?: () => void;
  /** 打开「超链接」对话框；没有这个动作时不出这一项。 */
  openLinkDialog?: () => void;
  /** 打开「注释」对话框；没有这个动作时不出这一项。 */
  openNoteDialog?: () => void;
  openTooltipDialog?: () => void;
  openAttachments?: () => void;
  /** 进入图片的非破坏裁剪模式；只对单张图片出这一项。 */
  cropImage?: (id: string) => void;
  /** 进入 / 退出组钻取视图。 */
  viewDrill?: (group: string | null) => void;
  /** 内置符号目录：「替换形状」的子菜单照它列。 */
  symbols: SymbolGroup[];
}

export interface ElementMenuContext {
  /** `pick` 返回的场景：选择集已经定下来了（右键落点上的元素没选中就先选中它）。 */
  scene: SceneDto;
  canPaste: boolean;
  /** 右键落点（文档坐标）：「粘贴到此处」用。 */
  at: Point;
  /** 快捷键提示里的主修饰键（⌘ / Ctrl）。 */
  mod: Modifier;
  t: Translate;
  actions: ElementMenuActions;
}

export interface CanvasMenuActions {
  selectAll: () => void;
  openSelectByKind: () => void;
  setTool: (tool: Tool) => void;
  clipboard: (action: ClipboardAction) => void;
  pasteAt: (at: Point) => void;
  openPasteSpecial: () => void;
  /** 按类型选择：只选列出的那几类元素。 */
  selectByKind: (kinds: ElementKindTag[]) => void;
  setView: (patch: Partial<ViewSettings>) => void;
  page: (action: PageAction) => void;
  /** 视图回到居中：平移归零。 */
  recenterView: () => void;
  /** 页面级的排列（分散重叠：没选东西时按整页算）。 */
  arrange: (action: ArrangeAction) => void;
}

export interface CanvasMenuContext {
  scene: SceneDto | null;
  view: ViewSettings;
  /** 当前页开了「自动扩展」。 */
  autoExpand: boolean;
  canPaste: boolean;
  /** 页面上有内容（「页面适应到绘图」才有东西可适应）。 */
  hasContent: boolean;
  at: Point;
  mod: Modifier;
  t: Translate;
  actions: CanvasMenuActions;
  /** 只读查看：改页面的项（自动扩展 / 适应到绘图 / 分散重叠）置灰，其余照常。 */
  readOnly?: boolean;
}

export interface PageMenuContext {
  /** 右键落在第几页的标签上。 */
  index: number;
  pageCount: number;
  /** 这一页所在的分节；没有（或指向已不存在的节）为 null。 */
  section?: { id: string; name: string } | null;
  /** 文档里有没有分节可选「移到分节」。 */
  hasSections?: boolean;
  /** 只读查看：增删 / 复制 / 重命名 / 分节 / 转移 / 移动页面都置灰，保存与导出照常。 */
  readOnly?: boolean;
  actions: {
    page: (action: PageAction) => void;
    transfer?: () => void;
    save?: () => void;
    exportCurrent?: () => void;
    /** 进入这个标签的内联重命名。 */
    rename: () => void;
    /** 打开「新建分节」对话框（给这一页）。 */
    newSection?: () => void;
    /** 打开「移到分节」对话框（给这一页）。 */
    moveSection?: () => void;
    /** 打开「重命名分节」对话框（这一页所在的节）。 */
    renameSection?: () => void;
  };
  t: Translate;
}

function pasteMenu({
  scene,
  actions,
  t,
  mod,
  canPaste,
  at,
}: Pick<CanvasMenuContext, "scene" | "t" | "mod" | "canPaste" | "at"> & {
  actions: Pick<CanvasMenuActions, "clipboard" | "openPasteSpecial" | "pasteAt">;
}): MenuSubmenu {
  return {
    kind: "submenu",
    id: "paste",
    label: t("ribbon.paste"),
    icon: "paste",
    shortcut: shortcutLabel("paste", mod),
    disabled: !canPaste,
    items: [
      {
        kind: "item",
        id: "paste-plain",
        label: t("ribbon.paste"),
        onPick: () => actions.clipboard("paste"),
      },
      {
        kind: "item",
        id: "paste-special",
        label: t("ribbon.clipboard.pasteSpecial"),
        shortcut: commandKeys("pasteSpecial", mod === "⌘"),
        onPick: actions.openPasteSpecial,
      },
      {
        kind: "item",
        id: "paste-here",
        label: t("menu.pasteHere"),
        disabled: !pasteCaps(scene, false).here,
        onPick: () => actions.pasteAt(at),
      },
    ],
  };
}

const CONNECTOR_KINDS: ConnectorKind[] = ["orthogonal", "curved", "straight"];

/** 图形上的右键菜单按右键拾取后的选择集和当前页的图层建模。 */
export function buildElementMenu({
  scene,
  canPaste,
  at,
  mod,
  t,
  actions,
}: ElementMenuContext): ContextMenuEntry[] {
  const selection = scene.selection;
  if (!selection || selection.ids.length === 0) return [];
  const ids = selection.ids;
  const caps = selectionCaps(scene);
  const grouping = arrangeCaps(caps);
  const chosen = caps.items;
  const locked = selection.all_locked ?? caps.allLocked;
  /** 改文档的项置灰的条件：全锁定，或只读查看。出不出「锁定 / 解除锁定」仍按真实的锁定状态算。 */
  const frozen = locked || caps.readOnly;
  const clipboard = clipboardCaps(scene);
  const only = ids.length === 1 ? chosen[0] : undefined;
  const allOf = (...kinds: ElementKindTag[]) =>
    chosen.length > 0 && chosen.every((entry) => (kinds as readonly string[]).includes(entry.kind));
  const arrangeItem = (
    id: string,
    label: string,
    action: ArrangeAction,
    disabled = false,
    key?: ShortcutId,
  ): MenuItem => ({
    kind: "item",
    id,
    label,
    disabled: frozen || disabled,
    shortcut: key
      ? arrangeKeys(key, mod === "⌘")
      : action.kind === "group" || action.kind === "ungroup"
        ? commandKeys(action.kind, mod === "⌘")
        : undefined,
    onPick: () => actions.arrange(action),
  });
  const reorderItems = (): MenuItem[] =>
    REORDERS.map(([order, key, shortcut]) =>
      arrangeItem(
        `reorder-${order}`,
        t(`ribbon.menu.${key}`),
        { kind: "reorder", order },
        !canReorder(scene, order),
        shortcut,
      ),
    );
  const choice = <T extends string>(
    id: string,
    label: string,
    current: T | undefined,
    value: T,
    apply: () => void,
  ): MenuCheckbox => ({ kind: "checkbox", id, label, checked: current === value, onPick: apply });

  const connectorStyle: MenuSubmenu = {
    kind: "submenu",
    id: "connector-style",
    label: t("menu.connectorStyle"),
    icon: "connectorStyle",
    disabled: frozen || !chosen.some((item) => allowsStyle(item, caps.count)),
    items: [
      ...CONNECTOR_KINDS.map((kind) =>
        choice(
          `connector-kind-${kind}`,
          t(`panel.option.connectorKind.${kind}`),
          only?.connector_kind ?? undefined,
          kind,
          () => actions.setStyle(styleChange({ connector_kind: kind })),
        ),
      ),
      menuSeparator,
      {
        kind: "submenu",
        id: "begin-arrow",
        label: t("ribbon.style.beginArrow"),
        items: ARROWHEADS.map(({ value: arrow }) =>
          choice(
            `begin-arrow-${arrow}`,
            t(`panel.option.arrow.${arrow}`),
            only?.begin_arrow ?? undefined,
            arrow,
            () => actions.setStyle(styleChange({ begin_arrow: arrow })),
          ),
        ),
      },
      {
        kind: "submenu",
        id: "end-arrow",
        label: t("ribbon.style.endArrow"),
        items: ARROWHEADS.map(({ value: arrow }) =>
          choice(
            `end-arrow-${arrow}`,
            t(`panel.option.arrow.${arrow}`),
            only?.end_arrow ?? undefined,
            arrow,
            () => actions.setStyle(styleChange({ end_arrow: arrow })),
          ),
        ),
      },
    ],
  };

  const replaceShape: MenuSubmenu = {
    kind: "submenu",
    id: "replace-shape",
    label: t("ribbon.replaceShape"),
    icon: "replaceShape",
    disabled: locked || !grouping.replaceShape,
    items: actions.symbols
      .filter((group) => group.symbols.length > 0)
      .map((group) => ({
        kind: "submenu" as const,
        id: `replace-${group.category}`,
        label: categoryName(t, group),
        items: group.symbols.map((symbol) => ({
          kind: "item" as const,
          id: `replace-${symbol.id}`,
          label: symbolName(t, symbol),
          onPick: () => actions.arrange({ kind: "replace_shape", ...splitSymbolId(symbol.id) }),
        })),
      })),
  };

  return [
    // 剪贴板：全锁定时这些都动不了（锁定的意思就是「别动它」），复制也一样——引擎不复制锁定的元素
    {
      kind: "item",
      id: "cut",
      label: t("ribbon.cut"),
      icon: "cut",
      shortcut: shortcutLabel("cut", mod),
      disabled: !clipboard.cut,
      onPick: () => actions.clipboard("cut"),
    },
    {
      kind: "item",
      id: "copy",
      label: t("ribbon.copy"),
      icon: "copy",
      shortcut: shortcutLabel("copy", mod),
      disabled: !clipboard.copy,
      onPick: () => actions.clipboard("copy"),
    },
    pasteMenu({ scene, actions, t, mod, canPaste, at }),
    {
      kind: "item",
      id: "delete",
      label: ids.length > 1 ? t("menu.deleteCount", { count: ids.length }) : t("menu.delete"),
      icon: "trash",
      shortcut: shortcutLabel("delete", mod),
      disabled: !clipboard.cut,
      onPick: actions.remove,
    },
    menuSeparator,
    // 编辑文字：唯一选中的元素（图形 / 文本框 / 连接线都能带文字）
    only &&
      only.kind !== "image" && {
        kind: "item",
        id: "edit-text",
        label: t("menu.editText"),
        icon: "vectorText",
        disabled: frozen || !canEditText(only),
        onPick: actions.editText,
      },
    // 超链接与注释：作用于整个选择集——链接可以批量设置，注释对话框作用于最后选中的元素
    actions.openLinkDialog && {
      kind: "item",
      id: "link",
      label: t("link.menuLabel"),
      icon: "hyperlink",
      disabled: !grouping.lock,
      onPick: actions.openLinkDialog,
    },
    selection.auto_members != null && {
      kind: "checkbox",
      id: "auto-members",
        label: t("interaction.autoMembers"),
        checked: selection.auto_members,
        disabled: frozen,
      onPick: () => actions.arrange({ kind: "set_auto_members", on: !selection.auto_members }),
    },
    // 布局容器：成员增减、挪动之后自动按横排 / 竖排 / 网格重排
    selection.auto_members != null && {
      kind: "submenu",
      id: "child-layout",
        label: t("interaction.childLayout"),
        disabled: frozen,
      items: [
        ["row", t("interaction.childLayoutRow")],
        ["column", t("interaction.childLayoutColumn")],
        ["grid", t("interaction.childLayoutGrid")],
      ]
        .map(([kind, label]) => ({
          kind: "checkbox" as const,
          id: `child-layout-${kind}`,
          label,
          checked: selection.child_layout?.kind === kind,
          onPick: () =>
            actions.arrange({
              kind: "set_child_layout",
              layout:
                kind === "row"
                  ? { kind: "row", gap: 16 }
                  : kind === "column"
                    ? { kind: "column", gap: 16 }
                    : { kind: "grid", columns: 3, gap: 16 },
            }),
        }))
        .concat([
          {
            kind: "checkbox" as const,
            id: "child-layout-none",
            label: t("interaction.childLayoutNone"),
            checked: selection.child_layout == null,
            onPick: () => actions.arrange({ kind: "set_child_layout", layout: null }),
          },
        ]),
    },
    selection.can_detach &&
      arrangeItem("detach-member", t("interaction.detachMember"), { kind: "detach_member" }),
    !!selection.bound_members &&
      arrangeItem(
        "release-contents",
        t("interaction.releaseContents", { count: selection.bound_members }),
        { kind: "release_contents" },
      ),
    !!selection.members?.length && {
      kind: "submenu",
      id: "pack-container",
      label: t("interaction.pack", { n: selection.members.length }),
      items: [
        ...(selection.bound_members != null
          ? [arrangeItem("bind-contents", t("interaction.bindContents"), { kind: "bind_contents" })]
          : []),
        arrangeItem("fit-container", t("interaction.fitMembers"), {
          kind: "pack_container",
          mode: null,
        }),
        ...(["grid", "layered", "tree_down", "tree_right", "circle"] as const).map((mode) =>
          arrangeItem(
            "pack-" + mode,
            t(`autoLayout.mode.${mode}`),
            { kind: "pack_container", mode },
            selection.members!.length < 2,
          ),
        ),
      ],
    },
    actions.openLayout && {
      kind: "item",
      id: "layout",
      label: t("autoLayout.title"),
      onPick: actions.openLayout,
      disabled: !scene.items.length,
    },
    // 分散重叠：只推开压着的图形，不重排；选区为空时按整页算
    arrangeItem("spread", t("autoLayout.spread"), { kind: "spread" }, !scene.items.length),
    actions.openAi && {
      kind: "submenu",
      id: "local-ai",
      label: t("tabs.ai"),
      items: (
        [
          "agent",
          "edit_selection",
          "diagram",
          "analyze",
          "rewrite",
          "cutout",
          "erase",
          "enhance",
          "ocr",
        ] as const
      ).map((task) => ({
        kind: "item" as const,
        id: "ai-" + task,
        label: t(`ai.task.${task}`),
        disabled:
          task === "edit_selection"
            ? // 只有所选的代码图成员能局部改（流程图、至少一个节点、全部可编辑）时才可点，
              // 别让用户点了才被拒
              frozen || selection.local_edit !== true
            : task === "rewrite"
              ? frozen || !only?.raw_text || only.protection?.text
              : ["cutout", "erase", "enhance", "ocr"].includes(task) &&
                (frozen || only?.kind !== "image"),
        onPick: () => actions.openAi?.(task),
      })),
    },
    actions.openAttachments && {
      kind: "item",
      id: "attachments",
      label: t("ribbon.attachment"),
      icon: "attachment",
      disabled: !grouping.lock,
      onPick: () => actions.openAttachments?.(),
    },
    actions.openNoteDialog && {
      kind: "item",
      id: "note",
      label: t("note.menuLabel"),
      icon: "comment",
      disabled: !grouping.lock,
      onPick: actions.openNoteDialog,
    },
    actions.openTooltipDialog && {
      kind: "item",
      id: "tooltip",
      label: t("tooltip.menuLabel"),
      icon: "comment",
      disabled: !grouping.lock,
      onPick: actions.openTooltipDialog,
    },
    actions.cropImage &&
      only?.kind === "image" && {
        kind: "item",
        id: "crop-image",
        label: t("image.cropMenu"),
        icon: "crop",
        disabled: frozen || !!only.layer_locked,
        onPick: () => actions.cropImage?.(only.id),
      },
    grouping.grouped || (!selection.group_actions && selection.grouped === true)
      ? arrangeItem("ungroup", t("ribbon.menu.ungroup"), { kind: "ungroup" })
      : arrangeItem("group", t("ribbon.menu.group"), { kind: "group" }, !grouping.group),
    ...(() => {
      const group = chosen.find((item) => item.group_id)?.group_id;
      if (!group) {
        return scene.drill && actions.viewDrill
          ? [
              {
                kind: "item" as const,
                id: "exit-group",
                label: t("menu.exitGroup"),
                onPick: () => actions.viewDrill?.(null),
              },
            ]
          : [];
      }
      const collapsed = (scene.page.collapsed_groups ?? []).some(
        (entry) => entry.group_id === group,
      );
      return [
        ...(collapsed
          ? [arrangeItem("expand-group", t("menu.expandGroup"), { kind: "expand_group", group })]
          : [
              arrangeItem("collapse-group", t("menu.collapseGroup"), {
                kind: "collapse_group",
                group,
              }),
            ]),
        ...(scene.drill
          ? actions.viewDrill
            ? [
                {
                  kind: "item" as const,
                  id: "exit-group",
                  label: t("menu.exitGroup"),
                  onPick: () => actions.viewDrill?.(null),
                },
              ]
            : []
          : actions.viewDrill
            ? [
                {
                  kind: "item" as const,
                  id: "enter-group",
                  label: t("menu.enterGroup"),
                  onPick: () => actions.viewDrill?.(group),
                },
              ]
            : []),
      ];
    })(),
    // 只选了连接线：线型 / 箭头
    allOf("connector") && connectorStyle,
    allOf("connector") &&
      !!selection.parallel_count && {
        kind: "submenu",
        id: "separate-lines",
        label: t("menu.separateLines", { count: selection.parallel_count }),
        disabled: frozen,
        items: [8, 16, 24].map((spacing) =>
          arrangeItem(`separate-lines-${spacing}`, t("menu.lineSpacing", { spacing }), {
            kind: "separate_lines",
            spacing,
          }),
        ),
      },
    allOf("connector") &&
      !!selection.can_reset_route &&
      arrangeItem("reset-route", t("menu.resetRoute"), { kind: "reset_route" }),
    {
      kind: "submenu",
      id: "align",
      label: t("ribbon.align"),
      icon: "align",
      disabled: frozen || !grouping.align,
      items: ALIGNMENTS.map(([alignment, key]) =>
        arrangeItem(
          `align-${alignment}`,
          t(`ribbon.menu.${key}`),
          {
            kind: "align",
            alignment,
            target: alignmentTarget(grouping),
          },
          !canArrange(scene, { kind: "align", alignment, target: alignmentTarget(grouping) }),
          key,
        ),
      ),
    },
    {
      kind: "submenu",
      id: "flip",
      label: t("ribbon.flip"),
      icon: "flip",
      disabled: frozen || !grouping.flip,
      items: [
        arrangeItem(
          "flip-horizontal",
          t("ribbon.menu.flipHorizontal"),
          {
            kind: "flip",
            horizontal: true,
          },
          !grouping.flip,
          "flipHorizontal",
        ),
        arrangeItem(
          "flip-vertical",
          t("ribbon.menu.flipVertical"),
          {
            kind: "flip",
            horizontal: false,
          },
          !grouping.flip,
          "flipVertical",
        ),
      ],
    },
    {
      kind: "submenu",
      id: "rotate",
      label: t("ribbon.rotate"),
      icon: "rotate",
      disabled: frozen || !grouping.rotate,
      items: [
        arrangeItem(
          "rotate-right",
          t("ribbon.menu.rotateClockwise"),
          { kind: "rotate", degrees: 90 },
          !grouping.rotate,
          "rotateClockwise",
        ),
        arrangeItem(
          "rotate-left",
          t("ribbon.menu.rotateCounterClockwise"),
          { kind: "rotate", degrees: -90 },
          !grouping.rotate,
          "rotateCounterClockwise",
        ),
      ],
    },
    menuSeparator,
    actions.saveSelectionAsSymbol && {
      kind: "item",
      id: "add-to-library",
      label: t("menu.addToLibrary"),
      icon: "newLibrary",
      disabled: !canSaveSymbol(scene),
      onPick: actions.saveSelectionAsSymbol,
    },
    // 唯一选中的是符号包里的符号：能直接跳到它所在的库
    only?.stencil && actions.openLibraryDialog
      ? {
          kind: "item",
          id: "open-library",
          label: t("menu.openParentLibrary"),
          icon: "predefinedLibrary",
          disabled: false,
          onPick: actions.openLibraryDialog,
        }
      : null,
    menuSeparator,
    ...reorderItems(),
    actions.moveToLayer &&
      (scene.page.layers?.length ?? 0) > 1 && {
        kind: "submenu",
        id: "send-to-layer",
        label: t("menu.sendToLayer"),
        disabled:
          !caps.movableCount || !scene.page.layers?.some((layer) => canMoveToLayer(scene, layer)),
        items: [...(scene.page.layers ?? [])].reverse().map((layer): MenuItem => ({
          kind: "item",
          id: layer.id === null ? "layer-default" : "layer-id-" + layer.id,
          label: layer.id === null ? t("layer.defaultName") : layer.name,
          disabled: !canMoveToLayer(scene, layer),
          onPick: () => actions.moveToLayer?.(layer.id, ids),
        })),
      },
    menuSeparator,
    // 唯一选中且是图形：换成别的形状（位置与尺寸不变）
    only?.kind === "shape" && replaceShape,
    !locked && {
      kind: "item",
      id: "lock",
      label: t("ribbon.menu.lock"),
      icon: "lock",
      shortcut: arrangeKeys("toggleLock", mod === "⌘"),
      disabled: !grouping.lock,
      onPick: () => actions.arrange({ kind: "lock" }),
    },
    (locked || canArrange(scene, { kind: "unlock" })) && {
      kind: "item",
      id: "unlock",
      label: t("ribbon.menu.unlock"),
      icon: "unlock",
      shortcut: locked ? arrangeKeys("toggleLock", mod === "⌘") : undefined,
      disabled: !grouping.lock,
      onPick: () => actions.arrange({ kind: "unlock" }),
    },
    menuSeparator,
    only && {
      kind: "item",
      id: "shape-data",
      label: t("ribbon.dataShapes"),
      onPick: () => actions.openPanel("properties"),
    },
    actions.openExport && {
      kind: "item",
      id: "export-selection",
      label: t("menu.exportSelection"),
      onPick: () => actions.openExport?.("image", "selection"),
    },
    {
      kind: "item",
      id: "format",
      label: t("menu.formatShape"),
      icon: "stylePanel",
      disabled: false,
      onPick: () => actions.openPanel("style"),
    },
  ];
}

/** 画布空白处的右键菜单：工具、粘贴、按类型全选、显示开关、页面与视图。 */
export function buildCanvasMenu({
  scene,
  view,
  autoExpand,
  canPaste,
  at,
  hasContent,
  mod,
  t,
  actions,
  readOnly = false,
}: CanvasMenuContext): ContextMenuEntry[] {
  const toggle = (
    id: string,
    label: string,
    checked: boolean,
    apply: () => void,
    disabled = false,
  ): MenuCheckbox => ({ kind: "checkbox", id, label, checked, disabled, onPick: apply });
  const viewToggle = (
    key: "grid" | "ruler" | "pageBreak" | "guides" | "snap",
    label: string,
  ): MenuCheckbox =>
    toggle(
      `toggle-${key.replace(/[A-Z]/g, (letter) => `-${letter.toLowerCase()}`)}`,
      label,
      view[key],
      () => actions.setView({ [key]: !view[key] }),
    );
  const selectKind = (
    id: string,
    label: string,
    kind: ElementKindTag,
    icon: MenuItem["icon"],
  ): MenuItem => ({
    kind: "item",
    id,
    label,
    icon,
    disabled: !hasSelectableKind(scene, kind),
    onPick: () => actions.selectByKind([kind]),
  });
  return [
    {
      kind: "item",
      id: "select-tool",
      label: t("ribbon.select"),
      icon: "select",
      disabled: false,
      onPick: () => actions.setTool("select"),
    },
    menuSeparator,
    pasteMenu({ scene, actions, t, mod, canPaste, at }),
    menuSeparator,
    {
      kind: "item",
      id: "select-all",
      label: t("ribbon.tools.selectAll"),
      shortcut: shortcutLabel("selectAll", mod),
      disabled: !hasSelectableKind(scene),
      onPick: actions.selectAll,
    },
    selectKind("select-connectors", t("menu.selectAllConnectors"), "connector", "connector"),
    selectKind("select-shapes", t("menu.selectAllShapes"), "shape", "shapes"),
    selectKind("select-texts", t("menu.selectAllTexts"), "text", "vectorText"),
    {
      kind: "item",
      id: "select-by-kind",
      label: t("ribbon.tools.byKind"),
      onPick: actions.openSelectByKind,
    },
    menuSeparator,
    viewToggle("grid", t("ribbon.gridlines")),
    toggle(
      "toggle-auto-expand",
      t("ribbon.autoExpand"),
      autoExpand,
      () => actions.page({ kind: "set_auto_expand", enabled: !autoExpand }),
      readOnly,
    ),
    viewToggle("ruler", t("ribbon.showRuler")),
    viewToggle("pageBreak", t("ribbon.pageBreak")),
    viewToggle("guides", t("ribbon.guides")),
    viewToggle("snap", t("menu.snap")),
    menuSeparator,
    {
      kind: "item",
      id: "fit-to-drawing",
      label: t("ribbon.fitToDrawing"),
      icon: "fitToDrawing",
      disabled: readOnly || !hasContent,
      onPick: () => actions.page({ kind: "fit_to_drawing" }),
    },
    {
      // 分散重叠：没选东西时按整页算，只推开压着的图形
      kind: "item",
      id: "spread",
      label: t("autoLayout.spread"),
      disabled: readOnly || !hasContent,
      onPick: () => actions.arrange({ kind: "spread" }),
    },
    {
      kind: "item",
      id: "recenter",
      label: t("menu.center"),
      icon: "moveAnchor",
      disabled: false,
      onPick: actions.recenterView,
    },
  ];
}

/** 页面标签的右键菜单：新建 / 删除 / 复制 / 重命名 / 左移 / 右移。只读查看时改页面的项全部置灰，
 *  保存 / 导出照常。 */
export function buildPageMenu({
  index,
  pageCount,
  section = null,
  hasSections = false,
  readOnly = false,
  actions,
  t,
}: PageMenuContext): ContextMenuEntry[] {
  const entry = (id: string, label: string, action: PageAction, disabled = false): MenuItem => ({
    kind: "item",
    id,
    label,
    disabled: readOnly || disabled,
    onPick: () => actions.page(action),
  });
  return [
    entry("page-add", t("menu.page.add"), { kind: "add" }),
    entry("page-delete", t("menu.page.delete"), { kind: "delete", index }, pageCount <= 1),
    entry("page-duplicate", t("menu.page.duplicate"), { kind: "duplicate", index }),
    {
      kind: "item",
      id: "page-rename",
      label: t("menu.page.rename"),
      disabled: readOnly,
      onPick: actions.rename,
    },
    ...(actions.newSection
      ? [
          {
            kind: "item" as const,
            id: "page-section-new",
            label: t("menu.page.newSection"),
            disabled: readOnly,
            onPick: actions.newSection,
          },
        ]
      : []),
    ...(actions.moveSection && hasSections
      ? [
          {
            kind: "item" as const,
            id: "page-section-move",
            label: t("menu.page.moveSection"),
            disabled: readOnly,
            onPick: actions.moveSection,
          },
        ]
      : []),
    ...(section && actions.renameSection
      ? [
          {
            kind: "item" as const,
            id: "page-section-rename",
            label: t("menu.page.renameSection"),
            disabled: readOnly,
            onPick: actions.renameSection,
          },
        ]
      : []),
    ...(section
      ? [
          entry("page-section-leave", t("menu.page.leaveSection"), {
            kind: "move_to_section",
            index,
          }),
        ]
      : []),
    ...(actions.save
      ? [
          {
            kind: "item" as const,
            id: "page-save",
            label: t("transfer.savePage"),
            disabled: false,
            onPick: actions.save,
          },
        ]
      : []),
    ...(actions.exportCurrent
      ? [
          {
            kind: "item" as const,
            id: "page-export",
            label: t("menu.exportCurrent"),
            onPick: actions.exportCurrent,
          },
        ]
      : []),
    ...(actions.transfer
      ? [
          {
            kind: "item" as const,
            id: "page-transfer",
            label: t("transfer.title"),
            disabled: readOnly,
            onPick: actions.transfer,
          },
        ]
      : []),
    entry(
      "page-move-left",
      t("menu.page.moveLeft"),
      { kind: "move", index, to: index - 1 },
      index === 0,
    ),
    entry(
      "page-move-right",
      t("menu.page.moveRight"),
      { kind: "move", index, to: index + 1 },
      index >= pageCount - 1,
    ),
  ];
}
