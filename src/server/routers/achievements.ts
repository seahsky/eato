import { router, protectedProcedure } from "../trpc";
import { TRPCError } from "@trpc/server";
import {
  BADGES,
  getBadgesByCategory,
  getTotalBadgeCount,
  getAvatarFrame,
  getUnlockedThemes,
  AVATAR_FRAME_THRESHOLDS,
  THEME_UNLOCK_THRESHOLDS,
  type BadgeCategory,
  type AvatarFrame,
  type ThemeId,
} from "@/lib/gamification/badges";

import { and, desc, eq, gte } from "drizzle-orm";
import { achievements, users } from "@/db/schema";
import { z } from "zod";

export const achievementsRouter = router({
  // Get all user achievements with badge details
  getAll: protectedProcedure
    .meta({ openapi: { method: "GET", path: "/achievements" } })
    .input(z.void())
    .output(z.any())
    .query(async ({ ctx }) => {
    const { user } = ctx;
    const unlocked = await ctx.db.query.achievements.findMany({
      where: eq(achievements.userId, user.id),
      orderBy: desc(achievements.unlockedAt),
    });

    const unlockedBadgeIds = new Set(unlocked.map((a) => a.badgeId));

    // Map to badge details
    const unlockedBadges = unlocked
      .filter((a) => BADGES[a.badgeId])
      .map((a) => ({
        ...BADGES[a.badgeId],
        unlockedAt: a.unlockedAt,
      }));

    // Get all badges with unlock status
    const allBadges = Object.values(BADGES).map((badge) => ({
      ...badge,
      unlocked: unlockedBadgeIds.has(badge.id),
      unlockedAt: unlocked.find((a) => a.badgeId === badge.id)?.unlockedAt,
    }));

    return {
      unlockedBadges,
      allBadges,
      totalBadges: getTotalBadgeCount(),
      unlockedCount: unlockedBadges.length,
      avatarFrame: getAvatarFrame(unlockedBadges.length),
      currentAvatarFrame: user.avatarFrame,
      unlockedThemes: getUnlockedThemes(user.longestStreak),
      currentTheme: user.unlockedTheme,
    };
  }),

  // Get badges by category
  getByCategory: protectedProcedure
    .meta({ openapi: { method: "GET", path: "/achievements/by-category" } })
    .input(z.void())
    .output(z.any())
    .query(async ({ ctx }) => {
    const unlocked = await ctx.db.query.achievements.findMany({
      where: eq(achievements.userId, ctx.user.id),
    });

    const unlockedBadgeIds = new Set(unlocked.map((a) => a.badgeId));

    const categories: BadgeCategory[] = ["consistency", "logging", "goals", "social"];
    const result: Record<BadgeCategory, Array<typeof BADGES[string] & { unlocked: boolean }>> = {
      consistency: [],
      logging: [],
      goals: [],
      social: [],
    };

    for (const category of categories) {
      const badges = getBadgesByCategory(category);
      result[category] = badges.map((badge) => ({
        ...badge,
        unlocked: unlockedBadgeIds.has(badge.id),
      }));
    }

    return result;
  }),

  // Get recent achievements (for notifications/toasts)
  getRecent: protectedProcedure
    .meta({ openapi: { method: "GET", path: "/achievements/recent" } })
    .input(z.void())
    .output(z.any())
    .query(async ({ ctx }) => {
    const oneDayAgo = new Date(Date.now() - 24 * 60 * 60 * 1000);

    const recentAchievements = await ctx.db.query.achievements.findMany({
      where: and(eq(achievements.userId, ctx.user.id), gte(achievements.unlockedAt, oneDayAgo)),
      orderBy: desc(achievements.unlockedAt),
      limit: 5,
    });

    return recentAchievements
      .filter((a) => BADGES[a.badgeId])
      .map((a) => ({
        ...BADGES[a.badgeId],
        unlockedAt: a.unlockedAt,
      }));
  }),

  // Get achievement summary (for profile display)
  getSummary: protectedProcedure
    .meta({ openapi: { method: "GET", path: "/achievements/summary" } })
    .input(z.void())
    .output(z.any())
    .query(async ({ ctx }) => {
    const { user } = ctx;
    const achievementCount = await ctx.db.$count(achievements, eq(achievements.userId, user.id));

    return {
      badgeCount: achievementCount,
      totalBadges: getTotalBadgeCount(),
      avatarFrame: getAvatarFrame(achievementCount),
      currentAvatarFrame: user.avatarFrame,
      currentStreak: user.currentStreak,
      longestStreak: user.longestStreak,
    };
  }),

  // Update user's selected theme
  updateTheme: protectedProcedure
    .meta({ openapi: { method: "PUT", path: "/achievements/theme" } })
    .input(z.object({ theme: z.string() }))
    .output(z.any())
    .mutation(async ({ ctx, input }) => {
      const { theme } = input;

      // Validate theme exists
      if (!(theme in THEME_UNLOCK_THRESHOLDS)) {
        throw new TRPCError({ code: "BAD_REQUEST", message: `Invalid theme: ${theme}` });
      }

      const requiredStreak = THEME_UNLOCK_THRESHOLDS[theme as ThemeId];
      if (ctx.user.longestStreak < requiredStreak) {
        throw new TRPCError({ code: "BAD_REQUEST", message: `Theme "${theme}" requires a ${requiredStreak}-day streak to unlock` });
      }

      // Update theme
      await ctx.db.update(users).set({ unlockedTheme: theme }).where(eq(users.id, ctx.user.id));

      return { success: true, theme };
    }),

  // Update user's selected avatar frame
  updateAvatarFrame: protectedProcedure
    .meta({ openapi: { method: "PUT", path: "/achievements/avatar-frame" } })
    .input(z.object({ avatarFrame: z.string() }))
    .output(z.any())
    .mutation(async ({ ctx, input }) => {
      const { avatarFrame } = input;

      // Validate frame exists
      if (!(avatarFrame in AVATAR_FRAME_THRESHOLDS)) {
        throw new TRPCError({ code: "BAD_REQUEST", message: `Invalid avatar frame: ${avatarFrame}` });
      }

      // Get user's badge count to check if frame is unlocked
      const badgeCount = await ctx.db.$count(achievements, eq(achievements.userId, ctx.user.id));

      const requiredBadges = AVATAR_FRAME_THRESHOLDS[avatarFrame as AvatarFrame];
      if (badgeCount < requiredBadges) {
        throw new TRPCError({ code: "BAD_REQUEST", message: `Avatar frame "${avatarFrame}" requires ${requiredBadges} badges to unlock` });
      }

      // Update avatar frame
      await ctx.db.update(users).set({ avatarFrame }).where(eq(users.id, ctx.user.id));

      return { success: true, avatarFrame };
    }),
});
