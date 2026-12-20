/** 表格插入的默认尺寸：每列 90pt、每行 36pt，宽高取整到 1pt。 */
const TABLE_COLUMN_WIDTH = 90;
const TABLE_ROW_HEIGHT = 36;
/** 行列数的合法范围，与引擎 `engine::table` 的 1–20 一致。 */
export const TABLE_MIN_SIZE = 1;
export const TABLE_MAX_SIZE = 20;

/** 表格默认占的宽高（pt）。 */
export function tableSize(rows: number, cols: number): { width: number; height: number } {
  return {
    width: Math.round(cols * TABLE_COLUMN_WIDTH),
    height: Math.round(rows * TABLE_ROW_HEIGHT),
  };
}
