import { useState, useEffect } from "react";
import { smartPreview } from "@/lib/ipc";
import type { PagePreview } from "@/lib/types/bindings/PagePreview";

// 仅允许确认已由引擎验证的同一份草稿。旧预览仍在屏幕上时，应用按钮保持禁用。
export function useDrawingPreview<Action extends Parameters<typeof smartPreview>[0]>(
  action: Action,
  apply: (a: Action) => Promise<boolean>,
  close: () => void,
) {
  const [pending, wait] = useState(false);
  const [failed, fail] = useState(false);
  const [preview, show] = useState<{ action: Action; page: PagePreview | null }>();
  useEffect(() => {
    let active = true;
    const timer = setTimeout(() => {
      void smartPreview(action).then(
        (page) => {
          if (active) show({ action, page });
        },
        () => {
          if (active) show({ action, page: null });
        },
      );
    }, 120);
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [action]);
  const loading = preview?.action !== action;
  const valid = !loading && !!preview?.page;
  const confirm = async () => {
    if (!valid || pending) return;
    wait(true);
    try {
      if (await apply(action)) {
        close();
        return;
      }
    } catch {
      /* 草稿保留供调整 */
    }
    fail(true);
    wait(false);
  };
  return { pending, failed, fail, loading, valid, preview, confirm };
}
