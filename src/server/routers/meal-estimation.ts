import { TRPCError } from "@trpc/server";
import { and, asc, count, desc, eq, getTableColumns, sql } from "drizzle-orm";
import { z } from "zod";
import { db, insertMany, runBatch } from "@/db";
import { newId } from "@/db/id";
import { FOOD_DATA_SOURCES, mealEstimationIngredients, mealEstimations } from "@/db/schema";
import { afterCursor, cursorSchema, toPage } from "../pagination";
import { router, protectedProcedure } from "../trpc";

// Zod schema for meal estimation ingredients
const ingredientSchema = z.object({
  rawLine: z.string(),
  ingredientName: z.string(),
  quantity: z.number(),
  unit: z.string(),
  normalizedGrams: z.number(),
  matchedProductId: z.string().nullable(),
  matchedProductName: z.string().nullable(),
  matchedProductBrand: z.string().nullable(),
  dataSource: z.enum(FOOD_DATA_SOURCES).nullable(),
  caloriesPer100g: z.number().nullable(),
  proteinPer100g: z.number().nullable(),
  carbsPer100g: z.number().nullable(),
  fatPer100g: z.number().nullable(),
  calories: z.number().default(0),
  protein: z.number().default(0),
  carbs: z.number().default(0),
  fat: z.number().default(0),
  hasMatch: z.boolean(),
  parseError: z.string().nullable(),
  sortOrder: z.number().default(0),
});

// Zod schema for creating a meal estimation
const createEstimationSchema = z.object({
  rawInputText: z.string(),
  name: z.string(),
  totalCalories: z.number(),
  totalProtein: z.number(),
  totalCarbs: z.number(),
  totalFat: z.number(),
  totalGrams: z.number(),
  ingredients: z.array(ingredientSchema),
  foodEntryId: z.string().optional(),
});

// Zod schema for updating a meal estimation
const updateEstimationSchema = z.object({
  id: z.string(),
  data: createEstimationSchema,
});

const isOwn = (userId: string, id: string) =>
  and(eq(mealEstimations.id, id), eq(mealEstimations.userId, userId));

async function findOwnEstimation(userId: string, id: string, message = "Meal estimation not found") {
  const estimation = await db.query.mealEstimations.findFirst({
    where: isOwn(userId, id),
    with: { ingredients: { orderBy: [asc(mealEstimationIngredients.sortOrder), sql`rowid`] } },
  });
  if (!estimation) throw new TRPCError({ code: "NOT_FOUND", message });
  return estimation;
}

export const mealEstimationRouter = router({
  // Create a new meal estimation
  create: protectedProcedure
    .meta({ openapi: { method: "POST", path: "/meal-estimations" } })
    .input(createEstimationSchema)
    .output(z.any())
    .mutation(async ({ ctx, input: { ingredients, ...estimation } }) => {
      const id = newId();
      await runBatch([
        ctx.db.insert(mealEstimations).values({ id, userId: ctx.user.id, ...estimation }),
        ...insertMany(
          mealEstimationIngredients,
          ingredients.map((ingredient) => ({ ...ingredient, estimationId: id }))
        ),
      ]);
      return findOwnEstimation(ctx.user.id, id);
    }),

  // List user's meal estimations
  list: protectedProcedure
    .meta({ openapi: { method: "GET", path: "/meal-estimations" } })
    .input(
      z
        .object({
          limit: z.number().min(1).max(50).default(20),
          cursor: cursorSchema.optional(),
        })
        .optional()
    )
    .output(z.any())
    .query(async ({ ctx, input }) => {
      const limit = input?.limit ?? 20;
      const rows = await ctx.db
        .select({
          ...getTableColumns(mealEstimations),
          ingredientCount: count(mealEstimationIngredients.id),
        })
        .from(mealEstimations)
        .leftJoin(
          mealEstimationIngredients,
          eq(mealEstimationIngredients.estimationId, mealEstimations.id)
        )
        .where(
          and(
            eq(mealEstimations.userId, ctx.user.id),
            afterCursor(input?.cursor, mealEstimations.updatedAt, mealEstimations.id)
          )
        )
        .groupBy(mealEstimations.id)
        .orderBy(desc(mealEstimations.updatedAt), desc(mealEstimations.id))
        .limit(limit + 1);

      const page = toPage(rows, limit, (row) => row.updatedAt);
      return {
        items: page.items.map(({ userId: _, rawInputText: __, foodEntryId, ...row }) => ({
          ...row,
          hasBeenLogged: !!foodEntryId,
        })),
        nextCursor: page.nextCursor ?? undefined,
      };
    }),

  // Get single estimation by ID
  getById: protectedProcedure
    .meta({ openapi: { method: "GET", path: "/meal-estimations/{id}" } })
    .input(z.object({ id: z.string() }))
    .output(z.any())
    .query(({ ctx, input }) => findOwnEstimation(ctx.user.id, input.id)),

  // Update meal estimation
  update: protectedProcedure
    .meta({ openapi: { method: "PUT", path: "/meal-estimations/{id}" } })
    .input(updateEstimationSchema)
    .output(z.any())
    .mutation(async ({ ctx, input: { id, data } }) => {
      await findOwnEstimation(
        ctx.user.id,
        id,
        "Meal estimation not found or you don't have permission to edit it"
      );
      const { ingredients, ...estimation } = data;
      await runBatch([
        ctx.db.update(mealEstimations).set(estimation).where(eq(mealEstimations.id, id)),
        ctx.db
          .delete(mealEstimationIngredients)
          .where(eq(mealEstimationIngredients.estimationId, id)),
        ...insertMany(
          mealEstimationIngredients,
          ingredients.map((ingredient) => ({ ...ingredient, estimationId: id }))
        ),
      ]);
      return findOwnEstimation(ctx.user.id, id);
    }),

  // Update food entry reference after logging
  linkFoodEntry: protectedProcedure
    .meta({ openapi: { method: "POST", path: "/meal-estimations/{estimationId}/link" } })
    .input(
      z.object({
        estimationId: z.string(),
        foodEntryId: z.string(),
      })
    )
    .output(z.any())
    .mutation(async ({ ctx, input }) => {
      const [estimation] = await ctx.db
        .update(mealEstimations)
        .set({ foodEntryId: input.foodEntryId })
        .where(isOwn(ctx.user.id, input.estimationId))
        .returning();
      if (!estimation) {
        throw new TRPCError({ code: "NOT_FOUND", message: "Meal estimation not found" });
      }
      return estimation;
    }),

  // Delete meal estimation
  delete: protectedProcedure
    .meta({ openapi: { method: "DELETE", path: "/meal-estimations/{id}" } })
    .input(z.object({ id: z.string() }))
    .output(z.any())
    .mutation(async ({ ctx, input }) => {
      const { meta } = await ctx.db.delete(mealEstimations).where(isOwn(ctx.user.id, input.id));
      if (meta.changes === 0) {
        throw new TRPCError({
          code: "NOT_FOUND",
          message: "Meal estimation not found or you don't have permission to delete it",
        });
      }
      return { success: true };
    }),
});
