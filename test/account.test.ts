import { expect, test } from "vitest";
import { eq } from "drizzle-orm";
import { env } from "cloudflare:workers";
import { db } from "@/db";
import { users } from "@/db/schema";
import { befriend, food, request, signUp } from "./helpers";

const metrics = {
  age: 30,
  weight: 70,
  height: 175,
  gender: "MALE",
  activityLevel: "LIGHTLY_ACTIVE",
};

test("only the app with a signed-in user gets in", async () => {
  expect((await request("/api/rest/health")).status).toBe(200);
  expect((await request("/api/rest/auth/me")).status).toBe(401);
  // The key is case sensitive.
  const wrongCase = await request("/api/rest/auth/me", { headers: { "x-api-key": "test-key" } });
  expect(await wrongCase.json()).toEqual({ error: "unauthorized" });
  const headers = { "x-api-key": "Test-Key", authorization: "Bearer nonsense" };
  expect((await request("/api/rest/auth/me", { headers })).status).toBe(401);
  expect((await request("/nope")).status).toBe(404);
});

test("onboarding, then profile changes", async () => {
  const { api } = await signUp();
  expect((await api("GET", "/auth/me")).body).toMatchObject({
    profileCompleted: false,
    profile: null,
  });
  expect((await api("PUT", "/profile/goal", { calorieGoal: 1800 })).status).toBe(404);

  await api("POST", "/profile/complete-onboarding", { ...metrics, calorieGoal: 2100 });
  expect((await api("GET", "/auth/me")).body).toMatchObject({
    profileCompleted: true,
    profile: { calorieGoal: 2100, energyUnit: "KCAL" },
  });

  await api("PUT", "/profile/energy-unit", { energyUnit: "KJ" });
  const { body } = await api("PUT", "/profile", metrics);
  expect(body).toMatchObject({ energyUnit: "KJ", calorieGoal: body.tdee });
  expect((await api("PUT", "/profile/weekly-budget", {})).status).toBe(200);
  const week = { weekStartDay: 1, weeklyCalorieBudget: null };
  expect((await api("PUT", "/profile/weekly-budget", week)).body).toMatchObject(week);
});

test("changing the goal changes today's log", async () => {
  const { api } = await signUp();
  await api("POST", "/profile/complete-onboarding", { ...metrics, calorieGoal: 2100 });
  await api("POST", "/food/entries", food());
  await api("PUT", "/profile/goal", { calorieGoal: 1500 });
  const { days } = (await api("GET", "/stats/weekly")).body;
  expect(days.at(-1).calorieGoal).toBe(1500);
});

test("rest days", async () => {
  const { api } = await signUp();
  const date = new Date(Date.now() + 86_400_000).toISOString();
  expect((await api("POST", "/stats/rest-days", { date })).body.restDaysRemaining).toBe(5);
  expect((await api("POST", "/stats/rest-days", { date })).status).toBe(400);
  expect((await api("GET", "/stats/rest-days")).body).toMatchObject({
    restDayDates: [date],
    restDaysRemaining: 5,
  });
  await api("DELETE", `/stats/rest-days?date=${encodeURIComponent(date)}`);
  expect((await api("GET", "/stats/rest-days")).body.restDayDates).toEqual([]);
});

test("friends see each other's meals, page by page", async () => {
  const [ann, bo, stranger] = [await signUp("Ann"), await signUp("Bo"), await signUp()];
  expect((await befriend(ann, bo)).body).toEqual({ success: true, friendName: "Ann" });
  for (const name of ["One", "Two", "Three"]) await bo.api("POST", "/food/entries", food({ name }));
  await stranger.api("POST", "/food/entries", food({ name: "Secret" }));

  expect((await ann.api("GET", "/friends")).body).toMatchObject([{ id: bo.id, name: "Bo" }]);
  const first = (await ann.api("GET", "/friends/feed?limit=2")).body;
  const second = (await ann.api("GET", `/friends/feed?limit=2&cursor=${first.nextCursor}`)).body;
  const names = [...first.items, ...second.items].map((item) => item.name);
  expect(names.sort()).toEqual(["One", "Three", "Two"]);
  expect(second.nextCursor).toBeNull();

  expect((await ann.api("POST", "/friends/remove", { friendId: bo.id })).status).toBe(200);
  expect((await ann.api("GET", "/friends/feed")).body.items).toEqual([]);
});

async function sendWebhook(event: object) {
  const id = "msg_1";
  const timestamp = Math.floor(Date.now() / 1000);
  const body = JSON.stringify(event);
  const key = await crypto.subtle.importKey(
    "raw",
    Buffer.from(env.CLERK_WEBHOOK_SECRET.slice("whsec_".length), "base64"),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"]
  );
  const content = new TextEncoder().encode(`${id}.${timestamp}.${body}`);
  const signature = Buffer.from(await crypto.subtle.sign("HMAC", key, content)).toString("base64");
  const headers = {
    "svix-id": id,
    "svix-timestamp": String(timestamp),
    "svix-signature": `v1,${signature}`,
  };
  return request("/api/webhooks/clerk", { method: "POST", headers, body });
}

test("Clerk webhooks create, update and delete users", async () => {
  const data = {
    id: "user_hook",
    primary_email_address_id: "e1",
    email_addresses: [{ id: "e1", email_address: "hook@example.com" }],
    first_name: "Hook",
    last_name: null,
  };
  const find = () => db.query.users.findFirst({ where: eq(users.clerkId, "user_hook") });

  expect((await sendWebhook({ type: "user.created", data })).status).toBe(200);
  expect(await find()).toMatchObject({ email: "hook@example.com", name: "Hook" });
  await sendWebhook({ type: "user.updated", data: { ...data, last_name: "Er" } });
  expect((await find())?.name).toBe("Hook Er");
  await sendWebhook({ type: "user.deleted", data: { id: "user_hook" } });
  expect(await find()).toBeUndefined();

  const unsigned = await request("/api/webhooks/clerk", { method: "POST", body: "{}" });
  expect(unsigned.status).toBe(400);
});
