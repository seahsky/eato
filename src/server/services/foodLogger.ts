import { and, eq, sql } from "drizzle-orm";
import type { BatchItem } from "drizzle-orm/batch";
import { db, insertMany, runBatch } from "@/db";
import {
  achievements,
  dailyLogs,
  foodEntries,
  profiles,
  users,
  type MEAL_TYPES,
} from "@/db/schema";
import { inBackground } from "@/lib/background";
import {
  getStreakBadgesToUnlock,
  getWeeklyStreakBadgesToUnlock,
} from "@/lib/gamification/badges";
import {
  calculateStreakUpdateWithRestDays,
  calculateWeeklyStreakUpdate,
  MAX_REST_DAYS_PER_MONTH,
  shouldResetRestDays,
} from "@/lib/gamification/streaks";
import { notifyBadgesUnlocked } from "@/lib/notifications/triggers";

export type FoodEntry = typeof foodEntries.$inferSelect;
export type FoodEntryInput = Omit<
  typeof foodEntries.$inferInsert,
  "id" | "userId" | "dailyLogId" | "consumedAt" | "loggedAt"
>;

interface Nutrition {
  calories: number;
  protein?: number | null;
  carbs?: number | null;
  fat?: number | null;
  fiber?: number | null;
}

const NUTRIENTS = ["calories", "protein", "carbs", "fat", "fiber"] as const;
type Nutrients = Record<(typeof NUTRIENTS)[number], number>;

/** Midnight UTC of a YYYY-MM-DD date, which is how DailyLog days are keyed. */
export const dayStart = (date: string) => new Date(`${date}T00:00:00.000Z`);
const noon = (date: string) => new Date(`${date}T12:00:00.000Z`);

/** What has to be added to a day's totals to replace `before` with `after`. */
export function nutritionDelta(before: Nutrition | null, after: Nutrition | null): Nutrients {
  const delta = (key: keyof Nutrients) => (after?.[key] ?? 0) - (before?.[key] ?? 0);
  return {
    calories: delta("calories"),
    protein: delta("protein"),
    carbs: delta("carbs"),
    fat: delta("fat"),
    fiber: delta("fiber"),
  };
}

/**
 * Statement that adds nutrition to a day's totals and re-checks whether the day is
 * on goal (90-100%). With `keepGoalMet`, a day that was on goal stays on goal.
 */
export function addToDailyLog(
  dailyLogId: string,
  delta: Nutrients,
  { keepGoalMet = false } = {}
) {
  const calories = sql`${dailyLogs.totalCalories} + ${delta.calories}`;
  const onGoal = sql`(${calories} BETWEEN 0.9 * ${dailyLogs.calorieGoal} AND ${dailyLogs.calorieGoal})`;
  return db
    .update(dailyLogs)
    .set({
      totalCalories: calories,
      totalProtein: sql`${dailyLogs.totalProtein} + ${delta.protein}`,
      totalCarbs: sql`${dailyLogs.totalCarbs} + ${delta.carbs}`,
      totalFat: sql`${dailyLogs.totalFat} + ${delta.fat}`,
      totalFiber: sql`${dailyLogs.totalFiber} + ${delta.fiber}`,
      goalMet: keepGoalMet ? sql`${dailyLogs.goalMet} OR ${onGoal}` : onGoal,
    })
    .where(eq(dailyLogs.id, dailyLogId));
}

interface LogFoodArgs {
  userId: string;
  /** YYYY-MM-DD */
  date: string;
  entries: FoodEntryInput[];
}

/** Statements that create the user's log for a day if needed, and read its ID. */
function openDailyLog({ userId, date }: LogFoodArgs) {
  const day = dayStart(date);
  return [
    db
      .insert(dailyLogs)
      .values({
        userId,
        date: day,
        calorieGoal: sql`coalesce((select ${profiles.calorieGoal} from ${profiles} where ${profiles.userId} = ${userId}), 2000)`,
      })
      .onConflictDoNothing(),
    db
      .select({ id: dailyLogs.id })
      .from(dailyLogs)
      .where(and(eq(dailyLogs.userId, userId), eq(dailyLogs.date, day))),
  ] as const;
}

