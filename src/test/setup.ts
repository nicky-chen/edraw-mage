import "@testing-library/jest-dom/vitest";
import { cleanup } from "@testing-library/react";
import { afterEach, vi } from "vitest";

// 本仓的测试显式从 vitest 导入 API（不开 globals），Testing Library 的自动清理依赖全局 afterEach，
// 所以在这里手动注册：每个用例结束后卸载组件树，避免 DOM 跨用例累积。
afterEach(() => cleanup());

// jsdom 没有 ResizeObserver：画布用它监听视口尺寸，测试里给一个空实现。
class ResizeObserverStub implements ResizeObserver {
  observe() {}
  unobserve() {}
  disconnect() {}
}
vi.stubGlobal("ResizeObserver", ResizeObserverStub);
