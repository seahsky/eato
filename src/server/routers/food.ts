import { z } from "zod";
import { TRPCError } from "@trpc/server";
import { and, asc, count, desc, eq, gte, lt, max, sql } from "drizzle-orm";
import { db, runBatch } from "@/db";
import { favoriteFoods, foodEntries, FOOD_DATA_SOURCES } from "@/db/schema";
import { isoDateSchema } from "@/lib/openapi-helpers";
import type { QuickAccessFood } from "@/types/food";
import { router, protectedProcedure } from "../trpc";
import { getProductByBarcode, getProductById } from "../services/fatsecret";
import { searchFoods, searchFoodsFast } from "../services/food-search";
import {
  addToDailyLog,
  dayStart,
  logFoodEntries,
  nutritionDelta,
  type FoodEntry,
} from "../services/foodLogger";
import { analyzeFoodImage } from "../services/openai";
import { isOwnPhotoUrl, presignFoodPhotoUpload } from "../services/r2";
import { cleanupExpiredCache, clearCachedResults } from "../services/search-cache";

const editableEntrySchema = z.object({
  name: z.string().min(1).max(200),
  barcode: z.string().optional(),
  brand: z.string().max(100).nullable().optional(),
  // Only photos uploaded through presignPhoto.
  imageUrl: z
    .string()
    .max(2048)
    .refine((url) => !url || isOwnPhotoUrl(url), "imageUrl must be an R2 public URL")
    .optional(),
  calories: z.number().min(0),
  protein: z.number().min(0).optional(),
  carbs: z.number().min(0).optional(),
  fat: z.number().min(0).optional(),
  fiber: z.number().min(0).optional(),
  sugar: z.number().min(0).optional(),
  sodium: z.number().min(0).optional(),
  servingSize: z.number().min(0),
  servingUnit: z.string(),
  mealGroupId: z.string().optional(),
  mood: z.string().max(10).optional(),
  note: z.string().max(500).optional(),
  isManualEntry: z.boolean(),
  dataSource: z.enum(FOOD_DATA_SOURCES),
  fatSecretId: z.string().optional(),
  // Legacy fields for backward compatibility
  openFoodFactsId: z.string().optional(),
  usdaFdcId: z.number().optional(),
});

const foodEntrySchema = editableEntrySchema.extend({
  consumedAt: isoDateSchema,
  isManualEntry: z.boolean().default(false),
  dataSource: z.enum(FOOD_DATA_SOURCES).default("MANUAL"),
});

type FoodIdentity = Pick<FoodEntry, "name" | "fatSecretId" | "openFoodFactsId" | "usdaFdcId">;

function productId(food: FoodIdentity): string {
  if (food.fatSecretId) return `fs_${food.fatSecretId}`;
  if (food.openFoodFactsId) return `off_${food.openFoodFactsId}`;
  if (food.usdaFdcId) return `usda_${food.usdaFdcId}`;
  return `manual_${food.name}`;
}

function toQuickAccessFood(
  entry: FoodEntry,
  extra: Pick<QuickAccessFood, "isFavorite" | "logCount">
): QuickAccessFood {
  const per100g = (value: number | null) =>
    entry.servingSize > 0 ? Math.round(((value ?? 0) / entry.servingSize) * 100) : 0;
  return {
    id: productId(entry),
    dataSource: entry.dataSource,
    fatSecretId: entry.fatSecretId,
    barcode: entry.barcode,
    fdcId: entry.usdaFdcId,
    name: entry.name,
    brand: entry.brand,
    imageUrl: entry.imageUrl,
    caloriesPer100g:
      entry.servingSize > 0 ? per100g(entry.calories) : Math.round(entry.calories),
    proteinPer100g: per100g(entry.protein),
    carbsPer100g: per100g(entry.carbs),
    fatPer100g: per100g(entry.fat),
    fiberPer100g: per100g(entry.fiber),
    sugarPer100g: per100g(entry.sugar),
    sodiumPer100g: per100g(entry.sodium),
    servingSize: entry.servingSize,
    servingUnit: entry.servingUnit,
    servingSizeText: `${entry.servingSize}${entry.servingUnit}`,
    lastLoggedAt: entry.consumedAt.toISOString(),
    defaultServingSize: entry.servingSize,
    defaultServingUnit: entry.servingUnit,
    ...extra,
  };
}

