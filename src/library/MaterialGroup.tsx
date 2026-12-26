import { createContext, useContext, useState, type ReactNode } from "react";

export const MaterialGroups = createContext<{
  collapsed: readonly string[];
  query: string;
  toggle: (id: string) => void;
}>({ collapsed: [], query: "", toggle: () => {} });

// 搜索时允许临时收起结果，不改动浏览时的展开状态。
export function MaterialGroup({
  id,
  title,
  children,
}: {
  id: string;
  title: string;
  children: ReactNode;
}) {
  const { collapsed, query, toggle } = useContext(MaterialGroups);
  const [hiddenFor, hide] = useState("");
  if (hiddenFor && hiddenFor !== query) hide("");
  const open = query ? hiddenFor !== query : !collapsed.includes(id);
  return (
    <details open={open}>
      <summary
        className="cursor-pointer py-2 font-medium"
        onClick={(event) => {
          event.preventDefault();
          if (query) hide(open ? query : "");
          else toggle(id);
        }}
      >
        {title}
      </summary>
      {children}
    </details>
  );
}
