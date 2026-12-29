import { TRPCError } from "@trpc/server";
import { and, desc, eq, isNotNull } from "drizzle-orm";
import { z } from "zod";
import { db, runBatch } from "@/db";
import {
  achievements,
  circleMembers,
  circles,
  FOOD_DATA_SOURCES,
  mealMomentEntries,
  mealMomentReactions,
  mealMoments,
} from "@/db/schema";
import { inBackground } from "@/lib/background";
import { sendNotification } from "@/lib/notifications/sender";
import { notifyBadgesUnlocked } from "@/lib/notifications/triggers";
import { isoDateSchema } from "@/lib/openapi-helpers";
import { afterCursor, cursorSchema, toPage } from "../pagination";
import { isMember, momentsOnLocalDate, toFeedItem, withEntries } from "../services/circles";
import { inferMealTypeFromLabel, logFoodEntries, unlockBadges } from "../services/foodLogger";
import { isOwnPhotoUrl } from "../services/r2";
import { router, protectedProcedure } from "../trpc";

// Allowed reaction emojis. Keeping this server-side avoids storing arbitrary
// strings while still letting us extend the palette later.
const REACTION_EMOJIS = ["❤️", "🔥", "😋", "👏", "🥲", "😂"] as const;

const photoUrlSchema = z
  .string()
  .max(2048)
  .refine((url) => !url || isOwnPhotoUrl(url), "photoUrl must be an R2 public URL");

// Submitted nutrition payload — identical shape to food.log's body. The
// client computes this via food.analyzePhoto and confirms with the user
// before submitting.
const momentEntryDataSchema = z.object({
  name: z.string().min(1).max(200),
  brand: z.string().max(100).nullable().optional(),
  imageUrl: photoUrlSchema.optional(),
  calories: z.number().min(0),
  protein: z.number().min(0).optional(),
  carbs: z.number().min(0).optional(),
  fat: z.number().min(0).optional(),
  fiber: z.number().min(0).optional(),
  sugar: z.number().min(0).optional(),
  sodium: z.number().min(0).optional(),
  servingSize: z.number().min(0),
  servingUnit: z.string(),
  mood: z.string().max(10).optional(),
  note: z.string().max(500).optional(),
  isManualEntry: z.boolean().default(false),
  dataSource: z.enum(FOOD_DATA_SOURCES).default("MANUAL"),
  fatSecretId: z.string().optional(),
});

async function requireMomentMembership(momentId: string, userId: string) {
  const moment = await db.query.mealMoments.findFirst({
    where: eq(mealMoments.id, momentId),
    with: {
      circle: {
        columns: { id: true, name: true, emoji: true },
        with: { members: { columns: { userId: true } } },
      },
    },
  });
  if (!moment) throw new TRPCError({ code: "NOT_FOUND", message: "Moment not found" });
  if (!moment.circle.members.some((member) => member.userId === userId)) {
    throw new TRPCError({ code: "FORBIDDEN", message: "Not a member of this circle" });
  }
  return moment;
}

/** The circle, or NOT_FOUND for people who are not in it. */
async function requireCircle(circleId: string, userId: string) {
  const [match] = await db
    .select({ circle: circles })
    .from(circles)
    .innerJoin(circleMembers, eq(circleMembers.circleId, circles.id))
    .where(isMember(circleId, userId));
  if (!match) throw new TRPCError({ code: "NOT_FOUND", message: "Circle not found" });
  return match.circle;
}

