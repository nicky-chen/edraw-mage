/** 同一渲染器的多个缩略图共用一次加载（包括构建时注入的重试），失败后下次可重新请求。 */
export function sharedModule<T>(load: () => Promise<T>) {
  let pending: Promise<T> | undefined;
  return () => {
    pending ??= load().catch((error) => {
      pending = undefined;
      throw error;
    });
    return pending;
  };
}
