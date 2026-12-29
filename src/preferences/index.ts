// 启动时载入本地库，之后同步读内存，串行提交变动的键。
type Edit = [string, string | null];
// 旧版本曾把这些键写进本地存储。只迁移明确归属编辑器的键。
const knownKeys = new Set([
  "language",
  "start.favoriteTemplates",
  "start.recentTemplates",
  "library.categories",
  "editor.style.lastUsed",
  "editor.size.keepRatio",
  "editor.repeatTool",
  "editor.view",
  "editor.panel",
  "editor.tabOrder",
  "editor.recentColors",
  "editor.recentFonts",
  "editor.hideWhileCapturing",
  "editor.rulerUnit",
  "editor.vertical.rtl",
  "editor.ribbonCollapsed",
  "editor.size.display",
  "editor.export.image",
]);
let cache: Map<string, string> | undefined =
  import.meta.env.MODE === "test" ? undefined : new Map();
let save: ((edits: Edit[]) => Promise<unknown>) | undefined;
let queue = Promise.resolve();
function change(key: string, value: string | null) {
  if (!cache) {
    if (value === null) window.localStorage.removeItem(key);
    else window.localStorage.setItem(key, value);
    return;
  }
  if ((cache.get(key) ?? null) === value) return;
  if (value === null) cache.delete(key);
  else cache.set(key, value);
  const write = save;
  if (!write) return;
  queue = queue
    .then(async () => {
      await write([[key, value]]);
    })
    .catch((error) => console.error(error));
}

export const preferences = {
  getItem: (key: string) => (cache ? (cache.get(key) ?? null) : window.localStorage.getItem(key)),
  setItem: (key: string, value: string) => change(key, value),
  removeItem: (key: string) => change(key, null),
};

export async function initPreferences(sync: (edits: Edit[]) => Promise<[string, string][]>) {
  cache = new Map();
  save = undefined;
  const stored = await sync([]);
  cache = new Map(stored);
  save = sync;
  const legacy: Edit[] = [];
  try {
    for (const key of Object.keys(window.localStorage)) {
      if (knownKeys.has(key) || key.startsWith("library.categories.")) {
        const value = window.localStorage.getItem(key);
        if (value !== null && !cache.has(key)) legacy.push([key, value]);
      }
    }
    if (legacy.length) {
      await sync(legacy);
      for (const [key, value] of legacy) {
        cache.set(key, value!);
        window.localStorage.removeItem(key);
      }
    }
  } catch (error) {
    console.warn(error);
  }
}