function sumNutrition(entries: FoodEntryInput[]): Nutrients {
  const total = nutritionDelta(null, null);
  for (const entry of entries) {
    for (const key of NUTRIENTS) total[key] += entry[key] ?? 0;
  }
  return total;
}

async function insertEntries(
  { userId, date, entries }: LogFoodArgs,
  dailyLogId: string,
  also: BatchItem<"sqlite">[]
): Promise<FoodEntry[]> {
  const inserts = insertMany(
    foodEntries,
    entries.map((entry) => ({ ...entry, userId, dailyLogId, consumedAt: noon(date) }))
  );
  const results = await runBatch([...inserts, ...also]);
  return results.slice(0, inserts.length).flat() as FoodEntry[];
}

/** Adds entries to a day without touching streaks. */
export async function addFoodEntries(args: LogFoodArgs): Promise<FoodEntry[]> {
  const [, [log]] = await db.batch(openDailyLog(args));
  return insertEntries(args, log.id, [addToDailyLog(log.id, sumNutrition(args.entries))]);
}

/** Adds entries to a day, updates streaks once and unlocks the badges they earn. */
export async function logFoodEntries(args: LogFoodArgs): Promise<FoodEntry[]> {
  const { userId } = args;
  const [, [log], user] = await db.batch([
    ...openDailyLog(args),
    db.query.users.findFirst({
      where: eq(users.id, userId),
      with: { achievements: { columns: { badgeId: true } } },
    }),
  ]);
  if (!user) throw new Error(`User ${userId} not found`);

  const consumedAt = noon(args.date);
  const streak = calculateStreakUpdateWithRestDays(user, consumedAt);
  const weekly = calculateWeeklyStreakUpdate(user, consumedAt);
  const unlocked = user.achievements.map((achievement) => achievement.badgeId);
  const newBadges = [
    ...getStreakBadgesToUnlock(streak.newStreak, unlocked),
    ...getWeeklyStreakBadgesToUnlock(weekly.weeklyStreak, unlocked),
  ];

  const created = await insertEntries(args, log.id, [
    addToDailyLog(log.id, sumNutrition(args.entries), { keepGoalMet: true }),
    db
      .update(users)
      .set({
        currentStreak: streak.newStreak,
        longestStreak: streak.longestStreak,
        streakFreezes: streak.freezesRemaining,
        lastLogDate: consumedAt,
        weeklyStreak: weekly.weeklyStreak,
        longestWeeklyStreak: weekly.longestWeeklyStreak,
        currentWeekDays: weekly.currentWeekDays,
        weekStartDate: weekly.weekStartDate,
        ...(shouldResetRestDays(user.lastRestDayReset) && {
          restDaysRemaining: MAX_REST_DAYS_PER_MONTH,
          lastRestDayReset: new Date(),
        }),
      })
      .where(eq(users.id, userId)),
    ...unlockBadges(userId, newBadges),
  ]);

  if (newBadges.length > 0) {
    inBackground("Badge notification", notifyBadgesUnlocked(userId, newBadges));
  }
  return created;
}

export function unlockBadges(userId: string, badgeIds: string[]): BatchItem<"sqlite">[] {
  return badgeIds.map((badgeId) =>
    db.insert(achievements).values({ userId, badgeId }).onConflictDoNothing()
  );
}

/** Maps a meal moment label to a meal type. Custom labels count as a snack. */
export function inferMealTypeFromLabel(label: string): (typeof MEAL_TYPES)[number] {
  const normalized = label.trim().toUpperCase();
  return normalized === "BREAKFAST" || normalized === "LUNCH" || normalized === "DINNER"
    ? normalized
    : "SNACK";
}
