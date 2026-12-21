import { createRoot } from "react-dom/client";
import { initPreferences } from "@/preferences";
import { viewPreferences } from "@/lib/ipc";
import "@/styles/index.css";

async function start() {
  await initPreferences((edits) => viewPreferences({ edits })).catch(console.error);
  await import("./i18n");
  const { default: App } = await import("./App");
  createRoot(document.getElementById("root")!).render(<App />);
}

void start();
