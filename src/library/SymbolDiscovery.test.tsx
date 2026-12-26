import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
import { changeLanguage } from "@/i18n";
import { EditorActionsContext, useEditorActions } from "@/lib/editorActions";
import {
  matchesSymbolLabel,
  rememberSymbol,
  searchSymbols,
  symbolLists,
  templateCapability,
} from "@/lib/symbolDiscovery";
import { LibraryPane } from "./LibraryPane";

const shape = {
  id: "decision",
  name: "",
  width: 60,
  height: 30,
  filled: true,
  details: "",
  path: "M0 15 L30 0 L60 15 L30 30 Z",
  ports: [{ x: 0, y: 15 }],
  port_names: ["CLK"],
};
const symbols = [
  { category: "flowchart", name: "", symbols: [shape, { ...shape, id: "process" }] },
  { category: "equipment", name: "", symbols: [{ ...shape, id: "wireless_ap" }] },
];
function Sample({ insert }: { insert: (id: string) => void }) {
  const base = useEditorActions();
  return (
    <EditorActionsContext.Provider
      value={{ ...base, symbols, libraryCategories: ["flowchart"], insertSymbol: insert }}
    >
      <LibraryPane onOpenDialog={() => {}} />
    </EditorActionsContext.Provider>
  );
}
beforeEach(async () => {
  localStorage.clear();
  await changeLanguage("zh");
});
it("reveals the real ports after dwell, cancels when leaving and closes on Escape", () => {
  const insert = vi.fn();
  vi.useFakeTimers();
  try {
    render(<Sample insert={insert} />);
    const button = screen.getByRole("button", { name: "判断" });
    fireEvent.mouseEnter(button);
    act(() => vi.advanceTimersByTime(150));
    expect(screen.queryByRole("tooltip")).toBeNull();
    fireEvent.mouseLeave(button);
    act(() => vi.advanceTimersByTime(200));
    expect(screen.queryByRole("tooltip")).toBeNull();
    fireEvent.mouseEnter(button);
    act(() => vi.advanceTimersByTime(200));
    const tip = screen.getByRole("tooltip");
    expect(tip).toHaveTextContent("60 × 30");
    expect(tip.querySelector("text")).toHaveTextContent("CLK");
    expect(tip.querySelector("circle")).toHaveAttribute("cy", "15");
    fireEvent.keyDown(window, { key: "Escape" });
    expect(screen.queryByRole("tooltip")).toBeNull();
    expect(insert).not.toHaveBeenCalled();
    fireEvent.click(button);
    expect(insert).toHaveBeenCalledExactlyOnceWith("decision");
  } finally {
    vi.useRealTimers();
  }
});
it("searches hidden groups across languages, pins without inserting and keeps collapse state", async () => {
  const insert = vi.fn();
  render(<Sample insert={insert} />);
  const input = screen.getByRole("searchbox");
  const search = (value: string) => fireEvent.change(input, { target: { value } });
  for (const alias of ["判定", "Decision", "判斷"]) {
    search(alias);
    expect(screen.getByRole("button", { name: "判断" })).toBeVisible();
  }
  search("AP");
  const ap = screen.getByRole("button", { name: "无线接入点" });
  fireEvent.contextMenu(ap);
  fireEvent.click(await screen.findByRole("menuitem", { name: "固定到常用" }));
  search("");
  const section = screen.getByText("常用图形").closest("section")!;
  expect(within(section).getByRole("button", { name: /无线接入点/ })).toBeVisible();
  expect(insert).not.toHaveBeenCalled();
  expect(symbolLists().pinned).toEqual(["wireless_ap"]);
});
it("recognizes standalone device codes and leaves unrelated names out of the results", () => {
  expect(matchesSymbolLabel("ＡＰ-1", "ap")).toBe(true);
  expect(matchesSymbolLabel("办公 AP", "AP")).toBe(true);
  expect(matchesSymbolLabel("API Gateway", "ap")).toBe(false);
  expect(matchesSymbolLabel("Trapezoid", "ap")).toBe(false);
  expect(matchesSymbolLabel("Server Rack", "er")).toBe(false);
  expect(matchesSymbolLabel("Wireless AP", "Wireless")).toBe(true);
  expect(matchesSymbolLabel("Wi-Fi", "wifi")).toBe(true);
  expect(matchesSymbolLabel("flowchart/process", "_")).toBe(false);
});
it("deduplicates alias hits and keeps only the latest eight successes", () => {
  const found = searchSymbols([...symbols, ...symbols], "判定", () => [], ["decision"]);
  expect(found.flatMap((g) => g.symbols)).toEqual([shape]);
  for (let i = 0; i < 10; i++) rememberSymbol(String(i));
  rememberSymbol("5");
  expect(symbolLists().recent).toEqual(["5", "9", "8", "7", "6", "4", "3", "2"]);
  expect(templateCapability("common_timeline")).toBe("events");
  expect(templateCapability("chart_gantt")).toBe("task");
  expect(templateCapability("chart_compare")).toBe("chart");
});

it("按 P 固定和取消，筛选沿用关键词，显示名称的偏好在重开图库后保留", () => {
  const insert = vi.fn();
  const panel = render(<Sample insert={insert} />);
  const filter = (name: string) => fireEvent.click(screen.getByRole("button", { name }));
  const expand = () => fireEvent.click(screen.getByRole("button",{expanded:false,name:"筛选图形"}));
  expand();
  const search = screen.getByRole("searchbox");
  fireEvent.change(search, { target: { value: "判定" } });
  fireEvent.keyDown(screen.getByRole("button", { name: "判断" }), { key: "p" });
  filter("常用");
  filter("显示图形名称");
  const choice = screen.getByRole("button", { name: "判断" });
  expect(choice).toHaveTextContent("判断");
  fireEvent.keyDown(choice, { key: "p" });
  expect(screen.getByRole("status")).toHaveTextContent("在全部图库中查找");
  filter("在全部图库中查找");
  expect(search).toHaveFocus();
  expect(search).toHaveValue("判定");
  expect(insert).not.toHaveBeenCalled();
  panel.unmount();
  render(<Sample insert={insert} />);
  expand();
  expect(screen.getByRole("button", { name: "显示图形名称" })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
});
