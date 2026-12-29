import { TRPCError } from "@trpc/server";
import { and, asc, desc, eq, sql } from "drizzle-orm";
import { z } from "zod";
import { db, insertMany, runBatch } from "@/db";
import { newId } from "@/db/id";
import { recipeIngredients, recipes } from "@/db/schema";
import { isoDateSchema } from "@/lib/openapi-helpers";
import { calculateRecipeNutrition, calculatePortionNutrition } from "@/lib/recipe-calculator";
import { router, protectedProcedure } from "../trpc";
import { addFoodEntries } from "../services/foodLogger";

// Zod schema for recipe ingredients
const ingredientSchema = z.object({
  id: z.string().optional(), // Client-side ID for UI management
  name: z.string().min(1).max(100),
  quantity: z.number().min(0),
  unit: z.enum(["g", "kg", "ml", "L", "%"]),
  isPercentage: z.boolean().default(false),
  baseIngredientId: z.string().optional().nullable(),
  caloriesPer100g: z.number().min(0),
  proteinPer100g: z.number().min(0).default(0),
  carbsPer100g: z.number().min(0).default(0),
  fatPer100g: z.number().min(0).default(0),
  fiberPer100g: z.number().min(0).default(0),
  isManualEntry: z.boolean().default(false),
  openFoodFactsId: z.string().optional().nullable(),
  sortOrder: z.number().default(0),
});

// Zod schema for creating a recipe
const createRecipeSchema = z.object({
  name: z.string().min(1).max(200),
  description: z.string().optional(),
  imageUrl: z.string().optional(),
  yieldWeight: z.number().min(1),
  yieldUnit: z.string().default("g"),
  ingredients: z.array(ingredientSchema).min(1),
  instructions: z.array(z.string().min(1).max(2000)).max(50).optional(),
});

// Zod schema for logging a recipe portion
const logRecipeSchema = z.object({
  recipeId: z.string(),
  consumedWeight: z.number().min(0),
  consumedAt: isoDateSchema,
});

type RecipeInput = z.infer<typeof createRecipeSchema>;

const withIngredients = {
  ingredients: { orderBy: [asc(recipeIngredients.sortOrder), sql`rowid`] },
};

async function findOwnRecipe(userId: string, id: string, message = "Recipe not found") {
  const recipe = await db.query.recipes.findFirst({
    where: and(eq(recipes.id, id), eq(recipes.userId, userId)),
    with: withIngredients,
  });
  if (!recipe) throw new TRPCError({ code: "NOT_FOUND", message });
  return recipe;
}

function checkPercentages(ingredients: RecipeInput["ingredients"]) {
  for (const ingredient of ingredients.filter((i) => i.isPercentage)) {
    if (!ingredient.baseIngredientId) {
      throw new TRPCError({
        code: "BAD_REQUEST",
        message: `Percentage ingredient "${ingredient.name}" must have a base ingredient`,
      });
    }
    const baseExists = ingredients.some(
      (i) => i.id === ingredient.baseIngredientId && !i.isPercentage
    );
    if (!baseExists) {
      throw new TRPCError({
        code: "BAD_REQUEST",
        message: `Base ingredient for "${ingredient.name}" not found or is also a percentage`,
      });
    }
  }
}

/** Splits a validated recipe into its row, with nutrition, and its ingredient rows. */
function toRows(recipeId: string, { ingredients, ...recipe }: RecipeInput) {
  checkPercentages(ingredients);
  return {
    recipe: { ...recipe, ...calculateRecipeNutrition(ingredients, recipe.yieldWeight) },
    // Client-side IDs only link percentages to their base within one request.
    ingredients: ingredients.map(({ id: _, ...ingredient }) => ({ ...ingredient, recipeId })),
  };
}

