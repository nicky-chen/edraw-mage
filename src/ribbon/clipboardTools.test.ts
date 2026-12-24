import { describe, expect, it } from "vitest";
import { clipboardCaps, pasteCaps } from "@/lib/selectionCaps";
import { commandKeys } from "@/lib/shortcuts";
import { brushState, toggleBrush } from "./clipboardTools";
import { makeActions, testScene } from "./testActions";

describe("剪贴板入口", () => {
  it("分开系统可读、内部图形和没有文档三种状态", () => {
    const scene = testScene();
    scene.doc.can_paste = false;
    expect(pasteCaps(scene, false)).toEqual({ paste: false, here: false });
    expect(pasteCaps(scene, true)).toEqual({ paste: true, here: false });
    scene.doc.can_paste = true;
    expect(pasteCaps(scene, false)).toEqual({ paste: true, here: true });
    expect(pasteCaps(null, true)).toEqual({ paste: false, here: false });
  });

  it("锁定来源可取样，取消锁定刷无需选中目标", () => {
    const scene = testScene({ selection: { ids: ["e1"], all_locked: true } });
    const actions = makeActions({ scene, formatBrushLocked: false });
    expect(clipboardCaps(scene)).toEqual({ copy: false, cut: false });
    toggleBrush(actions);
    expect(actions.armFormatBrush).toHaveBeenCalledOnce();
    const empty = makeActions({ scene: testScene({ selection: null }), formatBrushLocked: false });
    expect(brushState(empty).available).toBe(false);
    toggleBrush(empty);
    expect(empty.armFormatBrush).not.toHaveBeenCalled();
    toggleBrush({ ...empty, formatBrushLocked: true });
    expect(empty.cancelFormatBrush).toHaveBeenCalledOnce();
  });

  it("选择性粘贴和普通粘贴的提示能区分平台", () => {
    expect(commandKeys("paste", false)).toBe("Ctrl+V");
    expect(commandKeys("pasteSpecial", false)).toBe("Ctrl+Alt+V");
    expect(commandKeys("pasteSpecial", true)).toBe("⌥⌘V");
    expect(commandKeys("copy", true)).toBe("⌘C");
  });
});