async function findOwnEntry(userId: string, id: string): Promise<FoodEntry> {
  const entry = await db.query.foodEntries.findFirst({
    where: and(eq(foodEntries.id, id), eq(foodEntries.userId, userId)),
  });
  if (!entry) throw new TRPCError({ code: "NOT_FOUND", message: "Entry not found" });
  return entry;
}

const QUICK_ACCESS_LIMIT = 15;

/** Foods the user logged in the last `days` days, grouped by name and brand. */
function groupedFoods(userId: string, days: number) {
  const since = new Date(Date.now() - days * 24 * 60 * 60 * 1000);
  const timesLogged = count();
  const lastConsumed = max(foodEntries.consumedAt);
  const query = db
    .select({
      // SQLite fills these from the row that max() picked: the latest entry.
      entry: foodEntries,
      timesLogged,
      lastConsumed,
      isFavorite: sql<number>`${favoriteFoods.id} is not null`,
    })
    .from(foodEntries)
    .leftJoin(
      favoriteFoods,
      and(
        eq(favoriteFoods.userId, foodEntries.userId),
        eq(favoriteFoods.name, foodEntries.name),
        sql`coalesce(${favoriteFoods.brand}, '') = coalesce(${foodEntries.brand}, '')`
      )
    )
    .where(and(eq(foodEntries.userId, userId), gte(foodEntries.consumedAt, since)))
    .groupBy(foodEntries.name, sql`coalesce(${foodEntries.brand}, '')`)
    .$dynamic();
  return { query, timesLogged, lastConsumed };
}