export const recipeRouter = router({
  // Create a new recipe
  create: protectedProcedure
    .meta({ openapi: { method: "POST", path: "/recipes" } })
    .input(createRecipeSchema)
    .output(z.any())
    .mutation(async ({ ctx, input }) => {
      const id = newId();
      const rows = toRows(id, input);
      await runBatch([
        ctx.db.insert(recipes).values({ id, userId: ctx.user.id, ...rows.recipe }),
        ...insertMany(recipeIngredients, rows.ingredients),
      ]);
      return findOwnRecipe(ctx.user.id, id);
    }),

  // Get the user's recipes
  list: protectedProcedure
    .meta({ openapi: { method: "GET", path: "/recipes" } })
    .input(z.void())
    .output(z.any())
    .query(async ({ ctx }) => ({
      userRecipes: await ctx.db.query.recipes.findMany({
        where: eq(recipes.userId, ctx.user.id),
        with: withIngredients,
        orderBy: desc(recipes.updatedAt),
      }),
    })),

  // Get single recipe by ID
  getById: protectedProcedure
    .meta({ openapi: { method: "GET", path: "/recipes/{id}" } })
    .input(z.object({ id: z.string() }))
    .output(z.any())
    .query(async ({ ctx, input }) => ({
      ...(await findOwnRecipe(ctx.user.id, input.id)),
      user: { id: ctx.user.id, name: ctx.user.name },
      isOwner: true,
    })),

  // Update recipe
  update: protectedProcedure
    .meta({ openapi: { method: "PUT", path: "/recipes/{id}" } })
    .input(
      z.object({
        id: z.string(),
        data: createRecipeSchema,
      })
    )
    .output(z.any())
    .mutation(async ({ ctx, input: { id, data } }) => {
      await findOwnRecipe(
        ctx.user.id,
        id,
        "Recipe not found or you don't have permission to edit it"
      );
      const rows = toRows(id, data);
      await runBatch([
        ctx.db.update(recipes).set(rows.recipe).where(eq(recipes.id, id)),
        ctx.db.delete(recipeIngredients).where(eq(recipeIngredients.recipeId, id)),
        ...insertMany(recipeIngredients, rows.ingredients),
      ]);
      return findOwnRecipe(ctx.user.id, id);
    }),

  // Delete recipe
  delete: protectedProcedure
    .meta({ openapi: { method: "DELETE", path: "/recipes/{id}" } })
    .input(z.object({ id: z.string() }))
    .output(z.object({ success: z.boolean() }))
    .mutation(async ({ ctx, input }) => {
      const { meta } = await ctx.db
        .delete(recipes)
        .where(and(eq(recipes.id, input.id), eq(recipes.userId, ctx.user.id)));
      if (meta.changes === 0) {
        throw new TRPCError({
          code: "NOT_FOUND",
          message: "Recipe not found or you don't have permission to delete it",
        });
      }
      return { success: true };
    }),

  // Log a portion of a recipe as a food entry
  log: protectedProcedure
    .meta({ openapi: { method: "POST", path: "/recipes/log" } })
    .input(logRecipeSchema)
    .output(z.any())
    .mutation(async ({ ctx, input }) => {
      const recipe = await findOwnRecipe(ctx.user.id, input.recipeId);
      const [entry] = await addFoodEntries({
        userId: ctx.user.id,
        date: input.consumedAt,
        entries: [
          {
            ...calculatePortionNutrition(recipe, input.consumedWeight),
            name: recipe.name,
            imageUrl: recipe.imageUrl,
            servingSize: input.consumedWeight,
            servingUnit: "g",
            recipeId: recipe.id,
          },
        ],
      });
      return entry;
    }),

  // Get recent recipes for quick access carousel
  getRecent: protectedProcedure
    .meta({ openapi: { method: "GET", path: "/recipes/recent" } })
    .input(z.object({ limit: z.number().min(1).max(10).default(5) }))
    .output(z.any())
    .query(({ ctx, input }) =>
      ctx.db.query.recipes.findMany({
        where: eq(recipes.userId, ctx.user.id),
        columns: {
          id: true,
          name: true,
          imageUrl: true,
          caloriesPer100g: true,
          proteinPer100g: true,
          carbsPer100g: true,
          fatPer100g: true,
          yieldWeight: true,
          yieldUnit: true,
          updatedAt: true,
        },
        orderBy: desc(recipes.updatedAt),
        limit: input.limit,
      })
    ),

  // Search recipes by name
  search: protectedProcedure
    .meta({ openapi: { method: "GET", path: "/recipes/search" } })
    .input(z.object({ query: z.string().min(1) }))
    .output(z.any())
    .query(async ({ ctx, input }) => {
      const pattern = `%${input.query.replace(/[\\%_]/g, "\\$&")}%`;
      const found = await ctx.db.query.recipes.findMany({
        where: and(
          eq(recipes.userId, ctx.user.id),
          sql`${recipes.name} like ${pattern} escape '\\'`
        ),
        orderBy: desc(recipes.updatedAt),
      });
      const user = { id: ctx.user.id, name: ctx.user.name };
      return found.map((recipe) => ({ ...recipe, user, isOwner: true }));
    }),

  // Preview nutrition calculation (for recipe builder UI)
  previewNutrition: protectedProcedure
    .meta({ openapi: { method: "POST", path: "/recipes/preview-nutrition" } })
    .input(
      z.object({
        ingredients: z.array(ingredientSchema),
        yieldWeight: z.number().min(1),
      })
    )
    .output(z.any())
    .query(({ input }) => calculateRecipeNutrition(input.ingredients, input.yieldWeight)),
});
