/** 公式输入框的临时文本历史。工具插入在各内核上都独立占一步。 */
type Snapshot = { text: string; start: number; end: number };
type History = {
  past: Snapshot[];
  current: Snapshot;
  future: Snapshot[];
  group?: { kind: string; time: number };
};

export function formulaHistory(text: string): History {
  return { past: [], current: { text, start: text.length, end: text.length }, future: [] };
}

export function editFormula(
  history: History,
  next: Snapshot,
  selection: Pick<Snapshot, "start" | "end"> = history.current,
  kind = "",
  time = Date.now(),
): History {
  const { current, past, group } = history;
  if (next.text === current.text) return { ...history, current: next, group: undefined };
  const composition = kind === "insertCompositionText";
  const typing = ["insertText", "deleteContentBackward", "deleteContentForward"].includes(kind);
  const merge =
    group?.kind === kind &&
    (composition ||
      (typing &&
        time - group.time < 1000 &&
        selection.start === selection.end &&
        current.start === selection.start &&
        current.end === selection.end));
  return {
    past: merge
      ? past
      : [...past.slice(-99), { ...current, start: selection.start, end: selection.end }],
    current: next,
    future: [],
    group: typing || composition ? { kind, time } : undefined,
  };
}

export function stepFormula(history: History, redo: boolean): History {
  const { past, current, future } = history;
  const next = (redo ? future : past).at(-1);
  if (!next) return history;
  return {
    past: redo ? [...past, current] : past.slice(0, -1),
    current: next,
    future: redo ? future.slice(0, -1) : [...future, current],
  };
}
