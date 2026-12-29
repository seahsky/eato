import { env } from "cloudflare:workers";
import { getTableColumns } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";
import type { BatchItem } from "drizzle-orm/batch";
import type { SQLiteTable } from "drizzle-orm/sqlite-core";
import * as schema from "./schema";

export const db = drizzle(env.DB, { schema, casing: "snake_case" });
export type Db = typeof db;

const MAX_BOUND_PARAMETERS = 100; // D1's limit for one query

/** Statements for any number of rows. Run them with `runBatch`; each returns its rows. */
export function insertMany<T extends SQLiteTable>(table: T, rows: T["$inferInsert"][]) {
  const perInsert = Math.floor(MAX_BOUND_PARAMETERS / Object.keys(getTableColumns(table)).length);
  const statements: BatchItem<"sqlite">[] = [];
  for (let i = 0; i < rows.length; i += perInsert) {
    statements.push(db.insert(table).values(rows.slice(i, i + perInsert)).returning());
  }
  return statements;
}

/** Runs a list of statements in one transaction. `db.batch` itself only accepts tuples. */
export function runBatch(statements: BatchItem<"sqlite">[]): Promise<unknown[]> {
  return db.batch(statements as [BatchItem<"sqlite">, ...BatchItem<"sqlite">[]]);
}
