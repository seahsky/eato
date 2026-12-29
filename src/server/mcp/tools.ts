import { TRPCError } from "@trpc/server";
import type { AuthInfo, McpServer } from "@modelcontextprotocol/server";
import { isClerkAuthInfo } from "@clerk/mcp-tools/fetch";
import { z } from "zod";
import { calculateTotalIngredientWeight } from "@/lib/recipe-calculator";
import { createContextForClerkUser } from "@/server/context";
import { appRouter } from "@/server/routers";
import { shoppingItemInputSchema } from "@/server/routers/shopping-list";
import { searchFoods } from "@/server/services/food-search";
import { createCallerFactory } from "@/server/trpc";

const createCaller = createCallerFactory(appRouter);
type Caller = ReturnType<typeof createCaller>;

const nutritionShape = {
  caloriesPer100g: z.number().min(0).max(900).describe("Kilocalories per 100 g"),
  proteinPer100g: z.number().min(0).max(100),
  carbsPer100g: z.number().min(0).max(100),
  fatPer100g: z.number().min(0).max(100),
  fiberPer100g: z.number().min(0).max(100).default(0),
};

const addRecipeInput = z.object({
  name: z.string().trim().min(1).max(200),
  description: z
    .string()
    .max(2000)
    .optional()
    .describe("Short summary, for example servings, cooking time or source link"),
  ingredients: z
    .array(
      z.object({
        name: z
          .string()
          .trim()
          .min(1)
          .max(100)
          .describe('Can include the household measure, for example "Garlic (2 cloves)"'),
        quantity: z.number().positive(),
        unit: z.enum(["g", "kg", "ml", "L"]),
        ...nutritionShape,
      })
    )
    .min(1)
    .max(100),
  instructions: z
    .array(z.string().trim().min(1).max(2000))
    .max(50)
    .default([])
    .describe("Cooking steps, in order, without step numbers"),
  yieldWeight: z
    .number()
    .min(1)
    .optional()
    .describe(
      "Weight of the finished dish in grams. Defaults to the total ingredient weight. Water lost in cooking makes the real value lower."
    ),
});

// The recipe router declares its output as `any`, so its shape is checked here.
const recipeSummarySchema = z.object({
  id: z.string(),
  name: z.string(),
  description: z.string().nullable(),
  yieldWeight: z.number(),
  caloriesPer100g: z.number(),
  proteinPer100g: z.number(),
  carbsPer100g: z.number(),
  fatPer100g: z.number(),
  fiberPer100g: z.number(),
});

const recipeListSchema = z.object({ userRecipes: z.array(recipeSummarySchema) });

const recipeDetailSchema = recipeSummarySchema.extend({
  instructions: z.array(z.string()),
  ingredients: z.array(
    z.object({ name: z.string(), quantity: z.number(), unit: z.string() })
  ),
});

const shoppingItems = z.array(shoppingItemInputSchema).min(1).max(200);

const jsonResult = (value: object) => ({
  content: [{ type: "text" as const, text: JSON.stringify(value) }],
});

const errorResult = (text: string) => ({
  content: [{ type: "text" as const, text }],
  isError: true,
});

interface ToolContext {
  http?: { authInfo?: AuthInfo };
}

async function runAsUser(ctx: ToolContext, action: (caller: Caller) => Promise<object>) {
  const authInfo = ctx.http?.authInfo;
  if (!isClerkAuthInfo(authInfo)) return errorResult("Sign in to Eato first.");

  try {
    const context = await createContextForClerkUser(authInfo.extra.userId);
    if (!context.dbUser) {
      return errorResult("This account has no Eato profile yet. Sign in to the Eato app first.");
    }
    return jsonResult(await action(createCaller(context)));
  } catch (error) {
    if (error instanceof TRPCError && error.code !== "INTERNAL_SERVER_ERROR") {
      return errorResult(error.message);
    }
    // The cause can hold database details, so it goes to the log and not to the client.
    console.error("MCP tool failed:", error);
    return errorResult("Eato could not complete this request. Nothing was confirmed as saved.");
  }
}

const readOnly = { readOnlyHint: true, openWorldHint: false };
const additive = { readOnlyHint: false, destructiveHint: false, openWorldHint: false };

