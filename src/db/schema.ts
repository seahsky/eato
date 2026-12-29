import { relations, sql } from "drizzle-orm";
import {
  customType,
  index,
  integer,
  primaryKey,
  real,
  sqliteTable,
  text,
  uniqueIndex,
} from "drizzle-orm/sqlite-core";
import type { FoodProduct, FoodSearchResult } from "@/types/food";
import { newId } from "./id";

const id = () => text().primaryKey().$defaultFn(newId);
const bool = (fallback: boolean) => integer({ mode: "boolean" }).notNull().default(fallback);
const date = () => integer({ mode: "timestamp_ms" });
const now = () => new Date();
const createdAt = () => date().notNull().$defaultFn(now);
const updatedAt = () => date().notNull().$defaultFn(now).$onUpdateFn(now);

const dateList = customType<{ data: Date[]; driverData: string }>({
  dataType: () => "text",
  toDriver: (dates) => JSON.stringify(dates),
  fromDriver: (json) => (JSON.parse(json) as string[]).map((d) => new Date(d)),
});

export const FOOD_DATA_SOURCES = ["FATSECRET", "MANUAL", "OPEN_FOOD_FACTS", "USDA"] as const;
export const MEAL_TYPES = ["BREAKFAST", "LUNCH", "DINNER", "SNACK"] as const;
const dataSource = () => text({ enum: FOOD_DATA_SOURCES });

export const users = sqliteTable("user", {
  id: id(),
  clerkId: text().notNull().unique(),
  email: text().notNull().unique(),
  name: text(),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
  profileCompleted: bool(false),

  currentStreak: integer().notNull().default(0),
  longestStreak: integer().notNull().default(0),
  goalStreak: integer().notNull().default(0),
  longestGoalStreak: integer().notNull().default(0),
  lastLogDate: date(),
  streakFreezes: integer().notNull().default(0),

  restDayDates: dateList().notNull().default([]),
  restDaysRemaining: integer().notNull().default(6),
  lastRestDayReset: date().notNull().$defaultFn(now),

  weeklyStreak: integer().notNull().default(0),
  longestWeeklyStreak: integer().notNull().default(0),
  currentWeekDays: integer().notNull().default(0),
  weekStartDate: date(),

  unlockedTheme: text().notNull().default("default"),
  avatarFrame: text().notNull().default("none"),
});

const userId = () =>
  text()
    .notNull()
    .references(() => users.id, { onDelete: "cascade" });

export const profiles = sqliteTable("profile", {
  id: id(),
  userId: userId().unique(),
  age: integer().notNull(),
  weight: real().notNull(),
  height: real().notNull(),
  gender: text({ enum: ["MALE", "FEMALE"] }).notNull(),
  activityLevel: text({
    enum: ["SEDENTARY", "LIGHTLY_ACTIVE", "MODERATELY_ACTIVE", "ACTIVE", "VERY_ACTIVE"],
  }).notNull(),
  bmr: real().notNull(),
  tdee: real().notNull(),
  calorieGoal: real().notNull(),
  // Null means calorieGoal * 7.
  weeklyCalorieBudget: real(),
  // 0 = Sunday ... 6 = Saturday
  weekStartDay: integer().notNull().default(0),
  displayMode: text({ enum: ["QUALITATIVE", "EXACT"] }).notNull().default("QUALITATIVE"),
  energyUnit: text({ enum: ["KCAL", "KJ"] }).notNull().default("KCAL"),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
});

