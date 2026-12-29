import { afterEach, expect, test, vi } from "vitest";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { dailyLogs } from "@/db/schema";
import { food, mockFetch, signUp, today } from "./helpers";

afterEach(() => vi.restoreAllMocks());

test("logging, editing and deleting keep the day's totals right", async () => {
  const { api } = await signUp();
  const { status, body: entry } = await api("POST", "/food/entries", food());
  expect(status).toBe(200);
  expect(entry).toMatchObject({ name: "Rice", dataSource: "MANUAL", isManualEntry: false });
  expect(entry.id).toMatch(/^[a-f0-9]{24}$/);

  const day = async () => (await api("GET", `/stats/daily?date=${today()}`)).body;
  expect(await day()).toMatchObject({ totalCalories: 200, totalProtein: 4, calorieGoal: 2000 });
  expect((await day()).entries).toHaveLength(1);

  const edited = await api("PUT", `/food/entries/${entry.id}`, { data: { calories: 350 } });
  expect(edited.body).toMatchObject({ calories: 350, protein: 4, name: "Rice" });
  expect(await day()).toMatchObject({ totalCalories: 350, totalProtein: 4 });

  expect((await api("PUT", `/food/entries/${entry.id}`, { data: {} })).status).toBe(200);
  expect((await api("DELETE", `/food/entries/${entry.id}`)).body).toEqual({ success: true });
  expect(await day()).toMatchObject({ totalCalories: 0, totalProtein: 0, entries: [] });
});

test("an edit does not reset where the food came from", async () => {
  const { api } = await signUp();
  const { body: entry } = await api(
    "POST",
    "/food/entries",
    food({ dataSource: "FATSECRET", fatSecretId: "1" })
  );
  await api("PUT", `/food/entries/${entry.id}`, { data: { calories: 1 } });
  expect((await api("GET", `/food/entries/${entry.id}`)).body.dataSource).toBe("FATSECRET");
});

test("other people cannot see or change an entry", async () => {
  const [owner, stranger] = [await signUp(), await signUp()];
  const { body: entry } = await owner.api("POST", "/food/entries", food());
  const path = `/food/entries/${entry.id}`;
  expect((await stranger.api("GET", path)).status).toBe(404);
  expect((await stranger.api("PUT", path, { data: { calories: 1 } })).status).toBe(404);
  expect((await stranger.api("DELETE", path)).status).toBe(404);
});

test("a full batch keeps its order and counts as one day of the streak", async () => {
  const { api } = await signUp();
  const entries = Array.from({ length: 15 }, (_, i) => food({ name: `Item ${i}`, calories: 10 }));
  const { body } = await api("POST", "/food/batch-log", {
    entries,
    mealGroupId: "meal-1",
    consumedAt: today(),
  });
  const names = entries.map((entry) => entry.name);
  const read = (list: { name: string }[]) => list.map((entry) => entry.name);
  expect(read(body.entries)).toEqual(names);
  expect(read((await api("GET", `/food/entries/by-date?date=${today()}`)).body)).toEqual(names);
  expect((await api("GET", `/stats/daily?date=${today()}`)).body.totalCalories).toBe(150);
  expect((await api("GET", "/stats/streak")).body).toMatchObject({
    currentStreak: 1,
    currentWeekDays: 1,
  });
});

test("seven days in a row unlock the week badge", async () => {
  const { api } = await signUp();
  for (let ago = 6; ago >= 0; ago--) {
    const date = new Date(Date.now() - ago * 86_400_000).toISOString().slice(0, 10);
    await api("POST", "/food/entries", food({ consumedAt: date }));
  }
  expect((await api("GET", "/stats/streak")).body.currentStreak).toBe(7);
  const { body } = await api("GET", "/achievements");
  expect(body.unlockedCount).toBeGreaterThan(0);
  expect((await api("GET", "/achievements/summary")).body.badgeCount).toBe(body.unlockedCount);
  expect((await api("GET", "/achievements/recent")).body).toHaveLength(body.unlockedCount);
  const week = (await api("GET", "/stats/weekly")).body;
  expect(week).toMatchObject({ averageCalories: 200, totalCalories: 1400, daysOnGoal: 7 });
});

