import { isTauri } from "@tauri-apps/api/core";

/** WebView2 的 platform 在 64 位系统上也可能报告 Win32。浏览器没有桌面窗口权限。 */
export function isWindowsDesktop() {
  return isTauri() && (/^Win/i.test(navigator.platform) || /Windows NT/i.test(navigator.userAgent));
}
