import { useEffect, useState } from "react";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { Minus, Plus, X } from "lucide-react";
import { useTranslation } from "react-i18next";

export function WindowControls() {
  const { t } = useTranslation();
  const [maximized, setMaximized] = useState(false);
  useEffect(() => {
    const win = getCurrentWindow();
    let disposed = false;
    let revision = 0;
    let stop: (() => void) | undefined;
    const refresh = async () => {
      const id = ++revision;
      const value = await win.isMaximized().catch(() => undefined);
      if (!disposed && id === revision && value !== undefined) setMaximized(value);
    };
    // 拖到屏幕边缘、系统快捷键和双击标题栏也会改变最大化状态。
    void win.onResized(refresh).then((unlisten) => {
      if (disposed) unlisten();
      else {
        stop = unlisten;
        void refresh();
      }
    }, refresh);
    return () => {
      disposed = true;
      stop?.();
    };
  }, []);
  const buttons = [
    {
      id: "minimize",
      label: t("app.windowMinimize"),
      glyph: Minus,
      run: () => getCurrentWindow().minimize(),
    },
    {
      id: "maximize",
      label: maximized ? t("app.windowRestore") : t("app.windowMaximize"),
      glyph: Plus,
      run: () => getCurrentWindow().toggleMaximize(),
    },
    { id: "close", label: t("app.windowClose"), glyph: X, run: () => getCurrentWindow().close() },
  ];
  return (
    <div
      data-tauri-drag-region="false"
      className="group flex shrink-0 items-center gap-2 self-stretch px-3"
    >
      {buttons.map(({ id, label, glyph: Glyph, run }) => (
        <button
          key={id}
          type="button"
          data-window-action={id}
          className="flex h-3.5 w-3.5 items-center justify-center rounded-full focus-visible:ring-2 focus-visible:ring-ring active:brightness-90"
          title={label}
          aria-label={label}
          onClick={() => void run().catch((error) => console.warn(error))}
        >
          <Glyph
            aria-hidden="true"
            size={10}
            strokeWidth={3.5}
            className="pointer-events-none opacity-0 transition-opacity group-hover:opacity-100 group-focus-within:opacity-100"
          />
        </button>
      ))}
    </div>
  );
}
