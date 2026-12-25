import { useLayoutEffect } from "react";
import { useTranslation } from "react-i18next";
import { isTauri } from "@tauri-apps/api/core";
import { CheckMenuItem, Menu, MenuItem, PredefinedMenuItem, Submenu } from "@tauri-apps/api/menu";
import type { EditorActions } from "@/lib/editorActions";
import { macCommands, type MacBranch, type MacCommand, type MacExtras } from "./macCommands";
import { isMacPlatform } from "./shortcuts";

type Model = ReturnType<typeof macCommands>;
type Node = MacCommand | MacBranch;
function entries(m: Model) {
  const result: Node[] = [];
  function add(item: Node | null) {
    if (!item) return;
    result.push(item);
    if ("children" in item) item.children.forEach(add);
  }
  [m.file, m.edit, m.insert, m.view, m.help, m.window].forEach(add);
  return result;
}

function systemEditing() {
  return (
    !!document.activeElement?.closest(
      "input, textarea, select, [contenteditable], [data-layers-dialog], [data-comments], [data-shape-data]",
    ) || !!document.querySelector('[role="dialog"][aria-modal="true"], [data-context-menu]')
  );
}

// macOS 菜单属于整个应用。各文档复用原生句柄，回调只按固定菜单顺序查当前文档的动作。
let current: { model: Model; rows: Node[] } | undefined;
let system: Menu | undefined;
let built: Awaited<ReturnType<typeof build>> | undefined;
let installed = false;
let pending = false;
let syncing = false;
let suspended = false;
const canvasActive = () => !!current && !suspended && !systemEditing();
// 反复安装带系统窗口标识的同一个子菜单时，AppKit 每次都会再插入一组窗口排列项。
// 独立子菜单仍使用系统原生动作。编辑时不注册 CloseWindow，避免抢走文档的 ⌘W。
async function replaceWindow(menu: Menu, original: Submenu, text: string, labels?: Model["windowLabels"]) {
  const minimize = await PredefinedMenuItem.new({ item: "Minimize", text: labels?.minimize });
  const zoom = await PredefinedMenuItem.new({ item: "Maximize", text: labels?.zoom });
  const submenu = await Submenu.new({ text, items: [minimize, zoom] });
  if (!labels) await submenu.append([{ item: "Separator" }, { item: "CloseWindow" }]);
  await menu.remove(original);
  // 以帮助菜单为最后一项。编辑器此时尚未加入插入菜单。
  await menu.insert(submenu, 4);
  return { submenu, minimize, zoom };
}

