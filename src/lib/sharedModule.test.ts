import { expect, it, vi } from "vitest";
import { sharedModule } from "./sharedModule";

it("多张预览共用失败和成功的请求，失败后仍可重新打开", async () => {
  const load = vi.fn<() => Promise<number>>().mockRejectedValueOnce(Error("read")).mockResolvedValue(1);
  const get = sharedModule(load);
  const first = get();
  expect(get()).toBe(first);
  await expect(first).rejects.toThrow("read");
  const retry = get();
  await expect(retry).resolves.toBe(1);
  expect(get()).toBe(retry);
  expect(load).toHaveBeenCalledTimes(2);
});
