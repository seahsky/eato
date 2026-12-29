/**
 * Turns an export of the old MongoDB database into SQL for the D1 database.
 *
 *   npm run import:mongo -- <folder with the export> [--replace]
 *
 * The folder holds one file per collection, from mongodump (.bson), mongoexport or
 * Compass (.json), gzipped or not. This only writes import.sql. The last line it
 * prints is the command that loads the file into D1. With --replace, that file first
 * deletes the users that are in D1, and everything they own.
 */
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import { pathToFileURL } from "node:url";
import { gunzipSync } from "node:zlib";
import { deserialize, EJSON, ObjectId } from "bson";
import { getTableName, type Column } from "drizzle-orm";
import { toSnakeCase } from "drizzle-orm/casing";
import { getTableConfig, type SQLiteTable } from "drizzle-orm/sqlite-core";
import * as schema from "../src/db/schema";
import { newId } from "../src/db/id";

type Doc = Record<string, unknown>;
export type Export = Record<string, Doc[]>;

// Parents before children.
const TABLES: [collection: string, table: SQLiteTable][] = [
  ["User", schema.users],
  ["Profile", schema.profiles],
  ["DailyLog", schema.dailyLogs],
  ["FoodEntry", schema.foodEntries],
  ["Recipe", schema.recipes],
  ["RecipeIngredient", schema.recipeIngredients],
  ["FavoriteFood", schema.favoriteFoods],
  ["PushSubscription", schema.pushSubscriptions],
  ["NotificationSettings", schema.notificationSettings],
  ["Nudge", schema.nudges],
  ["MealEstimation", schema.mealEstimations],
  ["MealEstimationIngredient", schema.mealEstimationIngredients],
  ["Friendship", schema.friendships],
  ["Achievement", schema.achievements],
  ["Circle", schema.circles],
  ["CircleMember", schema.circleMembers],
  ["CircleSchedule", schema.circleSchedules],
  ["MealMoment", schema.mealMoments],
  ["MealMomentEntry", schema.mealMomentEntries],
  ["MealMomentReaction", schema.mealMomentReactions],
  ["ShoppingList", schema.shoppingLists],
  ["ShoppingListItem", schema.shoppingListItems],
];

// Caches, codes that expired long ago, collages the app now draws, and the job queue.
const NOT_NEEDED = new Set([
  "SearchCache",
  "TranslationCache",
  "FriendCode",
  "DayCard",
  "FoodProductCache",
  "ScrapeJob",
  "ScrapeConfig",
  "SearchDemand",
  "agendaJobs",
]);

const FREE_WRITES_PER_DAY = 100_000;
const MAX_STATEMENT_LENGTH = 50_000; // D1 stops at 100 KB, counted in bytes.

function parseFile(path: string): Doc[] {
  let bytes = readFileSync(path);
  if (path.endsWith(".gz")) bytes = gunzipSync(bytes);

  if (/\.bson(\.gz)?$/.test(path)) {
    const docs: Doc[] = [];
    for (let at = 0; at < bytes.length; ) {
      const size = bytes.readInt32LE(at);
      docs.push(deserialize(bytes.subarray(at, at + size)));
      at += size;
    }
    return docs;
  }

  const text = bytes.toString("utf8").trim();
  if (text.startsWith("[")) return EJSON.parse(text) as Doc[];
  return text.split("\n").flatMap((line) => (line.trim() ? [EJSON.parse(line) as Doc] : []));
}

export function readExport(folder: string): Export {
  const collections: Export = {};
  for (const file of readdirSync(folder)) {
    if (!/\.(bson|json)(\.gz)?$/.test(file) || file.includes(".metadata.json")) continue;
    // Compass names files "eato.User.json".
    const name = basename(file).replace(/\.(bson|json)(\.gz)?$/, "").split(".").at(-1)!;
    collections[name] = parseFile(join(folder, file));
  }
  return collections;
}

