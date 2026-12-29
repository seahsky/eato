import { TRPCError } from "@trpc/server";
import { and, asc, desc, eq, gte } from "drizzle-orm";
import { z } from "zod";
import { db, insertMany, runBatch } from "@/db";
import { newId } from "@/db/id";
import { circleMembers, circles, circleSchedules, mealMoments } from "@/db/schema";
import { router, protectedProcedure } from "../trpc";
import {
  fireMealMoment,
  isMember,
  requireCircleMembership,
  requireCircleOwner,
  toFeedItem,
  withEntries,
} from "../services/circles";
import { areFriends } from "../services/friendships";

const MAX_CIRCLE_MEMBERS = 8;
// Ad-hoc moment cooldown: 1/hour/circle/user.
const ADHOC_MOMENT_COOLDOWN_MS = 60 * 60 * 1000;

// Validate "HH:MM" 24-hour local time string.
const localTimeSchema = z
  .string()
  .regex(/^([01]\d|2[0-3]):[0-5]\d$/, "localTime must be HH:MM (24h)");

const timezoneSchema = z
  .string()
  .max(64)
  .refine((timezone) => {
    try {
      new Intl.DateTimeFormat("en-US", { timeZone: timezone });
      return true;
    } catch {
      return false;
    }
  }, "Not a valid time zone");

const scheduleInputSchema = z.object({
  label: z.string().min(1).max(40),
  localTime: localTimeSchema,
  // 1..127 bitmask (bit 0 = Sun ... bit 6 = Sat). 0 disables every day.
  daysOfWeek: z.number().int().min(0).max(127).default(127),
});

/** The user's circles as list items, or only the one asked for. */
async function listCircles(userId: string, circleId?: string) {
  const memberships = await db.query.circleMembers.findMany({
    where: circleId ? isMember(circleId, userId) : eq(circleMembers.userId, userId),
    with: { circle: { with: { members: { columns: { id: true } } } } },
    orderBy: desc(circleMembers.joinedAt),
  });
  return memberships.map(({ circle, role, joinedAt }) => ({
    id: circle.id,
    name: circle.name,
    emoji: circle.emoji,
    timezone: circle.timezone,
    memberCount: circle.members.length,
    role,
    joinedAt,
  }));
}

