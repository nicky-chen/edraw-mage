import { createRoot } from "react-dom/client";
import { initPreferences } from "@/preferences";
import { StartupReady, startStartupShell } from "@/app-shell/startupShell";
import { preloadDocument, viewPreferences } from "@/lib/ipc";
import "@/styles/index.css";

async function start() {
  // 页面上已经是启动壳（index.html 内联）：先盯上它的动画，再慢慢准备首屏。
  const startup = startStartupShell();
  await initPreferences((edits) => viewPreferences({ edits })).catch(console.error);
  preloadDocument();
  const i18n = await import("./i18n");
  startup.name(i18n.default.t("app.name"));
  startup.label(i18n.default.t("app.starting"));
  const { default: App } = await import("./App");
  createRoot(document.getElementById("root")!).render(
    <>
      <StartupReady onCommit={startup.ready} />
      <App />
    </>,
  );
}

void start();