function plain(value: unknown): unknown {
  if (value === null || value === undefined) return undefined;
  if (Array.isArray(value)) return value.map(plain);
  if (value instanceof ObjectId) return value.toHexString();
  if (typeof value === "object" && "_bsontype" in value) return Number(String(value)); // Long, Double
  return value;
}

/** Whether a value has the type its column holds. The old database did not enforce any. */
function fits(column: Column, value: unknown): boolean {
  switch (column.dataType) {
    case "string":
      return typeof value === "string" && (!column.enumValues || column.enumValues.includes(value));
    case "number":
      return typeof value === "number" && Number.isFinite(value);
    case "boolean":
      return typeof value === "boolean";
    case "date":
      return value instanceof Date && !Number.isNaN(value.getTime());
    default:
      return Array.isArray(value);
  }
}

function toRow(table: SQLiteTable, doc: Doc): { row: SQLInputValue[] } | { problem: string } {
  const created = doc._id instanceof ObjectId ? doc._id.getTimestamp() : new Date();
  const row: SQLInputValue[] = [];
  for (const column of getTableConfig(table).columns) {
    let value = plain(column.name === "id" ? doc._id : doc[column.name]);
    if (value === undefined || !fits(column, value)) {
      if (column.default !== undefined) value = column.default;
      // Old rows can lack dates that were added later. Their ID holds when they were made.
      else if (column.dataType === "date" && column.notNull) value = created;
      else if (column.notNull) return { problem: `no usable ${column.name}` };
      else value = null;
    }
    row.push(value === null ? null : (column.mapToDriverValue(value) as SQLInputValue));
  }
  return { row };
}

const quote = (name: string) => `"${name}"`;

function literal(value: unknown): string {
  if (value === null) return "null";
  return typeof value === "string" ? `'${value.replaceAll("'", "''")}'` : String(value);
}

/** Friends from before 2026 are stored as a partner on each of the two users. */
function partnerFriendships(users: Doc[]): Doc[] {
  const friendships = new Map<string, Doc>();
  for (const user of users) {
    const [id, partnerId] = [plain(user._id), plain(user.partnerId)];
    if (typeof id !== "string" || typeof partnerId !== "string" || id === partnerId) continue;
    const [userAId, userBId] = [id, partnerId].sort();
    const now = new Date();
    friendships.set(userAId + userBId, {
      _id: new ObjectId(newId()),
      userAId,
      userBId,
      status: "ACCEPTED",
      createdAt: now,
      acceptedAt: now,
    });
  }
  return [...friendships.values()];
}

export interface ImportResult {
  statements: string[];
  imported: Record<string, number>;
  /** Rows left out or changed, counted by reason. */
  problems: Record<string, number>;
  unknownCollections: string[];
  /** Rows plus index entries, which is what D1 counts. */
  writes: number;
}

