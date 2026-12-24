import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Plugin } from "vite";

type Dictionary = { [key: string]: string | Dictionary };

/** 三种语言共享词条路径。按键取值，源文件的排序不用一致。 */
function combine(base: Dictionary, traditional: Dictionary, english: Dictionary): unknown {
  const result: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(base)) {
    const tw = traditional[key];
    const en = english[key];
    if (typeof value === "string" && typeof tw === "string" && typeof en === "string") {
      result[key] = [value, tw === value ? 0 : tw, en === value ? 0 : en];
    } else if (typeof value === "object" && typeof tw === "object" && typeof en === "object") {
      result[key] = combine(value, tw, en);
    } else {
      throw Error("语言包词条缺失或类型不一致 " + key);
    }
  }
  return result;
}

export function localePlugin(): Plugin {
  const name = "virtual:editor-locales";
  return {
    name: "editor-locales",
    resolveId(id) {
      if (id === name) return "\0" + name;
    },
    load(id) {
      if (id !== "\0" + name) return;
      const read = (language: string): Dictionary => {
        const file = resolve(__dirname, "../../src/i18n/locales", language + ".json");
        this.addWatchFile(file);
        return JSON.parse(readFileSync(file, "utf8").replace(/^\uFEFF/, ""));
      };
      const packed = combine(read("zh"), read("zh-TW"), read("en"));
      return "export default JSON.parse(" + JSON.stringify(JSON.stringify(packed)) + ");";
    },
  };
}