export const mealMomentRouter = router({
  // Paginated feed of recent meal moments for a circle.
  feed: protectedProcedure
    .meta({ openapi: { method: "GET", path: "/circles/{circleId}/moments" } })
    .input(
      z.object({
        circleId: z.string(),
        cursor: cursorSchema.nullish(),
        limit: z.number().int().min(1).max(50).default(20),
      })
    )
    .output(z.any())
    .query(async ({ ctx, input }) => {
      await requireCircle(input.circleId, ctx.user.id);
      const moments = await ctx.db.query.mealMoments.findMany({
        where: and(
          eq(mealMoments.circleId, input.circleId),
          afterCursor(input.cursor, mealMoments.firedAt, mealMoments.id)
        ),
        with: withEntries,
        orderBy: [desc(mealMoments.firedAt), desc(mealMoments.id)],
        limit: input.limit + 1,
      });
      const page = toPage(moments, input.limit, (moment) => moment.firedAt);
      return { ...page, items: page.items.map(toFeedItem) };
    }),

  // What a circle ate on a local date. The app draws the shareable card from this.
  dayCard: protectedProcedure
    .meta({ openapi: { method: "GET", path: "/circles/{circleId}/day-card" } })
    .input(
      z.object({
        circleId: z.string(),
        // Y-M-D in the circle's local timezone.
        date: isoDateSchema,
      })
    )
    .output(z.any())
    .query(async ({ ctx, input: { circleId, date } }) => {
      const circle = await requireCircle(circleId, ctx.user.id);
      const moments = await momentsOnLocalDate(circleId, circle.timezone, date);
      return moments.length > 0
        ? { circleId, name: circle.name, emoji: circle.emoji, date, moments }
        : null;
    }),

  // Submit a plate photo for a moment. Creates a FoodEntry, atomically
  // increments DailyLog totals, upserts the moment slot, and pushes
  // CIRCLE_MOMENT_LOGGED to other circle members.
  submit: protectedProcedure
    .meta({ openapi: { method: "POST", path: "/moments/{momentId}/submit" } })
    .input(
      z.object({
        momentId: z.string(),
        entry: momentEntryDataSchema,
      })
    )
    .output(z.any())
    .mutation(async ({ ctx, input }) => {
      const me = ctx.user.id;
      const moment = await requireMomentMembership(input.momentId, me);
      const { circle } = moment;

      const [entry] = await logFoodEntries({
        userId: me,
        // The food counts for the day the moment fired, even if logged after midnight.
        date: moment.firedAt.toISOString().slice(0, 10),
        entries: [{ ...input.entry, mealType: inferMealTypeFromLabel(moment.label) }],
      });

      const slot = {
        foodEntryId: entry.id,
        photoUrl: entry.imageUrl,
        note: entry.note,
        mood: entry.mood,
        loggedAtMs: Date.now() - moment.firedAt.getTime(),
      };
      await ctx.db
        .insert(mealMomentEntries)
        // Someone who joined after the moment fired has no slot yet.
        .values({ momentId: moment.id, userId: me, ...slot })
        .onConflictDoUpdate({
          target: [mealMomentEntries.momentId, mealMomentEntries.userId],
          set: { ...slot, updatedAt: new Date() },
        });

      inBackground(
        "Moment notification",
        sendNotification(
          circle.members.map((member) => member.userId).filter((userId) => userId !== me),
          {
            title: `${circle.emoji} ${circle.name}`,
            body: `${ctx.user.name || "Someone"} logged for ${moment.label}`,
            tag: `circle-moment-logged-${moment.id}`,
            url: `eato://circle/${circle.id}/moment/${moment.id}`,
            data: {
              type: "CIRCLE_MOMENT_LOGGED",
              circleId: circle.id,
              momentId: moment.id,
              foodEntryId: entry.id,
            },
          }
        )
      );
      await unlockCircleBadges(me, moment.id, circle);

      return entry;
    }),

  // Toggle an emoji reaction on a moment slot. Callers must be in the
  // same circle as the slot's moment.
  react: protectedProcedure
    .meta({ openapi: { method: "POST", path: "/moments/entries/{entryId}/react" } })
    .input(
      z.object({
        entryId: z.string(),
        emoji: z.enum(REACTION_EMOJIS),
      })
    )
    .output(z.object({ active: z.boolean() }))
    .mutation(async ({ ctx, input: { entryId, emoji } }) => {
      const slot = await ctx.db.query.mealMomentEntries.findFirst({
        where: eq(mealMomentEntries.id, entryId),
        columns: { momentId: true },
      });
      if (!slot) throw new TRPCError({ code: "NOT_FOUND", message: "Entry not found" });
      await requireMomentMembership(slot.momentId, ctx.user.id);

      const removed = await ctx.db
        .delete(mealMomentReactions)
        .where(
          and(
            eq(mealMomentReactions.entryId, entryId),
            eq(mealMomentReactions.userId, ctx.user.id),
            eq(mealMomentReactions.emoji, emoji)
          )
        );
      if (removed.meta.changes > 0) return { active: false };

      await ctx.db
        .insert(mealMomentReactions)
        .values({ entryId, userId: ctx.user.id, emoji })
        .onConflictDoNothing();
      return { active: true };
    }),
});

/** Unlocks the circle badges earned by a submit. */
async function unlockCircleBadges(
  userId: string,
  momentId: string,
  circle: { id: string; members: unknown[] }
): Promise<void> {
  const [unlocked, slots, recent] = await db.batch([
    db.query.achievements.findMany({
      where: eq(achievements.userId, userId),
      columns: { badgeId: true },
    }),
    db.query.mealMomentEntries.findMany({
      where: and(eq(mealMomentEntries.momentId, momentId), isNotNull(mealMomentEntries.foodEntryId)),
      columns: { id: true },
    }),
    db
      .select({ firedAt: mealMoments.firedAt })
      .from(mealMomentEntries)
      .innerJoin(mealMoments, eq(mealMoments.id, mealMomentEntries.momentId))
      .where(
        and(
          eq(mealMomentEntries.userId, userId),
          isNotNull(mealMomentEntries.foodEntryId),
          eq(mealMoments.circleId, circle.id)
        )
      )
      .orderBy(desc(mealMomentEntries.createdAt))
      .limit(50),
  ]);

  const days = new Set(recent.map(({ firedAt }) => firedAt.toISOString().slice(0, 10)));
  const earned = {
    circle_first_moment: true,
    circle_full_house: slots.length >= circle.members.length,
    circle_seven_day: days.size >= 7,
  };
  const has = new Set(unlocked.map((achievement) => achievement.badgeId));
  const newBadges = Object.entries(earned).flatMap(([badgeId, isEarned]) =>
    isEarned && !has.has(badgeId) ? [badgeId] : []
  );
  if (newBadges.length === 0) return;

  await runBatch(unlockBadges(userId, newBadges));
  inBackground("Badge notification", notifyBadgesUnlocked(userId, newBadges));
}
