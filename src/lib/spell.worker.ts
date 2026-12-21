import { createHunspellFromStrings, type Hunspell } from "hunspell-wasm";

// 词典装载与建议生成都在独立线程，关闭窗口或换语言时立即终止。只接收本页的原始文本。
type Check = { language: string; lines: [string, string][]; personal: string[] };
let dictionary: Hunspell | undefined;
self.onmessage = async ({ data }: MessageEvent<Check | { word: string }>) => {
  try {
    if ("word" in data) {
      const suggestions =
        data.word.length <= 32 ? dictionary?.getSpellingSuggestions(data.word).slice(0, 8) : [];
      self.postMessage({ word: data.word, suggestions });
      return;
    }
    const read = async (ext: string) => {
      const res = await fetch("/dictionaries/" + data.language + "/index." + ext);
      if (!res.ok) throw new Error();
      return res.text();
    };
    const [aff, dic] = await Promise.all([read("aff"), read("dic")]);
    if (!aff.includes("SET UTF-8") || !/^\d+/.test(dic.trimStart())) throw new Error();
    dictionary = await createHunspellFromStrings(aff, dic);
    const personal = new Set(data.personal);
    const hits = [];
    for (const [id, line] of data.lines) {
      // 与引擎的查找替换一样按 Unicode 标量计数，避免表情使后续位置偏移。
      let offset = 0,
        at = 0;
      for (const m of line.matchAll(
        /[\p{Script=Latin}\p{M}]+(?:['’][\p{Script=Latin}\p{M}]+)*/gu,
      )) {
        const word = m[0];
        offset += Array.from(line.slice(at, m.index)).length;
        at = m.index;
        if (word.length > 64 || personal.has(word) || dictionary.testSpelling(word)) continue;
        hits.push({ id, start: offset, word });
      }
    }
    self.postMessage({ hits });
  } catch {
    self.postMessage({ failed: true });
  }
};