export const dailyLogs = sqliteTable(
  "daily_log",
  {
    id: id(),
    userId: userId(),
    // Midnight UTC of the calendar day.
    date: date().notNull(),
    totalCalories: real().notNull().default(0),
    totalProtein: real().notNull().default(0),
    totalCarbs: real().notNull().default(0),
    totalFat: real().notNull().default(0),
    totalFiber: real().notNull().default(0),
    calorieGoal: real().notNull(),
    goalMet: bool(false),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [uniqueIndex("daily_log_user_date").on(t.userId, t.date)]
);

export const foodEntries = sqliteTable(
  "food_entry",
  {
    id: id(),
    userId: userId(),
    name: text().notNull(),
    barcode: text(),
    brand: text(),
    imageUrl: text(),
    calories: real().notNull(),
    protein: real(),
    carbs: real(),
    fat: real(),
    fiber: real(),
    sugar: real(),
    sodium: real(),
    servingSize: real().notNull(),
    servingUnit: text().notNull(),
    mealType: text({ enum: MEAL_TYPES }),
    mood: text(),
    note: text(),
    loggedAt: createdAt(),
    consumedAt: date().notNull(),
    dailyLogId: text().references(() => dailyLogs.id, { onDelete: "set null" }),
    isManualEntry: bool(false),
    dataSource: dataSource().notNull().default("MANUAL"),
    fatSecretId: text(),
    // Only set on entries logged before FatSecret became the food source.
    openFoodFactsId: text(),
    usdaFdcId: integer(),
    recipeId: text(),
    // Entries logged together share this.
    mealGroupId: text(),
  },
  (t) => [
    index("food_entry_user_consumed").on(t.userId, t.consumedAt),
    index("food_entry_daily_log").on(t.dailyLogId),
  ]
);

export const recipes = sqliteTable(
  "recipe",
  {
    id: id(),
    userId: userId(),
    name: text().notNull(),
    description: text(),
    imageUrl: text(),
    // Weight of the finished dish.
    yieldWeight: real().notNull(),
    yieldUnit: text().notNull().default("g"),
    caloriesPer100g: real().notNull(),
    proteinPer100g: real().notNull(),
    carbsPer100g: real().notNull(),
    fatPer100g: real().notNull(),
    fiberPer100g: real().notNull().default(0),
    instructions: text({ mode: "json" }).$type<string[]>().notNull().default([]),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [index("recipe_user").on(t.userId)]
);

export const recipeIngredients = sqliteTable(
  "recipe_ingredient",
  {
    id: id(),
    recipeId: text()
      .notNull()
      .references(() => recipes.id, { onDelete: "cascade" }),
    name: text().notNull(),
    quantity: real().notNull(),
    unit: text().notNull(),
    // Baker's percentage: quantity is a percentage of the base ingredient.
    isPercentage: bool(false),
    baseIngredientId: text(),
    caloriesPer100g: real().notNull(),
    proteinPer100g: real().notNull(),
    carbsPer100g: real().notNull(),
    fatPer100g: real().notNull(),
    fiberPer100g: real().notNull().default(0),
    isManualEntry: bool(false),
    dataSource: dataSource().notNull().default("MANUAL"),
    fatSecretId: text(),
    openFoodFactsId: text(),
    usdaFdcId: integer(),
    sortOrder: integer().notNull().default(0),
  },
  (t) => [index("recipe_ingredient_recipe").on(t.recipeId)]
);

export const favoriteFoods = sqliteTable(
  "favorite_food",
  {
    id: id(),
    userId: userId(),
    name: text().notNull(),
    brand: text(),
    imageUrl: text(),
    barcode: text(),
    caloriesPer100g: real().notNull(),
    proteinPer100g: real().notNull(),
    carbsPer100g: real().notNull(),
    fatPer100g: real().notNull(),
    fiberPer100g: real().notNull().default(0),
    sugarPer100g: real().notNull().default(0),
    sodiumPer100g: real().notNull().default(0),
    dataSource: dataSource().notNull(),
    fatSecretId: text(),
    openFoodFactsId: text(),
    usdaFdcId: integer(),
    defaultServingSize: real().notNull().default(100),
    defaultServingUnit: text().notNull().default("g"),
    createdAt: createdAt(),
  },
  (t) => [
    uniqueIndex("favorite_food_user_name_brand").on(t.userId, t.name, t.brand),
    // SQLite treats NULLs as distinct, so foods without a brand need their own rule.
    uniqueIndex("favorite_food_user_name").on(t.userId, t.name).where(sql`"brand" is null`),
  ]
);

export const searchCache = sqliteTable(
  "search_cache",
  {
    queryHash: text().primaryKey(),
    query: text().notNull(),
    results: text({ mode: "json" }).$type<FoodProduct[]>().notNull(),
    totalCount: integer().notNull(),
    sources: text({ mode: "json" }).$type<FoodSearchResult["sources"]>().notNull(),
    createdAt: createdAt(),
    expiresAt: date().notNull(),
  },
  (t) => [index("search_cache_expires").on(t.expiresAt)]
);

export const translationCache = sqliteTable(
  "translation_cache",
  {
    originalHash: text().primaryKey(),
    originalText: text().notNull(),
    detectedLang: text().notNull(),
    translatedText: text().notNull(),
    createdAt: createdAt(),
    expiresAt: date().notNull(),
  },
  (t) => [index("translation_cache_expires").on(t.expiresAt)]
);

// Access tokens for FatSecret and APNs. Isolates are short-lived, so a token kept
// only in memory would be requested far more often than those services like.
export const serviceTokens = sqliteTable("service_token", {
  name: text().primaryKey(),
  token: text().notNull(),
  expiresAt: date().notNull(),
});

export const pushSubscriptions = sqliteTable(
  "push_subscription",
  {
    id: id(),
    userId: userId(),
    deviceId: text().notNull(),
    apnToken: text().notNull(),
    appVersion: text(),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex("push_subscription_user_device").on(t.userId, t.deviceId)]
);

export const notificationSettings = sqliteTable("notification_settings", {
  id: id(),
  userId: userId().unique(),
  friendFoodLogged: bool(true),
  friendGoalReached: bool(true),
  friendAdded: bool(true),
  receiveNudges: bool(true),
  circleMealMomentEnabled: bool(true),
  circleAdhocCallsEnabled: bool(true),
  timezone: text().notNull().default("UTC"),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
});

export const nudges = sqliteTable(
  "nudge",
  {
    id: id(),
    fromUserId: userId(),
    toUserId: userId(),
    message: text(),
    createdAt: createdAt(),
  },
  (t) => [
    index("nudge_from_to").on(t.fromUserId, t.toUserId, t.createdAt),
    index("nudge_to").on(t.toUserId),
  ]
);

export const mealEstimations = sqliteTable(
  "meal_estimation",
  {
    id: id(),
    userId: userId(),
    rawInputText: text().notNull(),
    name: text().notNull(),
    totalCalories: real().notNull(),
    totalProtein: real().notNull(),
    totalCarbs: real().notNull(),
    totalFat: real().notNull(),
    totalGrams: real().notNull(),
    foodEntryId: text(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [index("meal_estimation_user").on(t.userId, t.updatedAt)]
);

export const mealEstimationIngredients = sqliteTable(
  "meal_estimation_ingredient",
  {
    id: id(),
    estimationId: text()
      .notNull()
      .references(() => mealEstimations.id, { onDelete: "cascade" }),
    rawLine: text().notNull(),
    ingredientName: text().notNull(),
    quantity: real().notNull(),
    unit: text().notNull(),
    normalizedGrams: real().notNull(),
    matchedProductId: text(),
    matchedProductName: text(),
    matchedProductBrand: text(),
    dataSource: dataSource(),
    caloriesPer100g: real(),
    proteinPer100g: real(),
    carbsPer100g: real(),
    fatPer100g: real(),
    calories: real().notNull().default(0),
    protein: real().notNull().default(0),
    carbs: real().notNull().default(0),
    fat: real().notNull().default(0),
    hasMatch: bool(false),
    parseError: text(),
    sortOrder: integer().notNull().default(0),
  },
  (t) => [index("meal_estimation_ingredient_estimation").on(t.estimationId)]
);

// One row per pair, with userAId < userBId.
export const friendships = sqliteTable(
  "friendship",
  {
    id: id(),
    userAId: userId(),
    userBId: userId(),
    status: text({ enum: ["PENDING", "ACCEPTED"] }).notNull().default("PENDING"),
    createdAt: createdAt(),
    acceptedAt: date(),
  },
  (t) => [
    uniqueIndex("friendship_pair").on(t.userAId, t.userBId),
    index("friendship_user_b").on(t.userBId),
  ]
);

// The primary key allows one active code per user.
export const friendCodes = sqliteTable("friend_code", {
  userId: userId().primaryKey(),
  code: text().notNull().unique(),
  expiresAt: date().notNull(),
  createdAt: createdAt(),
});

export const achievements = sqliteTable(
  "achievement",
  {
    userId: userId(),
    badgeId: text().notNull(),
    unlockedAt: createdAt(),
  },
  (t) => [primaryKey({ columns: [t.userId, t.badgeId] })]
);

export const circles = sqliteTable(
  "circle",
  {
    id: id(),
    name: text().notNull(),
    emoji: text().notNull().default("🍽️"),
    createdById: userId(),
    // IANA time zone that schedules are read in.
    timezone: text().notNull().default("UTC"),
    mealMomentWindowMinutes: integer().notNull().default(30),
    showEmptySlots: bool(true),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [index("circle_created_by").on(t.createdById)]
);

const circleId = () =>
  text()
    .notNull()
    .references(() => circles.id, { onDelete: "cascade" });

export const circleMembers = sqliteTable(
  "circle_member",
  {
    id: id(),
    circleId: circleId(),
    userId: userId(),
    role: text({ enum: ["OWNER", "MEMBER"] }).notNull().default("MEMBER"),
    joinedAt: createdAt(),
  },
  (t) => [
    uniqueIndex("circle_member_circle_user").on(t.circleId, t.userId),
    index("circle_member_user").on(t.userId),
  ]
);

export const circleSchedules = sqliteTable(
  "circle_schedule",
  {
    id: id(),
    circleId: circleId(),
    label: text().notNull(),
    // "HH:MM", 24h, in the circle's time zone.
    localTime: text().notNull(),
    // Bit 0 = Sunday ... bit 6 = Saturday.
    daysOfWeek: integer().notNull().default(127),
    enabled: bool(true),
    createdAt: createdAt(),
  },
  (t) => [index("circle_schedule_circle").on(t.circleId)]
);

export const mealMoments = sqliteTable(
  "meal_moment",
  {
    id: id(),
    circleId: circleId(),
    kind: text({ enum: ["SCHEDULED", "ADHOC"] }).notNull(),
    firedAt: date().notNull(),
    closesAt: date().notNull(),
    triggeredByUserId: text().references(() => users.id, { onDelete: "set null" }),
    scheduleId: text().references(() => circleSchedules.id, { onDelete: "set null" }),
    label: text().notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    index("meal_moment_circle_fired").on(t.circleId, t.firedAt),
    index("meal_moment_schedule").on(t.scheduleId, t.firedAt),
    index("meal_moment_triggered_by").on(t.triggeredByUserId),
  ]
);

// One slot per member, created when the moment fires so empty slots show up.
export const mealMomentEntries = sqliteTable(
  "meal_moment_entry",
  {
    id: id(),
    momentId: text()
      .notNull()
      .references(() => mealMoments.id, { onDelete: "cascade" }),
    userId: userId(),
    // Null while the member has not logged.
    foodEntryId: text(),
    loggedAtMs: integer(),
    photoUrl: text(),
    note: text(),
    mood: text(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    uniqueIndex("meal_moment_entry_moment_user").on(t.momentId, t.userId),
    index("meal_moment_entry_user").on(t.userId, t.createdAt),
  ]
);

export const mealMomentReactions = sqliteTable(
  "meal_moment_reaction",
  {
    entryId: text()
      .notNull()
      .references(() => mealMomentEntries.id, { onDelete: "cascade" }),
    userId: userId(),
    emoji: text().notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    primaryKey({ columns: [t.entryId, t.userId, t.emoji] }),
    index("meal_moment_reaction_user").on(t.userId),
  ]
);

export const shoppingLists = sqliteTable(
  "shopping_list",
  {
    id: id(),
    userId: userId(),
    name: text().notNull(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [index("shopping_list_user").on(t.userId)]
);

export const shoppingListItems = sqliteTable(
  "shopping_list_item",
  {
    id: id(),
    listId: text()
      .notNull()
      .references(() => shoppingLists.id, { onDelete: "cascade" }),
    name: text().notNull(),
    // Free text, because shops sell in packs, bunches and tins as well as grams.
    quantity: text(),
    checked: bool(false),
    sortOrder: integer().notNull().default(0),
    createdAt: createdAt(),
  },
  (t) => [index("shopping_list_item_list").on(t.listId)]
);

export const usersRelations = relations(users, ({ one, many }) => ({
  profile: one(profiles),
  achievements: many(achievements),
}));
export const profilesRelations = relations(profiles, ({ one }) => ({
  user: one(users, { fields: [profiles.userId], references: [users.id] }),
}));
export const achievementsRelations = relations(achievements, ({ one }) => ({
  user: one(users, { fields: [achievements.userId], references: [users.id] }),
}));
export const dailyLogsRelations = relations(dailyLogs, ({ many }) => ({
  entries: many(foodEntries),
}));
export const foodEntriesRelations = relations(foodEntries, ({ one }) => ({
  dailyLog: one(dailyLogs, { fields: [foodEntries.dailyLogId], references: [dailyLogs.id] }),
}));
export const recipesRelations = relations(recipes, ({ many }) => ({
  ingredients: many(recipeIngredients),
}));
export const recipeIngredientsRelations = relations(recipeIngredients, ({ one }) => ({
  recipe: one(recipes, { fields: [recipeIngredients.recipeId], references: [recipes.id] }),
}));
export const mealEstimationsRelations = relations(mealEstimations, ({ many }) => ({
  ingredients: many(mealEstimationIngredients),
}));
export const mealEstimationIngredientsRelations = relations(
  mealEstimationIngredients,
  ({ one }) => ({
    estimation: one(mealEstimations, {
      fields: [mealEstimationIngredients.estimationId],
      references: [mealEstimations.id],
    }),
  })
);
export const circlesRelations = relations(circles, ({ many }) => ({
  members: many(circleMembers),
  schedules: many(circleSchedules),
}));
export const circleMembersRelations = relations(circleMembers, ({ one }) => ({
  circle: one(circles, { fields: [circleMembers.circleId], references: [circles.id] }),
  user: one(users, { fields: [circleMembers.userId], references: [users.id] }),
}));
export const circleSchedulesRelations = relations(circleSchedules, ({ one }) => ({
  circle: one(circles, { fields: [circleSchedules.circleId], references: [circles.id] }),
}));
export const mealMomentsRelations = relations(mealMoments, ({ one, many }) => ({
  circle: one(circles, { fields: [mealMoments.circleId], references: [circles.id] }),
  entries: many(mealMomentEntries),
}));
export const mealMomentEntriesRelations = relations(mealMomentEntries, ({ one, many }) => ({
  moment: one(mealMoments, { fields: [mealMomentEntries.momentId], references: [mealMoments.id] }),
  user: one(users, { fields: [mealMomentEntries.userId], references: [users.id] }),
  reactions: many(mealMomentReactions),
}));
export const mealMomentReactionsRelations = relations(mealMomentReactions, ({ one }) => ({
  entry: one(mealMomentEntries, {
    fields: [mealMomentReactions.entryId],
    references: [mealMomentEntries.id],
  }),
}));
export const shoppingListsRelations = relations(shoppingLists, ({ many }) => ({
  items: many(shoppingListItems),
}));
export const shoppingListItemsRelations = relations(shoppingListItems, ({ one }) => ({
  list: one(shoppingLists, { fields: [shoppingListItems.listId], references: [shoppingLists.id] }),
}));