export const foodRouter = router({
  // Unified search across USDA and Open Food Facts
  search: protectedProcedure
    .meta({ openapi: { method: "GET", path: "/food/search" } })
    .input(
      z.object({
        query: z.string().min(2),
        page: z.number().min(1).default(1),
      })
    )
    .output(z.any())
    .query(async ({ input }) => {
      return searchFoods(input.query, input.page);
    }),

  // Fast search - returns cached results or fastest API response
  // Use this for progressive loading (shows results faster)
  searchFast: protectedProcedure
    .meta({ openapi: { method: "GET", path: "/food/search-fast" } })
    .input(
      z.object({
        query: z.string().min(2),
      })
    )
    .output(z.any())
    .query(async ({ input }) => {
      return searchFoodsFast(input.query);
    }),

  // Batch search - search for multiple ingredients in parallel
  // Used by meal calculator to lookup all ingredients at once
  batchSearch: protectedProcedure
    .meta({ openapi: { method: "POST", path: "/food/batch-search" } })
    .input(
      z.object({
        queries: z
          .array(
            z.object({
              id: z.string(),
              query: z.string().min(2),
            })
          )
          .max(15),
      })
    )
    .output(z.any())
    .query(async ({ input }) => {
      const results = await Promise.allSettled(
        input.queries.map(({ id, query }) =>
          searchFoodsFast(query, 5).then((result) => ({
            id,
            query,
            products: result.products.slice(0, 3),
          }))
        )
      );

      return results.map((result, index) => {
        if (result.status === "fulfilled") {
          return result.value;
        }
        return {
          id: input.queries[index].id,
          query: input.queries[index].query,
          products: [],
          error: "Search failed",
        };
      });
    }),

  // Analyze a food photo using AI vision and return matched products
  analyzePhoto: protectedProcedure
    .meta({ openapi: { method: "POST", path: "/food/analyze-photo" } })
    .input(
      z.object({
        image: z.string().max(2 * 1024 * 1024, "Image too large (max ~1.5MB)"),
      })
    )
    .output(z.any())
    .mutation(async ({ input }) => {
      const items = await analyzeFoodImage(input.image);

      if (items.length === 0) {
        return [];
      }

      // Search FatSecret for each identified item in parallel
      const results = await Promise.allSettled(
        items.map(({ name }) =>
          searchFoodsFast(name, 5).then((result) => ({
            query: name,
            products: result.products.slice(0, 3),
          }))
        )
      );

      return items.map((item, index) => {
        const result = results[index];
        const products =
          result.status === "fulfilled" ? result.value.products : [];
        const product = products[0] ?? null;

        const id = crypto.randomUUID();
        const grams = Math.round(item.estimatedGrams);

        if (product) {
          const factor = grams / 100;
          return {
            id,
            ingredientName: item.name,
            quantity: grams,
            normalizedGrams: grams,
            matchedProduct: product,
            calories: Math.round(product.caloriesPer100g * factor),
            protein:
              Math.round((product.proteinPer100g ?? 0) * factor * 10) / 10,
            carbs: Math.round((product.carbsPer100g ?? 0) * factor * 10) / 10,
            fat: Math.round((product.fatPer100g ?? 0) * factor * 10) / 10,
            servingSize: grams,
            servingUnit: "g",
          };
        }

        return {
          id,
          ingredientName: item.name,
          quantity: grams,
          normalizedGrams: grams,
          matchedProduct: null,
          calories: 0,
          protein: 0,
          carbs: 0,
          fat: 0,
          servingSize: grams,
          servingUnit: "g",
        };
      });
    }),

  // Get a presigned PUT URL for direct R2 upload from the iOS client.
  // The client PUTs the image bytes to `uploadUrl`, then sends `publicUrl`
  // back as the entry's imageUrl when calling `food.log`.
  presignPhoto: protectedProcedure
    .meta({ openapi: { method: "POST", path: "/food/photos/presign" } })
    .input(
      z.object({
        contentType: z
          .enum(["image/jpeg", "image/png"])
          .default("image/jpeg"),
      })
    )
    .output(
      z.object({
        uploadUrl: z.string().url(),
        publicUrl: z.string().url(),
        key: z.string(),
      })
    )
    .mutation(async ({ ctx, input }) => {
      return presignFoodPhotoUpload(ctx.user.id, input.contentType);
    }),

  // Get product by barcode (FatSecret)
  getByBarcode: protectedProcedure
    .meta({ openapi: { method: "GET", path: "/food/barcode/{barcode}" } })
    .input(z.object({ barcode: z.string() }))
    .output(z.any())
    .query(async ({ input }) => {
      const product = await getProductByBarcode(input.barcode);
      if (!product) {
        throw new TRPCError({
          code: "NOT_FOUND",
          message: "Product not found",
        });
      }
      return product;
    }),

  // Get FatSecret food by food_id
  getByFatSecretId: protectedProcedure
    .meta({ openapi: { method: "GET", path: "/food/fatsecret/{foodId}" } })
    .input(z.object({ foodId: z.string() }))
    .output(z.any())
    .query(async ({ input }) => {
      const food = await getProductById(input.foodId);
      if (!food) {
        throw new TRPCError({
          code: "NOT_FOUND",
          message: "Food not found",
        });
      }
      return food;
    }),

  // Log food entry (self only).
  log: protectedProcedure
    .meta({ openapi: { method: "POST", path: "/food/entries" } })
    .input(foodEntrySchema)
    .output(z.any())
    .mutation(async ({ ctx, input: { consumedAt, ...entry } }) => {
      const [created] = await logFoodEntries({
        userId: ctx.user.id,
        date: consumedAt,
        entries: [entry],
      });
      return created;
    }),

  // Batch log multiple food entries at once (meal group)
  batchLog: protectedProcedure
    .meta({ openapi: { method: "POST", path: "/food/batch-log" } })
    .input(
      z.object({
        entries: z.array(foodEntrySchema).min(1).max(15),
        mealGroupId: z.string(),
        consumedAt: isoDateSchema,
      })
    )
    .output(z.any())
    .mutation(async ({ ctx, input }) => {
      const { mealGroupId } = input;
      const entries = await logFoodEntries({
        userId: ctx.user.id,
        date: input.consumedAt,
        entries: input.entries.map(({ consumedAt: _, ...entry }) => ({ ...entry, mealGroupId })),
      });
      return { entries, mealGroupId };
    }),

  // Get a single entry by ID
  getById: protectedProcedure
    .meta({ openapi: { method: "GET", path: "/food/entries/{id}" } })
    .input(z.object({ id: z.string() }))
    .output(z.any())
    .query(({ ctx, input }) => findOwnEntry(ctx.user.id, input.id)),

  // Get entries for a date
  getByDate: protectedProcedure
    .meta({ openapi: { method: "GET", path: "/food/entries/by-date" } })
    .input(z.object({ date: isoDateSchema }))
    .output(z.any())
    .query(({ ctx, input }) => {
      const start = dayStart(input.date);
      const end = new Date(start.getTime() + 24 * 60 * 60 * 1000);
      return ctx.db.query.foodEntries.findMany({
        where: and(
          eq(foodEntries.userId, ctx.user.id),
          gte(foodEntries.consumedAt, start),
          lt(foodEntries.consumedAt, end)
        ),
        // Entries of a day share one consumedAt, so fall back to insertion order.
        orderBy: [asc(foodEntries.consumedAt), sql`rowid`],
      });
    }),

  // Update entry (owner only).
  update: protectedProcedure
    .meta({ openapi: { method: "PUT", path: "/food/entries/{id}" } })
    .input(
      z.object({
        id: z.string(),
        data: editableEntrySchema.partial(),
      })
    )
    .output(z.any())
    .mutation(async ({ ctx, input }) => {
      const entry = await findOwnEntry(ctx.user.id, input.id);
      const changes = Object.fromEntries(
        Object.entries(input.data).filter(([, value]) => value !== undefined)
      ) as Partial<FoodEntry>;
      if (Object.keys(changes).length === 0) return entry;

      const updated = { ...entry, ...changes };
      const update = ctx.db.update(foodEntries).set(changes).where(eq(foodEntries.id, entry.id));
      await runBatch(
        entry.dailyLogId
          ? [update, addToDailyLog(entry.dailyLogId, nutritionDelta(entry, updated))]
          : [update]
      );
      return updated;
    }),

  // Delete entry (owner only).
  delete: protectedProcedure
    .meta({ openapi: { method: "DELETE", path: "/food/entries/{id}" } })
    .input(z.object({ id: z.string() }))
    .output(z.object({ success: z.boolean() }))
    .mutation(async ({ ctx, input }) => {
      const entry = await findOwnEntry(ctx.user.id, input.id);
      const remove = ctx.db.delete(foodEntries).where(eq(foodEntries.id, entry.id));
      await runBatch(
        entry.dailyLogId
          ? [remove, addToDailyLog(entry.dailyLogId, nutritionDelta(entry, null))]
          : [remove]
      );
      return { success: true };
    }),

  // Get recent unique foods (last 14 days)
  getRecentFoods: protectedProcedure
    .meta({ openapi: { method: "GET", path: "/food/recent" } })
    .input(z.void())
    .output(z.any())
    .query(async ({ ctx }) => {
      const { query, lastConsumed } = groupedFoods(ctx.user.id, 14);
      const foods = await query.orderBy(desc(lastConsumed)).limit(QUICK_ACCESS_LIMIT);
      return foods.map(({ entry, isFavorite }) =>
        toQuickAccessFood(entry, { isFavorite: Boolean(isFavorite) })
      );
    }),

  // Get frequently logged foods (3+ times in last 30 days)
  getFrequentFoods: protectedProcedure
    .meta({ openapi: { method: "GET", path: "/food/frequent" } })
    .input(z.void())
    .output(z.any())
    .query(async ({ ctx }) => {
      const { query, timesLogged } = groupedFoods(ctx.user.id, 30);
      const foods = await query
        .having(gte(timesLogged, 3))
        .orderBy(desc(timesLogged))
        .limit(QUICK_ACCESS_LIMIT);
      return foods.map((food) =>
        toQuickAccessFood(food.entry, {
          isFavorite: Boolean(food.isFavorite),
          logCount: food.timesLogged,
        })
      );
    }),

  // Get user's favorite foods
  getFavoriteFoods: protectedProcedure
    .meta({ openapi: { method: "GET", path: "/food/favorites" } })
    .input(z.void())
    .output(z.any())
    .query(async ({ ctx }) => {
      const favorites = await ctx.db.query.favoriteFoods.findMany({
        where: eq(favoriteFoods.userId, ctx.user.id),
        orderBy: desc(favoriteFoods.createdAt),
      });

      return favorites.map((fav) => ({
        id: productId(fav),
        dataSource: fav.dataSource,
        fatSecretId: fav.fatSecretId,
        barcode: fav.barcode,
        fdcId: fav.usdaFdcId,
        name: fav.name,
        brand: fav.brand,
        imageUrl: fav.imageUrl,
        caloriesPer100g: fav.caloriesPer100g,
        proteinPer100g: fav.proteinPer100g,
        carbsPer100g: fav.carbsPer100g,
        fatPer100g: fav.fatPer100g,
        fiberPer100g: fav.fiberPer100g,
        sugarPer100g: fav.sugarPer100g,
        sodiumPer100g: fav.sodiumPer100g,
        servingSize: fav.defaultServingSize,
        servingUnit: fav.defaultServingUnit,
        servingSizeText: `${fav.defaultServingSize}${fav.defaultServingUnit}`,
        isFavorite: true,
        defaultServingSize: fav.defaultServingSize,
        defaultServingUnit: fav.defaultServingUnit,
      }));
    }),

  // Toggle favorite status for a food
  toggleFavorite: protectedProcedure
    .meta({ openapi: { method: "POST", path: "/food/favorites/toggle" } })
    .input(
      z.object({
        name: z.string(),
        brand: z.string().nullable(),
        imageUrl: z.string().nullable(),
        barcode: z.string().nullable(),
        caloriesPer100g: z.number(),
        proteinPer100g: z.number(),
        carbsPer100g: z.number(),
        fatPer100g: z.number(),
        fiberPer100g: z.number().default(0),
        sugarPer100g: z.number().default(0),
        sodiumPer100g: z.number().default(0),
        dataSource: z.enum(FOOD_DATA_SOURCES),
        fatSecretId: z.string().nullable().optional(),
        openFoodFactsId: z.string().nullable().optional(),
        usdaFdcId: z.number().nullable().optional(),
        defaultServingSize: z.number().default(100),
        defaultServingUnit: z.string().default("g"),
      })
    )
    .output(z.object({ isFavorite: z.boolean() }))
    .mutation(async ({ ctx, input }) => {
      const removed = await ctx.db
        .delete(favoriteFoods)
        .where(
          and(
            eq(favoriteFoods.userId, ctx.user.id),
            eq(favoriteFoods.name, input.name),
            sql`coalesce(${favoriteFoods.brand}, '') = ${input.brand ?? ""}`
          )
        );
      if (removed.meta.changes > 0) return { isFavorite: false };

      await ctx.db
        .insert(favoriteFoods)
        .values({ userId: ctx.user.id, ...input })
        .onConflictDoNothing();
      return { isFavorite: true };
    }),

  // Clear search cache for debugging
  clearSearchCache: protectedProcedure
    .meta({ openapi: { method: "POST", path: "/food/clear-search-cache" } })
    .input(
      z.object({
        query: z.string().optional(),
      })
    )
    .output(z.object({ cleared: z.number(), query: z.string().nullable() }))
    .mutation(async ({ input: { query } }) =>
      query
        ? { cleared: await clearCachedResults(query), query }
        : { cleared: await cleanupExpiredCache(), query: null }
    ),
});
