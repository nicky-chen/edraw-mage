import { useEffect, useState } from "react";
import { getAppInfo } from "./lib/ipc";
import mark from "./mark.svg";

export default function App() {
  const [status, setStatus] = useState("正在连接 Rust…");

  useEffect(() => {
    getAppInfo()
      .then((info) => {
        setStatus(
          info
            ? `v${info.version} · ${info.os} / ${info.arch}`
            : "浏览器预览 · 运行 pnpm dev 启动客户端",
        );
      })
      .catch((error) => {
        console.error(error);
        setStatus("无法读取客户端信息");
      });
  }, []);

  return (
    <main>
      <img src={mark} width="88" height="88" alt="" />
      <h1>edraw-mage</h1>
      <p role="status">{status}</p>
    </main>
  );
}
