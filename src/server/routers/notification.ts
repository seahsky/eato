import { and, desc, eq } from "drizzle-orm";
import { z } from "zod";
import { db } from "@/db";
import { notificationSettings, nudges, pushSubscriptions, users } from "@/db/schema";
import { router, protectedProcedure } from "../trpc";
import { TRPCError } from "@trpc/server";
import { sendNudgeNotification } from "@/lib/notifications/triggers";
import { areFriends } from "../services/friendships";

// 4 hours in milliseconds
const NUDGE_COOLDOWN_MS = 4 * 60 * 60 * 1000;

const DEFAULT_SETTINGS = {
  friendFoodLogged: true,
  friendGoalReached: true,
  friendAdded: true,
  receiveNudges: true,
  circleMealMomentEnabled: true,
  circleAdhocCallsEnabled: true,
  timezone: "UTC",
};

async function lastNudge(fromUserId: string, toUserId: string) {
  const nudge = await db.query.nudges.findFirst({
    where: and(eq(nudges.fromUserId, fromUserId), eq(nudges.toUserId, toUserId)),
    orderBy: desc(nudges.createdAt),
  });
  if (!nudge) return null;
  const cooldownRemainingMs = Math.max(
    0,
    NUDGE_COOLDOWN_MS - (Date.now() - nudge.createdAt.getTime())
  );
  return { sentAt: nudge.createdAt, canSendNudge: cooldownRemainingMs === 0, cooldownRemainingMs };
}

