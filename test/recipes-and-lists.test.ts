import { expect, test } from "vitest";
import { food, signUp, today } from "./helpers";

const ingredient = (name: string, quantity: number, extra: object = {}) => ({
  name,
  quantity,
  unit: "g",
  caloriesPer100g: 100,
  ...extra,
});

test("recipes: create, read, change, search, log and delete", async () => {
  const { api } = await signUp("Chef");
  const flour = ingredient("Flour", 500, { id: "a" });
  const water = ingredient("Water", 60, {
    unit: "%",
    isPercentage: true,
    baseIngredientId: "a",
    caloriesPer100g: 0,
  });
  const recipe = { name: "100% Bread", yieldWeight: 500, ingredients: [flour, water] };

  const { body: created } = await api("POST", "/recipes", {
    ...recipe,
    instructions: ["Mix", "Bake"],
  });
  expect(created).toMatchObject({ caloriesPer100g: 100, instructions: ["Mix", "Bake"] });
  expect(created.ingredients.map((i: { name: string }) => i.name)).toEqual(["Flour", "Water"]);

  const missingBase = { ...recipe, ingredients: [water] };
  expect((await api("POST", "/recipes", missingBase)).status).toBe(400);

  const ingredients = Array.from({ length: 12 }, (_, i) => ingredient(`I${i}`, 100));
  const { body: updated } = await api("PUT", `/recipes/${created.id}`, {
    data: { ...recipe, ingredients },
  });
  expect(updated.ingredients.map((i: { name: string }) => i.name)).toEqual(
    ingredients.map((i) => i.name)
  );
  expect((await api("GET", `/recipes/${created.id}`)).body).toMatchObject({
    isOwner: true,
    user: { name: "Chef" },
  });

  expect((await api("GET", "/recipes/search?query=100%25%20bread")).body).toHaveLength(1);
  expect((await api("GET", "/recipes/search?query=1%25d")).body).toHaveLength(0);
  expect((await api("GET", "/recipes/recent?limit=5")).body).toHaveLength(1);
  expect((await api("GET", "/recipes")).body.userRecipes).toHaveLength(1);

  const { body: entry } = await api("POST", "/recipes/log", {
    recipeId: created.id,
    consumedWeight: 50,
    consumedAt: today(),
  });
  expect(entry).toMatchObject({ recipeId: created.id, servingSize: 50 });
  expect((await api("GET", "/stats/streak")).body.currentStreak).toBe(0);

  const other = await signUp();
  expect((await other.api("DELETE", `/recipes/${created.id}`)).status).toBe(404);
  expect((await api("DELETE", `/recipes/${created.id}`)).status).toBe(200);
  expect((await api("GET", "/recipes")).body.userRecipes).toEqual([]);
});

test("shopping lists hold 200 items, and only their owner can use them", async () => {
  const [owner, other] = [await signUp(), await signUp()];
  const items = Array.from({ length: 199 }, (_, i) => ({ name: `Item ${i}` }));
  const { body: list } = await owner.api("POST", "/shopping-lists", { name: "Groceries", items });
  expect(list.items.map((item: { name: string }) => item.name)).toEqual(items.map((i) => i.name));

  const add = (names: string[]) =>
    owner.api("POST", `/shopping-lists/${list.id}/items`, {
      items: names.map((name) => ({ name, quantity: "2 tins" })),
    });
  expect((await add(["Too", "many"])).status).toBe(400);
  expect((await add(["Last"])).body.items.at(-1)).toMatchObject({
    name: "Last",
    quantity: "2 tins",
    sortOrder: 199,
  });

  const checked = `/shopping-lists/items/${list.items[0].id}/checked`;
  expect((await other.api("PUT", checked, { checked: true })).status).toBe(404);
  expect((await owner.api("PUT", checked, { checked: true })).status).toBe(200);
  expect((await other.api("DELETE", `/shopping-lists/items/${list.items[1].id}`)).status).toBe(404);
  expect((await owner.api("DELETE", `/shopping-lists/items/${list.items[1].id}`)).status).toBe(200);
  const [read] = (await owner.api("GET", "/shopping-lists")).body;
  expect(read.items).toHaveLength(199);
  expect(read.items[0].checked).toBe(true);

  expect((await other.api("DELETE", `/shopping-lists/${list.id}`)).status).toBe(404);
  expect((await owner.api("DELETE", `/shopping-lists/${list.id}`)).status).toBe(200);
});

test("meal estimations: save, page, change, link and delete", async () => {
  const { api } = await signUp();
  const line = (ingredientName: string) => ({
    rawLine: ingredientName,
    ingredientName,
    quantity: 1,
    unit: "g",
    normalizedGrams: 1,
    matchedProductId: null,
    matchedProductName: null,
    matchedProductBrand: null,
    dataSource: null,
    caloriesPer100g: null,
    proteinPer100g: null,
    carbsPer100g: null,
    fatPer100g: null,
    hasMatch: false,
    parseError: null,
  });
  const estimation = (name: string, ingredients: string[]) => ({
    rawInputText: name,
    name,
    totalCalories: 1,
    totalProtein: 1,
    totalCarbs: 1,
    totalFat: 1,
    totalGrams: 1,
    ingredients: ingredients.map(line),
  });
  const { body: one } = await api("POST", "/meal-estimations", estimation("One", ["a", "b", "c", "d", "e"]));
  await api("POST", "/meal-estimations", estimation("Two", []));

  const first = (await api("GET", "/meal-estimations?limit=1")).body;
  expect(first.items).toHaveLength(1);
  const second = (await api("GET", `/meal-estimations?limit=1&cursor=${first.nextCursor}`)).body;
  const counts = Object.fromEntries(
    [...first.items, ...second.items].map((item) => [item.name, item.ingredientCount])
  );
  expect(counts).toEqual({ One: 5, Two: 0 });

  const path = `/meal-estimations/${one.id}`;
  const { body } = await api("PUT", path, { data: estimation("Uno", ["z", "y"]) });
  expect(body.name).toBe("Uno");
  expect(body.ingredients.map((i: { rawLine: string }) => i.rawLine)).toEqual(["z", "y"]);

  const { body: entry } = await api("POST", "/food/entries", food());
  const linked = await api("POST", `${path}/link`, { foodEntryId: entry.id });
  expect(linked.body.foodEntryId).toBe(entry.id);
  expect((await api("DELETE", path)).status).toBe(200);
  expect((await api("GET", path)).status).toBe(404);
});