test("the goal is met between 90% and 100% of it", async () => {
  const user = await signUp();
  const goalMet = async () =>
    (await db.query.dailyLogs.findFirst({ where: eq(dailyLogs.userId, user.id) }))?.goalMet;

  const { body: entry } = await user.api("POST", "/food/entries", food({ calories: 1700 }));
  expect(await goalMet()).toBe(false);
  await user.api("PUT", `/food/entries/${entry.id}`, { data: { calories: 1900 } });
  expect(await goalMet()).toBe(true);
  // Logging more never takes the day away again, but editing does.
  await user.api("POST", "/food/entries", food({ calories: 300 }));
  expect(await goalMet()).toBe(true);
  await user.api("PUT", `/food/entries/${entry.id}`, { data: { calories: 1901 } });
  expect(await goalMet()).toBe(false);

  const budget = (await user.api("GET", "/stats/weekly-budget")).body;
  expect(budget).toMatchObject({ dailyConsumed: 2201, weeklyConsumed: 2201, weeklyBudget: 14000 });
});

test("recent, frequent and favorite foods", async () => {
  const { api } = await signUp();
  for (const calories of [100, 110, 120]) await api("POST", "/food/entries", food({ calories }));
  await api("POST", "/food/entries", food({ name: "Egg", brand: "Farm" }));

  const favorite = {
    name: "Rice",
    brand: null,
    imageUrl: null,
    barcode: null,
    caloriesPer100g: 1,
    proteinPer100g: 1,
    carbsPer100g: 1,
    fatPer100g: 1,
    dataSource: "MANUAL",
  };
  const toggle = async () => (await api("POST", "/food/favorites/toggle", favorite)).body.isFavorite;
  expect(await toggle()).toBe(true);

  const recent = (await api("GET", "/food/recent")).body;
  expect(recent).toHaveLength(2);
  const isFavorite = Object.fromEntries(
    recent.map((f: { name: string; isFavorite: boolean }) => [f.name, f.isFavorite])
  );
  expect(isFavorite).toEqual({ Rice: true, Egg: false });

  const frequent = (await api("GET", "/food/frequent")).body;
  expect(frequent).toHaveLength(1);
  expect(frequent[0]).toMatchObject({ name: "Rice", logCount: 3, id: "manual_Rice" });

  expect((await api("GET", "/food/favorites")).body).toHaveLength(1);
  expect(await toggle()).toBe(false);
  expect((await api("GET", "/food/favorites")).body).toHaveLength(0);
});

test("photo URLs must point at the photo bucket", async () => {
  const { api } = await signUp();
  const log = (imageUrl: string) => api("POST", "/food/entries", food({ imageUrl }));
  expect((await log("https://photos.eato.test/a.jpg")).status).toBe(200);
  expect((await log("https://photos.eato.test.evil.com/a.jpg")).status).toBe(400);

  const { body } = await api("POST", "/food/photos/presign", { contentType: "image/png" });
  expect(body.publicUrl).toMatch(/^https:\/\/photos\.eato\.test\/food-photos\/.+\.png$/);
  expect(new URL(body.uploadUrl).searchParams.get("X-Amz-Signature")).toBeTruthy();
});

test("search asks FatSecret once and then answers from the cache", async () => {
  const { api } = await signUp();
  const fetches = mockFetch((url) => {
    if (url.includes("oauth.fatsecret.com")) {
      return Response.json({ access_token: "t", expires_in: 86400, token_type: "Bearer" });
    }
    if (url.includes("platform.fatsecret.com")) {
      return Response.json({
        foods: {
          max_results: "20",
          total_results: "1",
          page_number: "0",
          food: {
            food_id: "7",
            food_name: "Apple",
            food_type: "Generic",
            food_description: "Per 100g - Calories: 52kcal | Fat: 0.17g | Carbs: 13.81g | Protein: 0.26g",
          },
        },
      });
    }
  });
  const first = await api("GET", "/food/search?query=apple");
  expect(first.body.products[0]).toMatchObject({ id: "fs_7", caloriesPer100g: 52 });
  const calls = fetches.mock.calls.length;
  expect((await api("GET", "/food/search-fast?query=Apple")).body.fromCache).toBe(true);
  expect(fetches.mock.calls.length).toBe(calls);
  expect((await api("POST", "/food/clear-search-cache", { query: "apple" })).body.cleared).toBe(1);
});

test("photo analysis matches each food it recognises", async () => {
  const { api } = await signUp();
  mockFetch((url) => {
    if (url.startsWith("https://api.openai.com/")) {
      const items = [{ name: "mystery stew", estimatedGrams: 200 }];
      return Response.json({ choices: [{ message: { content: JSON.stringify({ items }) } }] });
    }
    return Response.json({ access_token: "t", expires_in: 86400 });
  });
  const { body } = await api("POST", "/food/analyze-photo", { image: "aGk=" });
  expect(body).toMatchObject([{ ingredientName: "mystery stew", quantity: 200, matchedProduct: null }]);
});
