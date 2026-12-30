import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fireEvent, render, screen, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const { mocks } = vi.hoisted(() => ({
  mocks: {
    templateCatalog: vi.fn<typeof TemplateCatalogFn>(() => Promise.resolve(catalogOf())),
  },
}));

vi.mock("@/lib/ipc", () => ({
  IpcError: class IpcError extends Error {
    code: string;
    constructor(code: string, message: string) {
      super(message);
      this.code = code;
    }
  },
  templateCatalog: mocks.templateCatalog,
}));

import { Icon, type IconName } from "@/components/icons/Icon";
import { changeLanguage } from "@/i18n";
import type { templateCatalog as TemplateCatalogFn } from "@/lib/ipc";
import type { TemplateCatalog } from "@/lib/types/bindings/TemplateCatalog";
import { StartPage } from "./StartPage";
import {
  CATEGORY_ICONS,
  SUBCATEGORY_ICONS,
  categoryIcon,
  subcategoryIcon,
} from "./subcategoryIcons";

/**
 * 首页模板目录的图标：引擎目录（registry.rs）里的每个分类、每个子分类都有自己的一张图，
 * 首页渲染出来的就是映射里的那张。标识直接从引擎目录的源文件与语言包里读，不另抄清单——
 * 目录里加了子分类却没补图标、或者映射里留着重命名前的旧标识，都在这里露馅。
 */

const read = (rel: string) => readFileSync(resolve(process.cwd(), rel), "utf8");

const registry = read("src-tauri/src/engine/templates/registry.rs");
const zh = JSON.parse(read("src/i18n/locales/zh.json")).start as {
  category: Record<string, string>;
  sub: Record<string, string>;
};

/** 目录里的一个分类：标识与它的子分类标识。 */
interface Category {
  id: string;
  subs: string[];
}

/** 引擎给每个分类在最前面加的汇总子分类，不写在 registry.rs 里。 */
const ALL = "all";
/** 每个分类的子分类卡片：「全部」在最前，其余照目录顺序。 */
const subcategoryIds = (category: Category) => [ALL, ...category.subs];

/**
 * 从 registry.rs 的 `CATEGORIES` 里读出分类 → 子分类的标识（保持目录顺序）。
 * 只认 `Category { id: "…" }` / `Sub { id: "…" }` 这两个字面量：结构体定义里 `id` 前面还有可见性修饰，不会误配。
 */
