import { afterEach, expect, test, vi } from "vitest";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { circleSchedules, mealMoments, pushSubscriptions } from "@/db/schema";
import { isDue, localClock, runCron } from "@/server/cron";
import { befriend, food, mockFetch, signUp, type TestUser } from "./helpers";

afterEach(() => vi.restoreAllMocks());

async function circleOf(owner: TestUser, member: TestUser, timezone = "UTC") {
  await befriend(owner, member);
  const { body } = await owner.api("POST", "/circles", { name: "Us", emoji: "🍜", timezone });
  await owner.api("POST", `/circles/${body.id}/invite`, { friendUserId: member.id });
  return body.id as string;
}

const device = (user: TestUser, apnToken: string) =>
  user.api("POST", "/notifications/device/ios", {
    apnToken: apnToken.padEnd(64, "0"),
    deviceId: apnToken,
  });

test("a call reaches the other members, and both can log for it", async () => {
  const [ann, bo] = [await signUp("Ann"), await signUp("Bo")];
  const circleId = await circleOf(ann, bo);
  expect((await ann.api("GET", "/circles")).body).toMatchObject([
    { id: circleId, memberCount: 2, role: "OWNER" },
  ]);
  await device(ann, "a");
  await device(bo, "b");
  const pushes = mockFetch(() => new Response(null, { status: 200 }));

  const { body: moment } = await ann.api("POST", `/circles/${circleId}/call`, { label: "Lunch" });
  expect(moment).toMatchObject({ kind: "ADHOC", label: "Lunch" });
  expect(moment.entries).toHaveLength(2);
  const calledUrls = pushes.mock.calls.map(([url]) => String(url));
  expect(calledUrls).toEqual([`https://api.push.apple.com/3/device/${"b".padEnd(64, "0")}`]);
  expect((await ann.api("POST", `/circles/${circleId}/call`, {})).status).toBe(429);

  const submit = (user: TestUser) =>
    user.api("POST", `/moments/${moment.id}/submit`, {
      entry: food({ imageUrl: "https://photos.eato.test/x.jpg", note: "Yum" }),
    });
  expect((await submit(ann)).body.mealType).toBe("LUNCH");
  await submit(bo);

  const [item] = (await bo.api("GET", `/circles/${circleId}/moments`)).body.items;
  expect(item.entries.every((e: { foodEntryId: string }) => e.foodEntryId)).toBe(true);

  const react = () =>
    bo.api("POST", `/moments/entries/${item.entries[0].id}/react`, { emoji: "🔥" });
  expect((await react()).body.active).toBe(true);
  expect((await react()).body.active).toBe(false);

  const badges = (await bo.api("GET", "/achievements")).body.unlockedBadges;
  expect(badges.map((b: { id: string }) => b.id).sort()).toEqual([
    "circle_first_moment",
    "circle_full_house",
    "first_log",
  ]);

  const date = new Date().toISOString().slice(0, 10);
  const card = (await ann.api("GET", `/circles/${circleId}/day-card?date=${date}`)).body;
  expect(card).toMatchObject({ circleId, name: "Us", date, moments: [{ id: moment.id }] });
  const empty = await ann.api("GET", `/circles/${circleId}/day-card?date=2020-01-01`);
  expect(empty.body).toBeNull();

  const stranger = await signUp();
  expect((await stranger.api("GET", `/circles/${circleId}/moments`)).status).toBe(404);
  expect((await submit(stranger)).status).toBe(403);
});

test("dead push tokens are removed, and sandbox tokens still work", async () => {
  const [ann, bo] = [await signUp(), await signUp()];
  await befriend(ann, bo);
  await device(bo, "dead");
  await device(bo, "sandbox");
  mockFetch((url) => {
    if (url.includes("/dead")) return Response.json({ reason: "Unregistered" }, { status: 410 });
    return url.startsWith("https://api.sandbox")
      ? new Response(null, { status: 200 })
      : Response.json({ reason: "BadDeviceToken" }, { status: 400 });
  });
  const nudge = () => ann.api("POST", "/notifications/nudge", { friendId: bo.id });
  expect((await nudge()).body).toMatchObject({ success: true, delivered: true });
  expect((await nudge()).status).toBe(429);
  const left = await db.query.pushSubscriptions.findMany({
    where: eq(pushSubscriptions.userId, bo.id),
  });
  expect(left.map((subscription) => subscription.deviceId)).toEqual(["sandbox"]);
});

