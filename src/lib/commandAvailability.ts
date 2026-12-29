// 命令搜索的结果怎么排：可用的在前；现在用不了的不再藏起来，排在后面灰显并说明原因
// （没写原因的给通用说法），点不动。

export interface CommandStatus<T> {
  usable: T[];
  blocked: { entry: T; reason: string }[];
}

export function splitByAvailability<T>(
  matches: readonly T[],
  isAvailable: (entry: T) => boolean,
  reasonOf: (entry: T) => string,
): CommandStatus<T> {
  const usable: T[] = [];
  const blocked: { entry: T; reason: string }[] = [];
  for (const entry of matches) {
    if (isAvailable(entry)) usable.push(entry);
    else blocked.push({ entry, reason: reasonOf(entry) });
  }
  return { usable, blocked };
}