function parseRegistry(): Category[] {
  const block = registry.slice(registry.indexOf("const CATEGORIES"));
  const starts = [...block.matchAll(/\n\s*Category\s*\{\s*id:\s*"([^"]+)"/g)];
  return starts.map((match, index) => {
    const body = block.slice(match.index ?? 0, starts[index + 1]?.index ?? block.length);
    const subs = [...body.matchAll(/\n\s*Sub\s*\{\s*id:\s*"([^"]+)"/g)].map((sub) => sub[1]);
    return { id: match[1], subs };
  });
}

const CATEGORIES = parseRegistry();
/** 全库的子分类标识（目录保证全库唯一，这里再去一次重以免万一）。 */
const SUBCATEGORIES = [...new Set(CATEGORIES.flatMap(subcategoryIds))];

/** 一张模板替身：标识带着所属子分类，页面按标识显示名称，方便在网格里认出来。 */
const templateOf = (sub: string) => ({
  id: `tpl_${sub}`,
  width: 842,
  height: 595,
  thumbnail: "<rect/>",
});

/** 把分类铺成目录条目：「全部」是其余子分类模板的并集（与引擎搭目录的规则一致），每个子分类一张模板。 */
function categoryOf(id: string, subs: string[]): TemplateCatalog["categories"][number] {
  return {
    id,
    subcategories: [
      { id: ALL, templates: subs.map(templateOf) },
      ...subs.map((sub) => ({ id: sub, templates: [templateOf(sub)] })),
    ],
  };
}

/** 模板目录替身：照引擎目录铺开。横幅只摆有模板的分类，所以每个分类都得有模板。 */
function catalogOf(): TemplateCatalog {
  return {
    categories: CATEGORIES.map((category) => categoryOf(category.id, category.subs)),
  };
}

describe("模板目录的图标映射", () => {
  it("自检：确实从 registry.rs 读出了目录（分类带子分类，标识是合法的小写标识）", () => {
    expect(CATEGORIES.length).toBeGreaterThanOrEqual(8);
    expect(CATEGORIES[0]?.id).toBe("featured");
    expect(CATEGORIES[1]?.id).toBe("flowchart");
    for (const category of CATEGORIES) {
      expect(category.subs.length, `${category.id} 没有子分类`).toBeGreaterThanOrEqual(4);
    }
    for (const id of [...CATEGORIES.map((category) => category.id), ...SUBCATEGORIES]) {
      expect(id).toMatch(/^[a-z][a-z0-9_]*$/);
    }
    // 子分类里没有谁把「全部」写进了目录（它是搭目录时自动加的）
    expect(CATEGORIES.flatMap((category) => category.subs)).not.toContain(ALL);
  });

  it("语言包与引擎目录对得上：分类、子分类的标识一一对应", () => {
    const sorted = (ids: string[]) => [...ids].sort();
    expect(sorted(Object.keys(zh.category))).toEqual(sorted(CATEGORIES.map((c) => c.id)));
    expect(sorted(Object.keys(zh.sub))).toEqual(sorted(SUBCATEGORIES));
  });

  it("每个分类都有专属图标：分类之间不重复，也不和子分类共用", () => {
    const ids = CATEGORIES.map((category) => category.id);
    const icons = ids.map((id) => CATEGORY_ICONS[id]);
    for (const [index, id] of ids.entries()) {
      expect(icons[index], `分类 ${id} 没有登记图标`).toBeDefined();
    }
    expect(new Set(icons).size).toBe(icons.length);
    // 精选推荐是星标
    expect(CATEGORY_ICONS.featured).toBe("catFeatured");
    // 映射里没有目录里已经不存在的分类（改名 / 删除后要一并清掉）
    expect(Object.keys(CATEGORY_ICONS).filter((id) => !ids.includes(id))).toEqual([]);
  });

  it("每个子分类都有专属图标：子分类之间不重复，只有「全部」在各类里共用一张四宫格", () => {
    const icons = SUBCATEGORIES.map((id) => SUBCATEGORY_ICONS[id]);
    for (const [index, id] of SUBCATEGORIES.entries()) {
      expect(icons[index], `子分类 ${id} 没有登记图标`).toBeDefined();
    }
    const all = SUBCATEGORY_ICONS[ALL];
    expect(all).toBe("subAll");
    const dedicated = icons.filter((icon) => icon !== all);
    expect(new Set(dedicated).size, "有两个子分类用了同一张图标").toBe(dedicated.length);
    // 子分类不借用分类的图标
    const categoryIcons = new Set<string>(Object.values(CATEGORY_ICONS));
    for (const icon of dedicated) {
      expect(categoryIcons.has(icon), `子分类借用了分类图标 ${icon}`).toBe(false);
    }
    // 映射里没有目录里已经不存在的子分类
    expect(Object.keys(SUBCATEGORY_ICONS).filter((id) => !SUBCATEGORIES.includes(id))).toEqual([]);
  });

  it("没登记过的标识走兜底图标，不会抛错", () => {
    expect(subcategoryIcon("not-in-catalog")).toBe("subOther");
    expect(categoryIcon("not-in-catalog")).toBe("catMore");
    // 兜底图不占任何一个子分类的位
    expect(Object.values(SUBCATEGORY_ICONS)).not.toContain("subOther");
  });
});

describe("首页渲染的是映射里的图标", () => {
  const callbacks = {
    onNew: vi.fn(),
    onOpenSettings: vi.fn(),
    onCheckUpdate: vi.fn(),
    onOpenTemplate: vi.fn<(template: string) => Promise<void>>(),
    onHelpCenter: vi.fn(),
    onOpen: vi.fn(),
  };
  /** 某个图标渲染出来的 SVG（和页面里的是同一个组件、同一份属性，直接比对标记）。 */
  const iconMarkup = (name: IconName, size: number) => {
    const view = render(<Icon name={name} size={size} />);
    const markup = view.container.firstElementChild?.outerHTML;
    view.unmount();
    return markup;
  };
  /** 横幅上的分类行：搜索框所在区块的最后一行。 */
  const categoryBar = () => {
    const bar = screen.getByRole("search").parentElement?.lastElementChild;
    if (!(bar instanceof HTMLElement)) throw new Error("分类横幅没有渲染出来");
    return bar;
  };

  beforeEach(async () => {
    await changeLanguage("zh");
    window.localStorage.setItem("language", "zh");
    mocks.templateCatalog.mockReset();
    mocks.templateCatalog.mockImplementation(() => Promise.resolve(catalogOf()));
  });

  it("逐个分类点过去：分类导航与每张子分类卡片上的图标都是映射里登记的那张", async () => {
    render(<StartPage {...callbacks} />);
    await screen.findByRole("button", { name: "tpl_basic" });

    for (const category of CATEGORIES) {
      const name = zh.category[category.id];
      if (name === undefined) throw new Error(`语言包里没有分类 ${category.id}`);
      fireEvent.click(within(categoryBar()).getByRole("button", { name }));

      const nav = within(categoryBar()).getByRole("button", { name });
      expect(nav.querySelector("svg")?.outerHTML).toBe(iconMarkup(categoryIcon(category.id), 26));

      const grid = screen.getByRole("heading", { name }).nextElementSibling;
      if (!(grid instanceof HTMLElement)) throw new Error(`${name} 的子分类卡片没有渲染出来`);
      const cards = within(grid).getAllByRole("button");
      const ids = subcategoryIds(category);
      expect(cards).toHaveLength(ids.length);
      for (const [index, id] of ids.entries()) {
        const card = cards[index];
        expect(card?.textContent?.startsWith(zh.sub[id])).toBe(true);
        const icon = SUBCATEGORY_ICONS[id];
        expect(icon, `子分类 ${id} 没有登记图标`).toBeDefined();
        expect(card?.querySelector("svg")?.outerHTML, `${category.id} / ${id} 的图标`).toBe(
          iconMarkup(icon, 20),
        );
      }
    }
  });

  it("目录里混进没登记过的子分类：卡片照样画出来，用兜底图，页面不崩", async () => {
    mocks.templateCatalog.mockImplementation(() =>
      Promise.resolve({ categories: [categoryOf("flowchart", ["mystery"])] }),
    );
    render(<StartPage {...callbacks} />);
    await screen.findByRole("button", { name: "tpl_mystery" });
    const card = screen.getByRole("button", { name: "mystery" });
    expect(card.querySelector("svg")?.outerHTML).toBe(iconMarkup("subOther", 20));
    // 同一屏里登记过的「全部」还是自己的图
    expect(screen.getByRole("button", { name: "全部" }).querySelector("svg")?.outerHTML).toBe(
      iconMarkup("subAll", 20),
    );
  });
});