test("people who turned nudges off get none", async () => {
  const [ann, bo] = [await signUp(), await signUp()];
  await befriend(ann, bo);
  await device(bo, "quiet");
  await bo.api("PUT", "/notifications/settings", { receiveNudges: false });
  expect((await bo.api("GET", "/notifications/settings")).body).toMatchObject({
    receiveNudges: false,
    friendAdded: true,
  });
  const { body } = await ann.api("POST", "/notifications/nudge", { friendId: bo.id });
  expect(body.delivered).toBe(false);
});

test("circle rules", async () => {
  const [ann, bo, stranger] = [await signUp(), await signUp(), await signUp()];
  const circleId = await circleOf(ann, bo);
  const path = `/circles/${circleId}`;
  expect((await ann.api("POST", `${path}/invite`, { friendUserId: stranger.id })).status).toBe(403);
  expect((await bo.api("PATCH", path, { name: "Mine" })).status).toBe(403);
  expect((await ann.api("PATCH", path, { timezone: "Mars/Base" })).status).toBe(400);
  expect((await ann.api("PATCH", path, { name: "Ours" })).body).toMatchObject({
    name: "Ours",
    memberCount: 2,
  });
  expect((await ann.api("POST", `${path}/leave`)).status).toBe(400);
  expect((await bo.api("POST", `${path}/leave`)).body).toEqual({ success: true, deleted: false });
  expect((await ann.api("POST", `${path}/leave`)).body).toEqual({ success: true, deleted: true });
});

test("the cron fires a schedule once, in the circle's time zone", async () => {
  const [ann, bo] = [await signUp(), await signUp()];
  const circleId = await circleOf(ann, bo, "Australia/Sydney");
  const { minutes } = localClock("Australia/Sydney", new Date());
  const localTime = [Math.floor(minutes / 60), minutes % 60]
    .map((part) => String(part).padStart(2, "0"))
    .join(":");
  await ann.api("PUT", `/circles/${circleId}/schedule`, {
    schedules: [{ label: "Dinner", localTime, daysOfWeek: 127 }],
  });
  // As if the schedule had been saved yesterday.
  await db
    .update(circleSchedules)
    .set({ createdAt: new Date(Date.now() - 86_400_000) })
    .where(eq(circleSchedules.circleId, circleId));

  await runCron(new Date());
  await runCron(new Date(Date.now() + 60_000));
  const fired = await db.query.mealMoments.findMany({
    where: eq(mealMoments.circleId, circleId),
    with: { entries: true },
  });
  expect(fired).toHaveLength(1);
  expect(fired[0]).toMatchObject({ kind: "SCHEDULED", label: "Dinner" });
  expect(fired[0].entries).toHaveLength(2);
});

test("schedules are due for ten minutes, on their own weekday", () => {
  const createdAt = new Date("2026-01-01T00:00:00Z");
  const due = (at: string, localTime: string, daysOfWeek: number, timezone = "UTC", since = createdAt) => {
    const now = new Date(at);
    return isDue({ localTime, daysOfWeek, createdAt: since }, localClock(timezone, now), now);
  };
  const [sunday, monday] = [1 << 0, 1 << 1];
  // 2026-06-07 is a Sunday.
  expect(due("2026-06-07T12:00:20Z", "12:00", sunday)).toBe(true);
  expect(due("2026-06-07T12:09:00Z", "12:00", sunday)).toBe(true);
  expect(due("2026-06-07T12:10:00Z", "12:00", sunday)).toBe(false);
  expect(due("2026-06-07T11:59:59Z", "12:00", sunday)).toBe(false);
  expect(due("2026-06-07T12:00:00Z", "12:00", monday)).toBe(false);
  // Late runs just after midnight still belong to Sunday.
  expect(due("2026-06-08T00:03:00Z", "23:58", sunday)).toBe(true);
  expect(due("2026-06-08T00:03:00Z", "23:58", monday)).toBe(false);
  // 20:00 on Sunday in Brisbane is 10:00 UTC.
  expect(due("2026-06-07T10:00:00Z", "20:00", sunday, "Australia/Brisbane")).toBe(true);
  // Saved at 12:02 for 12:00: next time is tomorrow.
  const justSaved = new Date("2026-06-07T12:02:00Z");
  expect(due("2026-06-07T12:03:00Z", "12:00", sunday, "UTC", justSaved)).toBe(false);
});