export const circleRouter = router({
  // Create a circle. The caller becomes the OWNER and first member.
  create: protectedProcedure
    .meta({ openapi: { method: "POST", path: "/circles" } })
    .input(
      z.object({
        name: z.string().min(1).max(40),
        emoji: z.string().max(8).default("🍽️"),
        timezone: timezoneSchema.default("UTC"),
      })
    )
    .output(z.any())
    .mutation(async ({ ctx, input }) => {
      const circleId = newId();
      await ctx.db.batch([
        ctx.db.insert(circles).values({ id: circleId, createdById: ctx.user.id, ...input }),
        ctx.db.insert(circleMembers).values({ circleId, userId: ctx.user.id, role: "OWNER" }),
      ]);
      const [circle] = await listCircles(ctx.user.id, circleId);
      return circle;
    }),

  // List all circles the caller is in.
  list: protectedProcedure
    .meta({ openapi: { method: "GET", path: "/circles" } })
    .input(z.void())
    .output(z.any())
    .query(({ ctx }) => listCircles(ctx.user.id)),

  // Get a single circle with members + active schedules.
  // Caller must be a member.
  get: protectedProcedure
    .meta({ openapi: { method: "GET", path: "/circles/{circleId}" } })
    .input(z.object({ circleId: z.string() }))
    .output(z.any())
    .query(async ({ ctx, input }) => {
      const { circle, me } = await requireCircleMembership(input.circleId, ctx.user.id);
      return {
        id: circle.id,
        name: circle.name,
        emoji: circle.emoji,
        timezone: circle.timezone,
        mealMomentWindowMinutes: circle.mealMomentWindowMinutes,
        showEmptySlots: circle.showEmptySlots,
        createdAt: circle.createdAt,
        myRole: me.role,
        members: circle.members.map((m) => ({
          userId: m.userId,
          role: m.role,
          joinedAt: m.joinedAt,
          name: m.user.name,
          email: m.user.email,
        })),
        schedules: circle.schedules.map((s) => ({
          id: s.id,
          label: s.label,
          localTime: s.localTime,
          daysOfWeek: s.daysOfWeek,
          enabled: s.enabled,
        })),
      };
    }),

  // Invite a friend into the circle. Inviter must be a member; invitee
  // must already be an ACCEPTED friend of the inviter.
  invite: protectedProcedure
    .meta({ openapi: { method: "POST", path: "/circles/{circleId}/invite" } })
    .input(
      z.object({
        circleId: z.string(),
        friendUserId: z.string(),
      })
    )
    .output(z.object({ success: z.boolean() }))
    .mutation(async ({ ctx, input }) => {
      const { circle } = await requireCircleMembership(input.circleId, ctx.user.id);

      if (input.friendUserId === ctx.user.id) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: "Cannot invite yourself",
        });
      }

      if (circle.members.length >= MAX_CIRCLE_MEMBERS) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: `Circles are capped at ${MAX_CIRCLE_MEMBERS} members`,
        });
      }

      // Enforce friendship: inviter and invitee must be ACCEPTED friends.
      if (!(await areFriends(ctx.user.id, input.friendUserId))) {
        throw new TRPCError({
          code: "FORBIDDEN",
          message: "You can only invite accepted friends to a circle",
        });
      }

      // Idempotent: inviting a member again succeeds.
      await ctx.db
        .insert(circleMembers)
        .values({ circleId: circle.id, userId: input.friendUserId })
        .onConflictDoNothing();
      return { success: true };
    }),

  // Owner-only: remove a member from the circle.
  kick: protectedProcedure
    .meta({ openapi: { method: "POST", path: "/circles/{circleId}/kick" } })
    .input(
      z.object({
        circleId: z.string(),
        userId: z.string(),
      })
    )
    .output(z.object({ success: z.boolean() }))
    .mutation(async ({ ctx, input }) => {
      await requireCircleOwner(input.circleId, ctx.user.id, "remove members");
      if (input.userId === ctx.user.id) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: "Owners cannot kick themselves; use leave or delete",
        });
      }
      const { meta } = await ctx.db
        .delete(circleMembers)
        .where(isMember(input.circleId, input.userId));
      if (meta.changes === 0) {
        throw new TRPCError({ code: "NOT_FOUND", message: "Member not found" });
      }
      return { success: true };
    }),

  // Leave the circle. If caller is the last member, the circle is deleted.
  // Owners cannot leave unless they're alone — they must hand off or delete.
  leave: protectedProcedure
    .meta({ openapi: { method: "POST", path: "/circles/{circleId}/leave" } })
    .input(z.object({ circleId: z.string() }))
    .output(z.object({ success: z.boolean(), deleted: z.boolean() }))
    .mutation(async ({ ctx, input }) => {
      const { circle, me } = await requireCircleMembership(input.circleId, ctx.user.id);

      const isLastMember = circle.members.length === 1;

      if (me.role === "OWNER" && !isLastMember) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message:
            "Owners must hand off ownership or delete the circle before leaving",
        });
      }

      if (isLastMember) {
        await ctx.db.delete(circles).where(eq(circles.id, circle.id));
      } else {
        await ctx.db.delete(circleMembers).where(eq(circleMembers.id, me.id));
      }
      return { success: true, deleted: isLastMember };
    }),

  // Owner-only: delete the circle (cascades members/schedules/moments).
  delete: protectedProcedure
    .meta({ openapi: { method: "DELETE", path: "/circles/{circleId}" } })
    .input(z.object({ circleId: z.string() }))
    .output(z.object({ success: z.boolean() }))
    .mutation(async ({ ctx, input }) => {
      await requireCircleOwner(input.circleId, ctx.user.id, "delete the circle");
      await ctx.db.delete(circles).where(eq(circles.id, input.circleId));
      return { success: true };
    }),

  // Owner-only: replace the schedule list with the new one.
  setSchedule: protectedProcedure
    .meta({ openapi: { method: "PUT", path: "/circles/{circleId}/schedule" } })
    .input(
      z.object({
        circleId: z.string(),
        schedules: z.array(scheduleInputSchema).max(8),
      })
    )
    .output(z.any())
    .mutation(async ({ ctx, input: { circleId, schedules } }) => {
      await requireCircleOwner(circleId, ctx.user.id, "edit the schedule");
      await runBatch([
        ctx.db.delete(circleSchedules).where(eq(circleSchedules.circleId, circleId)),
        ...insertMany(
          circleSchedules,
          schedules.map((schedule) => ({ ...schedule, circleId }))
        ),
      ]);
      return ctx.db.query.circleSchedules.findMany({
        where: eq(circleSchedules.circleId, circleId),
        orderBy: asc(circleSchedules.localTime),
      });
    }),

  // Owner: update window/showEmptySlots/timezone/name/emoji.
  update: protectedProcedure
    .meta({ openapi: { method: "PATCH", path: "/circles/{circleId}" } })
    .input(
      z.object({
        circleId: z.string(),
        name: z.string().min(1).max(40).optional(),
        emoji: z.string().max(8).optional(),
        timezone: timezoneSchema.optional(),
        mealMomentWindowMinutes: z.number().int().min(5).max(180).optional(),
        showEmptySlots: z.boolean().optional(),
      })
    )
    .output(z.any())
    .mutation(async ({ ctx, input: { circleId, ...changes } }) => {
      await requireCircleOwner(circleId, ctx.user.id, "update settings");
      await ctx.db
        .update(circles)
        // The date keeps an update without changes valid SQL.
        .set({ ...changes, updatedAt: new Date() })
        .where(eq(circles.id, circleId));
      const [circle] = await listCircles(ctx.user.id, circleId);
      return circle;
    }),

  // Ad-hoc "I'm eating" call. Creates a MealMoment(kind=ADHOC), pre-creates
  // empty entries for all members, and pushes CIRCLE_MOMENT_FIRED. Rate-
  // limited to 1/hour/circle/user (mirrors the Nudge cooldown pattern).
  callMoment: protectedProcedure
    .meta({ openapi: { method: "POST", path: "/circles/{circleId}/call" } })
    .input(
      z.object({
        circleId: z.string(),
        label: z.string().min(1).max(40).optional(),
      })
    )
    .output(z.any())
    .mutation(async ({ ctx, input }) => {
      const { circle } = await requireCircleMembership(input.circleId, ctx.user.id);

      // Cooldown check: any moment this user triggered in this circle in the
      // last hour blocks a new call.
      const cooldownStart = new Date(Date.now() - ADHOC_MOMENT_COOLDOWN_MS);
      const recentCall = await ctx.db.query.mealMoments.findFirst({
        where: and(
          eq(mealMoments.circleId, circle.id),
          eq(mealMoments.kind, "ADHOC"),
          eq(mealMoments.triggeredByUserId, ctx.user.id),
          gte(mealMoments.firedAt, cooldownStart)
        ),
        orderBy: desc(mealMoments.firedAt),
      });
      if (recentCall) {
        const remainingMs =
          ADHOC_MOMENT_COOLDOWN_MS -
          (Date.now() - recentCall.firedAt.getTime());
        const remainingMin = Math.max(1, Math.ceil(remainingMs / 60000));
        throw new TRPCError({
          code: "TOO_MANY_REQUESTS",
          message: `Please wait ${remainingMin} more minute${remainingMin > 1 ? "s" : ""} before calling another moment`,
        });
      }

      const momentId = await fireMealMoment({
        circleId: circle.id,
        kind: "ADHOC",
        label: input.label ?? "Eating now",
        triggeredByUserId: ctx.user.id,
      });
      const moment = await ctx.db.query.mealMoments.findFirst({
        where: eq(mealMoments.id, momentId),
        with: withEntries,
      });
      return moment && toFeedItem(moment);
    }),
});
