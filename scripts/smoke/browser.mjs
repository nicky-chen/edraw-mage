import { chromium, webkit } from "playwright-core";

/** 默认使用本机 Chrome。macOS 上可指定与桌面 WebView 同族的 WebKit 复跑。 */
export function launchSmokeBrowser() {
  return process.env.EM_BROWSER === "webkit"
    ? webkit.launch({ executablePath: process.env.EM_WEBKIT_EXECUTABLE })
    : chromium.launch({ channel: process.env.EM_BROWSER ?? "chrome" });
}