export const notificationRouter = router({
  // Register an iOS device's APNs token, identified by the stable deviceId.
  registerIosDevice: protectedProcedure
    .meta({ openapi: { method: "POST", path: "/notifications/device/ios" } })
    .input(
      z.object({
        apnToken: z.string().min(32),
        deviceId: z.string().min(1),
        appVersion: z.string().optional(),
      })
    )
    .output(z.object({ success: z.boolean(), id: z.string() }))
    .mutation(async ({ ctx, input: { deviceId, apnToken, appVersion } }) => {
      const [[subscription]] = await ctx.db.batch([
        // Tokens rotate. Keying on the device keeps old ones from piling up.
        ctx.db
          .insert(pushSubscriptions)
          .values({ userId: ctx.user.id, deviceId, apnToken, appVersion })
          .onConflictDoUpdate({
            target: [pushSubscriptions.userId, pushSubscriptions.deviceId],
            set: { apnToken, appVersion },
          })
          .returning({ id: pushSubscriptions.id }),
        ctx.db
          .insert(notificationSettings)
          .values({ userId: ctx.user.id })
          .onConflictDoNothing(),
      ]);
      return { success: true, id: subscription.id };
    }),

  // Unregister an iOS device (sign-out / uninstall).
  unregisterIosDevice: protectedProcedure
    .meta({ openapi: { method: "POST", path: "/notifications/device/ios/remove" } })
    .input(z.object({ deviceId: z.string().min(1) }))
    .output(z.object({ success: z.boolean() }))
    .mutation(async ({ ctx, input }) => {
      await ctx.db
        .delete(pushSubscriptions)
        .where(
          and(
            eq(pushSubscriptions.userId, ctx.user.id),
            eq(pushSubscriptions.deviceId, input.deviceId)
          )
        );
      return { success: true };
    }),

  // Unsubscribe a specific device by ID
  unsubscribeDevice: protectedProcedure
    .meta({ openapi: { method: "DELETE", path: "/notifications/device/{subscriptionId}" } })
    .input(z.object({ subscriptionId: z.string() }))
    .output(z.object({ success: z.boolean() }))
    .mutation(async ({ ctx, input }) => {
      const { meta } = await ctx.db
        .delete(pushSubscriptions)
        .where(
          and(
            eq(pushSubscriptions.id, input.subscriptionId),
            eq(pushSubscriptions.userId, ctx.user.id)
          )
        );
      if (meta.changes === 0) {
        throw new TRPCError({ code: "NOT_FOUND", message: "Subscription not found" });
      }
      return { success: true };
    }),

  // Get notification settings
  getSettings: protectedProcedure
    .meta({ openapi: { method: "GET", path: "/notifications/settings" } })
    .input(z.void())
    .output(z.any())
    .query(async ({ ctx }) => {
      const settings = await ctx.db.query.notificationSettings.findFirst({
        where: eq(notificationSettings.userId, ctx.user.id),
        columns: { id: false, userId: false, createdAt: false, updatedAt: false },
      });
      return settings ?? DEFAULT_SETTINGS;
    }),

  // Update notification settings
  updateSettings: protectedProcedure
    .meta({ openapi: { method: "PUT", path: "/notifications/settings" } })
    .input(
      z.object({
        friendFoodLogged: z.boolean().optional(),
        friendGoalReached: z.boolean().optional(),
        friendAdded: z.boolean().optional(),
        receiveNudges: z.boolean().optional(),
        circleMealMomentEnabled: z.boolean().optional(),
        circleAdhocCallsEnabled: z.boolean().optional(),
        timezone: z.string().optional(),
      })
    )
    .output(z.any())
    .mutation(async ({ ctx, input }) => {
      const [settings] = await ctx.db
        .insert(notificationSettings)
        .values({ userId: ctx.user.id, ...input })
        .onConflictDoUpdate({
          target: notificationSettings.userId,
          set: { ...input, updatedAt: new Date() },
        })
        .returning();
      return settings;
    }),

  // Get user's registered iOS devices
  getSubscriptions: protectedProcedure
    .meta({ openapi: { method: "GET", path: "/notifications/subscriptions" } })
    .input(z.void())
    .output(z.any())
    .query(({ ctx }) =>
      ctx.db.query.pushSubscriptions.findMany({
        where: eq(pushSubscriptions.userId, ctx.user.id),
        columns: { id: true, deviceId: true, appVersion: true, createdAt: true },
        orderBy: desc(pushSubscriptions.createdAt),
      })
    ),

  // Send nudge to a friend (must be accepted friends).
  sendNudge: protectedProcedure
    .meta({ openapi: { method: "POST", path: "/notifications/nudge" } })
    .input(
      z.object({
        friendId: z.string(),
        message: z.string().max(200).optional(),
      })
    )
    .output(z.any())
    .mutation(async ({ ctx, input }) => {
      if (!(await areFriends(ctx.user.id, input.friendId))) {
        throw new TRPCError({
          code: "FORBIDDEN",
          message: "You can only nudge accepted friends",
        });
      }
      const friend = await ctx.db.query.users.findFirst({
        where: eq(users.id, input.friendId),
        columns: { id: true, name: true },
      });
      if (!friend) throw new TRPCError({ code: "NOT_FOUND", message: "Friend not found" });

      const last = await lastNudge(ctx.user.id, friend.id);
      if (last && !last.canSendNudge) {
        const hours = Math.ceil(last.cooldownRemainingMs / (60 * 60 * 1000));
        throw new TRPCError({
          code: "TOO_MANY_REQUESTS",
          message: `Please wait ${hours} more hour${hours > 1 ? "s" : ""} before sending another nudge`,
        });
      }

      await ctx.db
        .insert(nudges)
        .values({ fromUserId: ctx.user.id, toUserId: friend.id, message: input.message });
      const delivered = await sendNudgeNotification(
        friend.id,
        ctx.user.name || "A friend",
        input.message
      );
      return { success: true, delivered, friendName: friend.name };
    }),

  // Get last nudge sent to a specific friend (for cooldown display).
  getLastNudge: protectedProcedure
    .meta({ openapi: { method: "GET", path: "/notifications/nudge/last" } })
    .input(z.object({ friendId: z.string() }))
    .output(z.any())
    .query(({ ctx, input }) => lastNudge(ctx.user.id, input.friendId)),

  // Check if user has any registered iOS device
  hasSubscription: protectedProcedure
    .meta({ openapi: { method: "GET", path: "/notifications/has-subscription" } })
    .input(z.void())
    .output(z.boolean())
    .query(async ({ ctx }) => {
      const mine = eq(pushSubscriptions.userId, ctx.user.id);
      return (await ctx.db.$count(pushSubscriptions, mine)) > 0;
    }),
});