async function build(model: Model) {
  const menu = await Menu.default();
  const [, file, edit, view, originalWindow, help] = await menu.items();
  if (!(
    file instanceof Submenu &&
    edit instanceof Submenu &&
    view instanceof Submenu &&
    originalWindow instanceof Submenu &&
    help instanceof Submenu
  ))
    throw new Error("Unexpected macOS menu");
  let labels = model.windowLabels;
  const { submenu: win, minimize, zoom } = await replaceWindow(menu, originalWindow, model.window.label, labels);
  const slots: {
    handle: MenuItem | CheckMenuItem | Submenu;
    label: string;
    disabled: boolean;
    checked?: boolean;
  }[] = [];
  async function create(
    node: Node | null,
    parent?: Submenu,
  ): Promise<MenuItem | CheckMenuItem | Submenu | { item: "Separator" }> {
    if (!node) return { item: "Separator" };
    const index = slots.length;
    if ("children" in node) {
      const handle = parent ?? (await Submenu.new({ text: node.label }));
      if (parent) await handle.setText(node.label);
      slots.push({ handle, label: node.label, disabled: false });
      const list = [];
      for (const child of node.children) list.push(await create(child));
      if (handle === win) await handle.append(list);
      else await handle.insert(list, 0);
      return handle;
    }
    const checkable = node.checked !== undefined;
    const opts = {
      accelerator: node.accelerator,
      text: node.label,
      enabled: !node.disabled,
      action: () => {
        const latest = current?.rows[index];
        if (latest && "run" in latest && !latest.disabled && canvasActive()) latest.run();
        // 原生复选项会自行反转，重新按引擎结果回显（含再次点击同一比例）。
        if (checkable) {
          slots[index].checked = undefined;
          schedule();
        }
      },
    };
    const handle =
      node.checked === undefined
        ? await MenuItem.new(opts)
        : await CheckMenuItem.new({ ...opts, checked: node.checked });
    slots.push({ handle, label: node.label, disabled: !!node.disabled, checked: node.checked });
    return handle;
  }
  // 默认的文件菜单包含关闭窗口，与文档的 ⌘W 冲突。窗口菜单仍保留系统命令。
  await menu.remove(file);
  await menu.insert(await create(model.file), 1);
  await menu.remove(edit);
  await menu.insert([await create(model.edit), await create(model.insert)], 2);
  await create(model.view, view);
  await create(model.help, help);
  await create(model.window, win);
  return {
    menu,
    async update(next: NonNullable<typeof current>) {
      const names = next.model.windowLabels;
      if (labels.minimize !== names.minimize) await minimize.setText(names.minimize);
      if (labels.zoom !== names.zoom) await zoom.setText(names.zoom);
      labels = names;
      await Promise.all(
        next.rows.map(async (row, i) => {
          const slot = slots[i];
          if (slot.label !== row.label) {
            await slot.handle.setText(row.label);
            slot.label = row.label;
          }
          if ("run" in row) {
            if (slot.disabled !== !!row.disabled) {
              await slot.handle.setEnabled(!row.disabled);
              slot.disabled = !!row.disabled;
            }
            if (slot.handle instanceof CheckMenuItem && slot.checked !== row.checked) {
              await slot.handle.setChecked(!!row.checked);
              slot.checked = row.checked;
            }
          }
        }),
      );
    },
  };
}

// 顺序切换，防止快速切文档、连续进出输入框时，旧异步结果盖过新菜单。
async function reconcile() {
  if (current && canvasActive()) {
    built ??= await build(current.model);
    if (!current || !canvasActive()) return;
    await built.update(current);
    if (installed || !canvasActive()) return;
    const previous = await built.menu.setAsAppMenu();
    installed = true;
    if (system) await previous?.close();
    else {
      system = previous ?? (await Menu.default());
      const win = (await system.items())[4];
      if (win instanceof Submenu) await replaceWindow(system, win, await win.text());
    }
  } else if (installed && system) {
    const previous = await system.setAsAppMenu();
    installed = false;
    await previous?.close();
  }
}
function schedule() {
  pending = true;
  if (syncing) return;
  syncing = true;
  void (async () => {
    try {
      while (pending) {
        pending = false;
        try {
          await reconcile();
        } catch (error) {
          console.warn("macOS menu", error);
        }
      }
    } finally {
      syncing = false;
    }
  })();
}

export function useMacMenu(actions: EditorActions, extras: MacExtras, inactive: boolean) {
  const { t } = useTranslation();
  const enabled = isTauri() && isMacPlatform();
  useLayoutEffect(() => {
    if (!enabled) return;
    const focus = () => queueMicrotask(schedule);
    document.addEventListener("focusin", focus);
    document.addEventListener("focusout", focus);
    return () => {
      document.removeEventListener("focusin", focus);
      document.removeEventListener("focusout", focus);
      current = undefined;
      schedule();
    };
  }, [enabled]);
  useLayoutEffect(() => {
    if (!enabled) return;
    suspended = inactive || !!actions.scene?.gesture_token;
    // 手势帧可能省略日期示例。保持菜单不动，回调由 suspended 阻止。
    if (actions.scene?.gesture_token) return;
    if (!actions.scene) current = undefined;
    else if (!suspended) {
      const model = macCommands(actions, t, extras);
      current = { model, rows: entries(model) };
    }
    schedule();
  });
}
