// 启动时载入本地库，之后同步读内存，串行提交变动的键。
type Edit = [string, string | null];
let cache: Map<string, string> | undefined;
let save: (edits: Edit[]) => Promise<unknown>;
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
  queue = queue
    .then(async () => {
      await save([[key, value]]);
    })
    .catch((error) => console.error(error));
}

export const preferences = {
  getItem: (key: string) => (cache ? (cache.get(key) ?? null) : window.localStorage.getItem(key)),
  setItem: (key: string, value: string) => change(key, value),
  removeItem: (key: string) => change(key, null),
};

export async function initPreferences(sync: (edits: Edit[]) => Promise<[string, string][]>) {
  save = sync;
  cache = new Map(await sync([]));
  const legacy: Edit[] = [];
  try {
    for (const key of Object.keys(window.localStorage)) {
      if (key === "language" || key.startsWith("editor.") || key.startsWith("library.categories")) {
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