export function registerEatoTools(server: McpServer) {
  server.registerTool(
    "search_foods",
    {
      title: "Search foods",
      description:
        "Search Eato's food database for nutrition per 100 g. Useful for filling in ingredient nutrition for add_recipe.",
      inputSchema: z.object({ query: z.string().trim().min(2).max(100) }),
      annotations: { ...readOnly, openWorldHint: true },
    },
    ({ query }, ctx) =>
      runAsUser(ctx, async () => {
        const { products, sources } = await searchFoods(query, 1, 10);
        if (products.length === 0 && sources.fatsecret.error) {
          throw new TRPCError({
            code: "BAD_GATEWAY",
            message: "The food database is not available right now",
          });
        }
        return {
          foods: products.slice(0, 10).map((food) => ({
            name: food.name,
            brand: food.brand,
            caloriesPer100g: food.caloriesPer100g,
            proteinPer100g: food.proteinPer100g,
            carbsPer100g: food.carbsPer100g,
            fatPer100g: food.fatPer100g,
            fiberPer100g: food.fiberPer100g,
          })),
        };
      })
  );

  server.registerTool(
    "list_recipes",
    {
      title: "List recipes",
      description: "List the recipes saved in the user's Eato account, newest first.",
      inputSchema: z.object({}),
      annotations: readOnly,
    },
    (_input, ctx) =>
      runAsUser(ctx, async (caller) => ({
        recipes: recipeListSchema.parse(await caller.recipe.list()).userRecipes,
      }))
  );

  server.registerTool(
    "get_recipe",
    {
      title: "Get recipe",
      description: "Get one Eato recipe with its ingredients and cooking steps.",
      inputSchema: z.object({ recipeId: z.string().regex(/^[a-f0-9]{24}$/i) }),
      annotations: readOnly,
    },
    ({ recipeId }, ctx) =>
      runAsUser(ctx, async (caller) =>
        recipeDetailSchema.parse(await caller.recipe.getById({ id: recipeId }))
      )
  );

  server.registerTool(
    "add_recipe",
    {
      title: "Add recipe",
      description:
        "Save a new recipe to the user's Eato account. Ingredient amounts are weights or volumes, with nutrition per 100 g. Eato calculates the recipe's nutrition from them. Each call creates a new recipe, also when one with the same name exists.",
      inputSchema: addRecipeInput,
      annotations: additive,
    },
    (input, ctx) =>
      runAsUser(ctx, async (caller) => {
        const ingredients = input.ingredients.map((ingredient, sortOrder) => ({
          ...ingredient,
          sortOrder,
          isPercentage: false,
          isManualEntry: true,
        }));
        return recipeDetailSchema.parse(
          await caller.recipe.create({
            name: input.name,
            description: input.description,
            instructions: input.instructions,
            ingredients,
            yieldWeight:
              input.yieldWeight ?? Math.max(1, calculateTotalIngredientWeight(ingredients)),
          })
        );
      })
  );

  server.registerTool(
    "list_shopping_lists",
    {
      title: "List shopping lists",
      description:
        "List the user's Eato shopping lists with their items, and whether each item is checked off.",
      inputSchema: z.object({}),
      annotations: readOnly,
    },
    (_input, ctx) =>
      runAsUser(ctx, async (caller) => ({ shoppingLists: await caller.shoppingList.list() }))
  );

  server.registerTool(
    "create_shopping_list",
    {
      title: "Create shopping list",
      description:
        "Create a new shopping list in the user's Eato account. Each call creates a new list, also when one with the same name exists.",
      inputSchema: z.object({
        name: z.string().trim().min(1).max(200).describe('For example "Groceries, 5 January"'),
        items: shoppingItems.describe('Quantity is free text, for example "500 g" or "2 tins"'),
      }),
      annotations: additive,
    },
    (input, ctx) => runAsUser(ctx, (caller) => caller.shoppingList.create(input))
  );

  server.registerTool(
    "add_shopping_list_items",
    {
      title: "Add shopping list items",
      description:
        "Add items to the end of an existing Eato shopping list. Existing items stay as they are.",
      inputSchema: z.object({
        listId: z.string().regex(/^[a-f0-9]{24}$/i).describe("ID from list_shopping_lists"),
        items: shoppingItems,
      }),
      annotations: additive,
    },
    (input, ctx) => runAsUser(ctx, (caller) => caller.shoppingList.addItems(input))
  );
}
