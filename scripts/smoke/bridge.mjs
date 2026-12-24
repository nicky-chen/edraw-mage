import { spawn } from "node:child_process";
import { once } from "node:events";
import { createServer } from "node:net";
import { createInterface } from "node:readline";

export async function withBridge(db, check, stencils, timeoutMs = 60000) {
  const server = createServer().listen(0, "127.0.0.1");
  await once(server, "listening");
  const { port } = server.address();
  await new Promise((resolve) => server.close(resolve));
  const proc = spawn(
    process.env.EM_BIN || "target/debug/edraw-mage",
    ["--webui", String(port), "--db", db, ...(stencils ? ["--stencils", stencils] : [])],
    { stdio: ["ignore", "pipe", "inherit"] },
  );
  // 未处理的浏览器超时可能直接结束 Node，来不及执行异步 finally。
  const stopBridge = () => {
    if (proc.exitCode === null && proc.signalCode === null) proc.kill();
  };
  process.once("exit", stopBridge);
  const timeout = setTimeout(stopBridge, timeoutMs);
  try {
    for await (const line of createInterface({ input: proc.stdout })) {
      if (!line.includes("http://127.0.0.1:" + port)) continue;
      async function call(command, req) {
        const res = await fetch("http://127.0.0.1:" + port + "/ipc/" + command, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ req }),
        });
        if (!res.ok) throw Error(command + " " + (await res.text()));
        if (command === "native_canvas" || command.startsWith("export_")) return Buffer.from(await res.arrayBuffer());
        return res.json();
      }
      const url = "http://127.0.0.1:" + port;
      // 只持有本次测试派生进程的句柄。等进程确实退出后才能用同一个库重启。
      async function crash() {
        if (proc.exitCode !== null || proc.signalCode !== null) throw Error("测试桥已退出");
        const done = once(proc, "exit");
        if (!proc.kill("SIGKILL")) throw Error("测试桥未能终止");
        const [, signal] = await done;
        if (process.platform !== "win32" && signal !== "SIGKILL") throw Error("测试桥未异常退出");
      }
      if (process.env.EM_DEV !== "1") return await check(call, url, crash, proc.pid);
      // 在开发模式直接测试当前源码。临时 Vite 只代理本次独立数据库的 IPC。
      const { createServer: createVite } = await import("vite");
      const dev = await createVite({
        server: { port: 0, strictPort: false, proxy: { "/ipc": url } },
      });
      try {
        await dev.listen();
        return await check(call, dev.resolvedUrls.local[0], crash, proc.pid);
      } finally {
        await dev.close();
      }
    }
    throw Error("联调桥启动失败");
  } finally {
    process.off("exit", stopBridge);
    clearTimeout(timeout);
    if (proc.exitCode === null && proc.signalCode === null) {
      const done = once(proc, "exit");
      proc.kill();
      await done;
    }
  }
}

// 依赖 SVG 元素、路径或层序的用例显式选择兼容模式。其余用例走产品默认值。
export async function useSvgFixture(call) {
  const prefs = new Map(await call("view_preferences", { edits: [] }));
  const view = JSON.parse(prefs.get("editor.view") ?? "{}");
  await call("view_preferences", {
    edits: [["editor.view", JSON.stringify({ ...view, nativeCanvas: false })]],
  });
}
