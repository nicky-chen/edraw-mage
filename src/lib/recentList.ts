import { preferences } from "@/preferences";
/**
 * 「最近使用」列表的本地存储：一个键、一个上限。读出来的是去重后的字符串数组，新的在前。
 * 存储不可用（隐私模式、被禁用）或存坏了都按「还没有记录」处理，不影响主流程。
 */
export interface RecentList {
  /** 已记录的项，新的在前。 */
  read: () => string[];
  /** 记下一项：挪到最前，重复的去掉，超出上限的丢掉。返回记录后的列表。 */
  push: (item: string) => string[];
  /** 清空（测试或用户重置时用）。 */
  remove: (item: string) => string[];
  clear: () => void;
}

/** 比较两项是否是同一个：默认原样比较，颜色这类不分大小写的传自己的规范函数。 */
export function createRecentList(
  key: string,
  limit: number,
  normalize: (item: string) => string = (item) => item,
): RecentList {
  const read = () => {
    try {
      const stored: unknown = JSON.parse(preferences.getItem(key) ?? "[]");
      if (!Array.isArray(stored)) return [];
      const seen = new Set<string>();
      const items: string[] = [];
      for (const entry of stored) {
        if (typeof entry !== "string" || entry === "") continue;
        const identity = normalize(entry);
        if (seen.has(identity)) continue;
        seen.add(identity);
        items.push(entry);
        if (items.length >= limit) break;
      }
      return items;
    } catch {
      return [];
    }
  };
  const push = (item: string) => {
    const identity = normalize(item);
    const next = [item, ...read().filter((entry) => normalize(entry) !== identity)].slice(
      0,
      limit,
    );
    try {
      preferences.setItem(key, JSON.stringify(next));
    } catch {
      // 存不进去就只在本次运行里记得
    }
    return next;
  };
  const clear = () => {
    try {
      preferences.removeItem(key);
    } catch {
      // 同上
    }
  };
  const remove = (item: string) => {
    const identity = normalize(item);
    const next = read().filter((entry) => normalize(entry) !== identity);
    try {
      preferences.setItem(key, JSON.stringify(next));
    } catch {
      // 与 push 一致，存储不可用时仍返回本次操作的结果。
    }
    return next;
  };
  return { read, push, remove, clear };
}
