/**
 * 链接地址的校验规则（与引擎的 `commands::element_meta` 同一套）：只认 http / https / mailto
 * 与相对链接，非空、不超过 {@link LINK_MAX_LENGTH} 个字符。对话框在提交前先本地校验一次，
 * 后端仍会再校验一遍（引擎是最终判定）。
 */

/** 链接最多这么多个字符（与 Rust 的 `MAX_LINK_LENGTH` 一致）。 */
export const LINK_MAX_LENGTH = 2000;
/** 注释最多这么多个字符（与 Rust 的 `MAX_NOTE_LENGTH` 一致）。 */
export const NOTE_MAX_LENGTH = 2000;
/** 悬停提示最多这么多个字符（与 Rust 的 `MAX_TOOLTIP_LENGTH` 一致）。 */
export const TOOLTIP_MAX_LENGTH = 500;

/** 校验不过的原因（界面按它取对应的文案）。 */
export type LinkProblem = "empty" | "tooLong" | "control" | "scheme" | "host";

/** 第一段是不是 URL 的 scheme：首字符是字母，其余是字母 / 数字 / `+` `-` `.`，后面紧跟冒号。 */
function schemeOf(url: string): string | null {
  const colon = url.indexOf(":");
  if (colon <= 0) return null;
  const prefix = url.slice(0, colon);
  if (!/^[A-Za-z][A-Za-z0-9+.-]*$/.test(prefix)) return null;
  return prefix;
}

/** 链接地址有什么问题；没问题返回 null。 */
export function linkProblem(value: string): LinkProblem | null {
  const trimmed = value.trim();
  if (trimmed === "") return "empty";
  if (Array.from(trimmed).length > LINK_MAX_LENGTH) return "tooLong";
  // 链接不能跨行，也不允许其他控制字符（与引擎一致；注释才允许多行）
  if (
    [...trimmed].some((ch) => {
      const code = ch.codePointAt(0) ?? 0;
      return code <= 0x1f || code === 0x7f;
    })
  ) {
    return "control";
  }
  const scheme = schemeOf(trimmed);
  if (scheme === null) return null;
  const rest = trimmed.slice(scheme.length + 1);
  const lower = scheme.toLowerCase();
  if (lower === "http" || lower === "https") {
    if (!rest.startsWith("//")) return "scheme";
    const host = rest.slice(2).split(/[/?#]/)[0] ?? "";
    return host === "" ? "host" : null;
  }
  if (lower === "mailto") return rest.trim() === "" ? "host" : null;
  return "scheme";
}

// 使用文档内的稳定页面与元素 id。保留普通相对链接的语义。
export function localPageLink(page: string, shape = "", zoom = "") {
  const params = new URLSearchParams({ page });
  if (shape) params.set("shape", shape);
  if (zoom) params.set("zoom", zoom);
  return "#draw?" + params.toString();
}

export function pageTarget(url: string) {
  if (!url.startsWith("#draw?page=")) return null;
  const params = new URLSearchParams(url.slice(6));
  const zoom = Number(params.get("zoom"));
  return {
    page: params.get("page") ?? "",
    shape: params.get("shape") ?? "",
    zoom: [50, 75, 100, 125, 150, 200, 300, 400].includes(zoom) ? String(zoom) : "",
  };
}
