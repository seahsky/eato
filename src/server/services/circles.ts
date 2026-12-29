import { TRPCError } from "@trpc/server";
import { and, eq, gte, lt } from "drizzle-orm";
import { db, insertMany, runBatch } from "@/db";
import { newId } from "@/db/id";
import { circleMembers, circles, circleSchedules, mealMomentEntries, mealMoments } from "@/db/schema";
import { sendNotification } from "@/lib/notifications/sender";
import { dayStart } from "./foodLogger";

const HOUR_MS = 60 * 60 * 1000;

const publicUser = { columns: { id: true, name: true, email: true } } as const;

/** The circle with its members and active schedules. Throws unless the user is a member. */
export async function requireCircleMembership(circleId: string, userId: string) {
  const circle = await db.query.circles.findFirst({
    where: eq(circles.id, circleId),
    with: {
      members: { with: { user: publicUser } },
      schedules: { where: eq(circleSchedules.enabled, true) },
    },
  });
  if (!circle) throw new TRPCError({ code: "NOT_FOUND", message: "Circle not found" });

  const me = circle.members.find((member) => member.userId === userId);
  if (!me) throw new TRPCError({ code: "FORBIDDEN", message: "Not a member of this circle" });
  return { circle, me };
}

export async function requireCircleOwner(circleId: string, userId: string, action: string) {
  const membership = await requireCircleMembership(circleId, userId);
  if (membership.me.role !== "OWNER") {
    throw new TRPCError({ code: "FORBIDDEN", message: `Only the circle owner can ${action}` });
  }
  return membership;
}

/** A moment with everything the app needs to draw it. */
export const withEntries = {
  entries: {
    with: {
      user: { columns: { id: true, name: true } },
      reactions: { columns: { emoji: true, userId: true } },
    },
  },
} as const;

type MomentWithEntries = typeof mealMoments.$inferSelect & {
  entries: (typeof mealMomentEntries.$inferSelect & {
    user: { name: string | null };
    reactions: { emoji: string; userId: string }[];
  })[];
};

export function toFeedItem(moment: MomentWithEntries) {
  return {
    id: moment.id,
    kind: moment.kind,
    label: moment.label,
    firedAt: moment.firedAt,
    closesAt: moment.closesAt,
    triggeredByUserId: moment.triggeredByUserId,
    entries: moment.entries.map((entry) => ({
      id: entry.id,
      userId: entry.userId,
      userName: entry.user.name,
      foodEntryId: entry.foodEntryId,
      photoUrl: entry.photoUrl,
      note: entry.note,
      mood: entry.mood,
      loggedAtMs: entry.loggedAtMs,
      reactions: entry.reactions,
    })),
  };
}

/** Moments that somebody logged for on a calendar day in the circle's time zone. */
export async function momentsOnLocalDate(circleId: string, timezone: string, date: string) {
  // Wide enough for every UTC offset. The exact day is picked below.
  const from = new Date(dayStart(date).getTime() - 14 * HOUR_MS);
  const until = new Date(dayStart(date).getTime() + 36 * HOUR_MS);
  const moments = await db.query.mealMoments.findMany({
    where: and(
      eq(mealMoments.circleId, circleId),
      gte(mealMoments.firedAt, from),
      lt(mealMoments.firedAt, until)
    ),
    with: withEntries,
    orderBy: mealMoments.firedAt,
  });

  // This locale writes dates as YYYY-MM-DD.
  const localDate = new Intl.DateTimeFormat("en-CA", { timeZone: timezone });
  return moments
    .filter((moment) => localDate.format(moment.firedAt) === date)
    .filter((moment) => moment.entries.some((entry) => entry.foodEntryId))
    .map(toFeedItem);
}

interface FireArgs {
  circleId: string;
  kind: "SCHEDULED" | "ADHOC";
  label: string;
  scheduleId?: string;
  triggeredByUserId?: string;
}

/** Starts a meal moment with an empty slot for every member, and tells the members. */
export async function fireMealMoment(args: FireArgs): Promise<string> {
  const circle = await db.query.circles.findFirst({
    where: eq(circles.id, args.circleId),
    with: { members: { columns: { userId: true } } },
  });
  if (!circle) throw new Error(`Circle ${args.circleId} not found`);

  const momentId = newId();
  const firedAt = new Date();
  const memberIds = circle.members.map((member) => member.userId);
  await runBatch([
    db.insert(mealMoments).values({
      id: momentId,
      ...args,
      firedAt,
      closesAt: new Date(firedAt.getTime() + circle.mealMomentWindowMinutes * 60 * 1000),
    }),
    ...insertMany(
      mealMomentEntries,
      memberIds.map((userId) => ({ momentId, userId }))
    ),
  ]);

  const adhoc = args.kind === "ADHOC";
  await sendNotification(
    memberIds.filter((userId) => userId !== args.triggeredByUserId),
    {
      title: adhoc
        ? `${circle.emoji} ${circle.name} is eating`
        : `${circle.emoji} ${circle.name} · ${args.label}`,
      body: adhoc ? "Snap your plate to join the moment" : "Time to log — snap your plate",
      tag: `circle-moment-${momentId}`,
      url: `eato://circle/${circle.id}/moment/${momentId}`,
      data: { type: "CIRCLE_MOMENT_FIRED", circleId: circle.id, momentId, kind: args.kind },
    },
    adhoc ? "circleAdhocCallsEnabled" : "circleMealMomentEnabled"
  ).catch((error) => console.error(`Pushes for moment ${momentId} failed:`, error));

  return momentId;
}

export const isMember = (circleId: string, userId: string) =>
  and(eq(circleMembers.circleId, circleId), eq(circleMembers.userId, userId));
