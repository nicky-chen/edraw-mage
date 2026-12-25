import { useEffect, useState } from "react";
import { createRecentList } from "./recentList";

export const favoriteTemplates = createRecentList(
  "start.favoriteTemplates",
  Number.MAX_SAFE_INTEGER,
);
const recentTemplates = createRecentList("start.recentTemplates", 12);
const listeners = new Set<(ids: string[]) => void>();

/** 首页新建和画布插入成功后共用，拖动预览不进入记录。 */
export function rememberTemplate(id: string) {
  const ids = recentTemplates.push(id);
  for (const listener of listeners) listener(ids);
}

export function useRecentTemplates() {
  const [ids, setIds] = useState(recentTemplates.read);
  useEffect(() => {
    listeners.add(setIds);
    return () => {
      listeners.delete(setIds);
    };
  }, []);
  return ids;
}
