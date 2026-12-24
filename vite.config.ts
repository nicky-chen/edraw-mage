import { localePlugin } from "./scripts/lib/localePlugin";
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import type { Plugin } from "vite";
import path from "node:path";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

// 原样分发独立的 Hunspell 数据文件、上游说明和许可。开发模式只提供清单中的固定资源。
function dictionaries(): Plugin {
  const require = createRequire(import.meta.url);
  const packages = {
    en: require.resolve("dictionary-en"),
    "en-gb": require.resolve("dictionary-en-gb"),
    de: require.resolve("dictionary-de"),
    es: require.resolve("dictionary-es"),
    fr: require.resolve("dictionary-fr"),
    it: require.resolve("dictionary-it"),
  };
  const files = new Map<string, string>();
  for (const [language, entry] of Object.entries(packages)) {
    for (const name of ["index.aff", "index.dic", "license", "readme.md"]) {
      files.set("dictionaries/" + language + "/" + name, path.join(path.dirname(entry), name));
    }
  }
  const hunspell = path.dirname(require.resolve("hunspell-wasm"));
  for (const name of ["COPYING", "COPYING.LESSER", "COPYING.MPL", "README.md"]) {
    files.set("dictionaries/hunspell/" + name, path.join(hunspell, "..", name));
  }
  return {
    name: "offline-dictionaries",
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        const file = files.get(req.url?.slice(1) ?? "");
        if (!file) return next();
        res.setHeader("Content-Type", "text/plain; charset=utf-8");
        res.end(readFileSync(file));
      });
    },
    generateBundle() {
      for (const [fileName, file] of files)
        this.emitFile({ type: "asset", fileName, source: readFileSync(file) });
    },
  };
}
// WebKit 会缓存失败的模块读取。首次进入编辑器或打开独立工具时允许用新 URL 再取一次本地文件。
// 由 Rollup 生成文件名并处理导出映射，成功路径仍使用原有的带哈希地址。
function editorEntry(): Plugin {
  // 重试后的编辑器 URL 带参数。工具不能静态反向引用已被 WebKit 缓存为失败的原地址。
  const shared = new Set<string>();
  return {
    name: "editor-entry",
    apply: "build",
    buildEnd() {
      shared.clear();
      const modules = [...this.getModuleIds()];
      const editor = modules.find((id) => id.endsWith("/editor/EditorView.tsx"));
      if (!editor) return;
      const closure = (roots: readonly string[]) => {
        const deps = new Set(roots);
        for (const id of deps) {
          for (const dep of this.getModuleInfo(id)?.importedIds ?? []) deps.add(dep);
        }
        return deps;
      };
      const home = closure(modules.filter((id) => id.endsWith("/src/App.tsx") || id.endsWith("/src/main.tsx")));
      const tools = closure(this.getModuleInfo(editor)?.dynamicallyImportedIds ?? []);
      for (const id of closure([editor])) {
        if (!home.has(id) && tools.has(id)) shared.add(id);
      }
    },
    outputOptions(options) {
      return {
        ...options,
        onlyExplicitManualChunks: true,
        manualChunks: (id) => {
          // 图标经公共入口按名导出，导入图里会包含未使用的图标，交给 Rollup 摇树。
          if (id.includes("/lucide-react/dist/esm/")) return "icons";
          return shared.has(id) ? "editor-shared" : undefined;
        },
      };
    },
    renderDynamicImport({ moduleId, targetModuleId }) {
      if (!targetModuleId?.endsWith("/editor/EditorView.tsx") &&
          !(moduleId.endsWith("/editor/EditorView.tsx") && targetModuleId?.endsWith(".tsx"))) return null;
      return {
        left: "((url) => import(url).catch(() => import(url + '?retry=' + Date.now())))(",
        right: ")",
      };
    },
  };
}

export default defineConfig({
  plugins: [localePlugin(), react(), dictionaries(), editorEntry()],
  define: {
    "import.meta.env.EDRAW_DESKTOP_SMOKE": JSON.stringify(process.env.EDRAW_DESKTOP_SMOKE === "1"),
  },
  worker: { format: "es" },
  optimizeDeps: { exclude: ["hunspell-wasm"] },
  clearScreen: false,
  resolve: {
    alias: {
      "@": path.resolve(__dirname, "./src"),
    },
  },
  server: {
    host: "127.0.0.1",
    port: 1420,
    strictPort: true,
    watch: { ignored: ["**/src-tauri/**", "**/target/**"] },
  },
});