export function buildImport(collections: Export, migrations: string[]): ImportResult {
  const imported: ImportResult["imported"] = {};
  const problems: ImportResult["problems"] = {};
  const statements: string[] = [];
  let writes = 0;
  const report = (problem: string) => (problems[problem] = (problems[problem] ?? 0) + 1);

  // A scratch database with the real schema finds broken rows here instead of in D1.
  const scratch = new DatabaseSync(":memory:");
  for (const migration of migrations) scratch.exec(migration);

  for (const [collection, table] of TABLES) {
    let docs = collections[collection] ?? [];
    if (collection === "Friendship") {
      docs = [...docs, ...partnerFriendships(collections.User ?? [])];
    }
    if (collection === "PushSubscription") {
      // Of two registrations of one device, the newest has the working token.
      docs = docs.toReversed();
    }

    const name = getTableName(table);
    const { columns, foreignKeys, indexes } = getTableConfig(table);
    const names = columns.map((column) => quote(toSnakeCase(column.name)));
    const insertInto = `INSERT INTO ${quote(name)} (${names.join(", ")}) VALUES`;
    const insert = scratch.prepare(`${insertInto} (${columns.map(() => "?").join(", ")})`);

    const references = foreignKeys.map((key) => {
      const { columns: from, foreignTable, foreignColumns } = key.reference();
      const target = `${quote(getTableName(foreignTable))} WHERE ${quote(toSnakeCase(foreignColumns[0].name))} = ?`;
      return {
        column: from[0],
        at: columns.findIndex((column) => column.name === from[0].name),
        exists: scratch.prepare(`SELECT 1 FROM ${target}`),
      };
    });

    let values = "";
    const flush = () => {
      if (values) statements.push(`${insertInto}\n${values};`);
      values = "";
    };

    imported[collection] = 0;
    nextDoc: for (const doc of docs) {
      const result = toRow(table, doc);
      if ("problem" in result) {
        report(`${collection}: left out, ${result.problem}`);
        continue;
      }
      const { row } = result;
      for (const { column, at, exists } of references) {
        if (row[at] === null || exists.get(row[at])) continue;
        if (column.notNull) {
          report(`${collection}: left out, its ${column.name} is not in the export`);
          continue nextDoc;
        }
        report(`${collection}: ${column.name} cleared, it is not in the export`);
        row[at] = null;
      }
      try {
        insert.run(...row);
      } catch (error) {
        report(`${collection}: left out, ${(error as Error).message}`);
        continue;
      }
      const tuple = `(${row.map(literal).join(", ")})`;
      if (Buffer.byteLength(values) + Buffer.byteLength(tuple) > MAX_STATEMENT_LENGTH) flush();
      values += values ? `,\n${tuple}` : tuple;
      imported[collection] += 1;
    }
    flush();
    const uniques = columns.filter((column) => column.isUnique || column.primary).length;
    writes += imported[collection] * (1 + indexes.length + uniques);
  }

  scratch.close();
  const known = new Set(TABLES.map(([collection]) => collection));
  const unknownCollections = Object.keys(collections).filter(
    (name) => !known.has(name) && !NOT_NEEDED.has(name)
  );
  return { statements, imported, problems, unknownCollections, writes };
}

export function readMigrations(folder = join(import.meta.dirname, "../migrations")): string[] {
  return readdirSync(folder)
    .filter((file) => file.endsWith(".sql"))
    .sort()
    .map((file) => readFileSync(join(folder, file), "utf8"));
}

function main() {
  const args = process.argv.slice(2);
  const folder = args.find((arg) => !arg.startsWith("--"));
  if (!folder) throw new Error("Usage: npm run import:mongo -- <folder with the export> [--replace]");

  const collections = readExport(folder);
  if (!collections.User?.length) throw new Error(`Found no users in ${folder}. Is it the right folder?`);

  const result = buildImport(collections, readMigrations());
  const replace = args.includes("--replace") ? [`DELETE FROM "user";`] : [];
  writeFileSync("import.sql", [...replace, ...result.statements].join("\n") + "\n");

  console.log("Rows to import, and rows in the export:");
  for (const [name, count] of Object.entries(result.imported)) {
    if (count || collections[name]) console.log(`  ${name}: ${count} / ${collections[name]?.length ?? 0}`);
  }
  console.log("Rows left out or changed:");
  for (const [problem, count] of Object.entries(result.problems)) console.log(`  ${count} x ${problem}`);
  if (Object.keys(result.problems).length === 0) console.log("  none");
  if (result.unknownCollections.length > 0) {
    console.log(`Collections this script does not know: ${result.unknownCollections.join(", ")}`);
  }
  if (result.writes > FREE_WRITES_PER_DAY) {
    console.log(
      `This is about ${result.writes} D1 row writes. The free plan allows ${FREE_WRITES_PER_DAY} a day, so load it in parts.`
    );
  }
  console.log("\nTo load it:\n  npx wrangler d1 execute eato --remote --file import.sql");
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) main();
