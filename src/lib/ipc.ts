import { invoke, isTauri } from "@tauri-apps/api/core";

interface AppInfo {
  version: string;
  os: string;
  arch: string;
}

export function getAppInfo() {
  return isTauri() ? invoke<AppInfo>("app_info") : Promise.resolve(null);
}
