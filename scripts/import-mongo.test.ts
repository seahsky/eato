import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { gzipSync } from "node:zlib";
import { Double, EJSON, Int32, Long, ObjectId, serialize } from "bson";
import { expect, test } from "vitest";
import { buildImport, readExport, readMigrations } from "./import-mongo";

const [ann, bo, gone] = [new ObjectId(), new ObjectId(), new ObjectId()];
const [log, entry] = [new ObjectId(), new ObjectId()];
const day = new Date("2026-05-01T00:00:00Z");

const user = (_id: ObjectId, name: string, more: object = {}) => ({
  _id,
  clerkId: `clerk_${name}`,
  email: `${name}@example.com`,
  name,
  createdAt: day,
  ...more,
});

const collections = {
  // An account from before streaks existed, linked the old way.
  User: [
    user(ann, "Ann O'Hara", { partnerId: bo, restDayDates: [day], currentStreak: new Int32(3) }),
    user(bo, "Bo", { partnerId: ann }),
  ],
  DailyLog: [{ _id: log, userId: ann, date: day, totalCalories: new Double(200.5), calorieGoal: 2000 }],
  FoodEntry: [
    {
      _id: entry,
      userId: ann,
      name: "Rice; 'white'\nsteamed 🍚",
      calories: new Long(200),
      servingSize: 1,
      servingUnit: "g",
      consumedAt: day,
      dailyLogId: log,
      dataSource: "FATSECRET",
      approvalStatus: "APPROVED",
    },
    { _id: new ObjectId(), userId: ann, name: "Lost day", calories: 1, servingSize: 1, servingUnit: "g", consumedAt: day, dailyLogId: gone },
    { _id: new ObjectId(), userId: gone, name: "Orphan", calories: 1, servingSize: 1, servingUnit: "g", consumedAt: day },
    { _id: new ObjectId(), userId: ann, name: "No calories", servingSize: 1, servingUnit: "g", consumedAt: day },
  ],
  Recipe: [
    { _id: new ObjectId(), userId: ann, name: "Soup", yieldWeight: 1, caloriesPer100g: 1, proteinPer100g: 1, carbsPer100g: 1, fatPer100g: 1, instructions: ["Chop", "Boil"], createdAt: day, updatedAt: day },
  ],
  PushSubscription: [
    { _id: new ObjectId(), userId: ann, platform: "web", endpoint: "https://push" },
    { _id: new ObjectId(), userId: ann, platform: "ios", deviceId: "phone", apnToken: "old" },
    { _id: new ObjectId(), userId: ann, platform: "ios", deviceId: "phone", apnToken: "new" },
  ],
  SearchCache: [{ _id: new ObjectId() }],
  Pet: [{ _id: new ObjectId() }],
};

test("the SQL loads into an empty database and keeps the data", () => {
  const migrations = readMigrations();
  const result = buildImport(collections, migrations);
  const d1 = new DatabaseSync(":memory:");
  for (const sql of [...migrations, ...result.statements]) d1.exec(sql);
  const all = (sql: string) => d1.prepare(sql).all().map((row) => ({ ...row }));

  expect(all(`SELECT id, name, current_streak, rest_day_dates, rest_days_remaining FROM user`)).toEqual([
    {
      id: ann.toHexString(),
      name: "Ann O'Hara",
      current_streak: 3,
      rest_day_dates: `["${day.toISOString()}"]`,
      rest_days_remaining: 6,
    },
    { id: bo.toHexString(), name: "Bo", current_streak: 0, rest_day_dates: "[]", rest_days_remaining: 6 },
  ]);
  expect(all(`SELECT name, calories, consumed_at, daily_log_id, data_source FROM food_entry`)).toEqual([
    {
      name: "Rice; 'white'\nsteamed 🍚",
      calories: 200,
      consumed_at: day.getTime(),
      daily_log_id: log.toHexString(),
      data_source: "FATSECRET",
    },
    { name: "Lost day", calories: 1, consumed_at: day.getTime(), daily_log_id: null, data_source: "MANUAL" },
  ]);
  expect(all(`SELECT instructions FROM recipe`)).toEqual([{ instructions: `["Chop","Boil"]` }]);
  expect(all(`SELECT apn_token FROM push_subscription`)).toEqual([{ apn_token: "new" }]);
  expect(all(`SELECT status FROM friendship`)).toEqual([{ status: "ACCEPTED" }]);

  expect(Object.keys(result.problems)).toEqual([
    "FoodEntry: dailyLogId cleared, it is not in the export",
    "FoodEntry: left out, its userId is not in the export",
    "FoodEntry: left out, no usable calories",
    expect.stringContaining("PushSubscription: left out, UNIQUE constraint failed"),
    "PushSubscription: left out, no usable deviceId",
  ]);
  expect(result.unknownCollections).toEqual(["Pet"]);
});

test("statements stay under D1's length limit", () => {
  const User = Array.from({ length: 2000 }, (_, i) => user(new ObjectId(), `é${i}`));
  const { statements, imported } = buildImport({ User }, readMigrations());
  expect(imported.User).toBe(2000);
  expect(Math.max(...statements.map((sql) => Buffer.byteLength(sql)))).toBeLessThan(100_000);
});

test("reads mongodump, mongoexport and Compass files", () => {
  const folder = mkdtempSync(join(tmpdir(), "eato-export-"));
  const users = collections.User;
  writeFileSync(join(folder, "User.bson"), Buffer.concat(users.map((doc) => serialize(doc))));
  writeFileSync(join(folder, "User.metadata.json"), "{}");
  const lines = collections.FoodEntry.map((doc) => EJSON.stringify(doc)).join("\n");
  writeFileSync(join(folder, "FoodEntry.json.gz"), gzipSync(lines));
  writeFileSync(join(folder, "eato.DailyLog.json"), EJSON.stringify(collections.DailyLog, { relaxed: false }));

  const read = readExport(folder);
  expect(Object.keys(read).sort()).toEqual(["DailyLog", "FoodEntry", "User"]);
  const migrations = readMigrations();
  const { User, FoodEntry, DailyLog } = collections;
  expect(buildImport(read, migrations).imported).toEqual(
    buildImport({ User, FoodEntry, DailyLog }, migrations).imported
  );
  expect(read.User[0]._id).toEqual(ann);
});
