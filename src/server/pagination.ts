import { and, eq, lt, or, type Column } from "drizzle-orm";
import { z } from "zod";

/** Newest-first pages. The cursor names the last row returned: "<time in ms>_<id>". */
export const cursorSchema = z.string().regex(/^\d+_[a-f0-9]{24}$/, "Not a valid cursor");

export function afterCursor(cursor: string | null | undefined, time: Column, id: Column) {
  if (!cursor) return undefined;
  const [ms, lastId] = cursor.split("_");
  const lastTime = new Date(Number(ms));
  return or(lt(time, lastTime), and(eq(time, lastTime), lt(id, lastId)));
}

/** Splits rows fetched with `limit + 1` into one page and the cursor of the next. */
export function toPage<T extends { id: string }>(rows: T[], limit: number, time: (row: T) => Date) {
  const items = rows.slice(0, limit);
  const last = items.at(-1);
  return {
    items,
    nextCursor: last && rows.length > limit ? `${time(last).getTime()}_${last.id}` : null,
  };
}
