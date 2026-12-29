import { TRPCError } from "@trpc/server";
import { and, eq } from "drizzle-orm";
import { z } from "zod";
import { db } from "@/db";
import { dailyLogs, profiles, users } from "@/db/schema";
import { router, protectedProcedure } from "../trpc";
import { calculateBMR, calculateTDEE } from "@/lib/bmr";
import { dayStart } from "../services/foodLogger";

const energyUnitSchema = z.enum(["KCAL", "KJ"]);
const displayModeSchema = z.enum(["QUALITATIVE", "EXACT"]);

const bodyMetricsSchema = z.object({
  age: z.number().min(13).max(120),
  weight: z.number().min(20).max(500),
  height: z.number().min(50).max(300),
  gender: z.enum(["MALE", "FEMALE"]),
  activityLevel: z.enum([
    "SEDENTARY",
    "LIGHTLY_ACTIVE",
    "MODERATELY_ACTIVE",
    "ACTIVE",
    "VERY_ACTIVE",
  ]),
});
const calorieGoalSchema = z.number().min(1000).max(10000);

function energyNeeds(metrics: z.infer<typeof bodyMetricsSchema>) {
  const bmr = calculateBMR(metrics.weight, metrics.height, metrics.age, metrics.gender);
  return { bmr, tdee: calculateTDEE(bmr, metrics.activityLevel) };
}

function upsertProfile(userId: string, values: Omit<typeof profiles.$inferInsert, "userId">) {
  return db
    .insert(profiles)
    .values({ userId, ...values })
    .onConflictDoUpdate({ target: profiles.userId, set: { ...values, updatedAt: new Date() } })
    .returning();
}

async function updateProfile(userId: string, changes: Partial<typeof profiles.$inferInsert>) {
  const [profile] = await db
    .update(profiles)
    // The date keeps an update without changes valid SQL.
    .set({ ...changes, updatedAt: new Date() })
    .where(eq(profiles.userId, userId))
    .returning();
  if (!profile) throw new TRPCError({ code: "NOT_FOUND", message: "Profile not found" });
  return profile;
}

export const profileRouter = router({
  // Get profile
  get: protectedProcedure
    .meta({ openapi: { method: "GET", path: "/profile" } })
    .input(z.void())
    .output(z.any())
    .query(async ({ ctx }) => {
      const profile = await ctx.db.query.profiles.findFirst({
        where: eq(profiles.userId, ctx.user.id),
      });
      return profile ?? null;
    }),

  // Create or update profile
  upsert: protectedProcedure
    .meta({ openapi: { method: "PUT", path: "/profile" } })
    .input(
      bodyMetricsSchema.extend({
        calorieGoal: calorieGoalSchema.optional(),
        energyUnit: energyUnitSchema.optional(),
      })
    )
    .output(z.any())
    .mutation(async ({ ctx, input }) => {
      const needs = energyNeeds(input);
      const [profile] = await upsertProfile(ctx.user.id, {
        ...input,
        ...needs,
        calorieGoal: input.calorieGoal ?? needs.tdee,
      });
      return profile;
    }),

  // Update just the calorie goal
  updateGoal: protectedProcedure
    .meta({ openapi: { method: "PUT", path: "/profile/goal" } })
    .input(z.object({ calorieGoal: calorieGoalSchema }))
    .output(z.any())
    .mutation(async ({ ctx, input: { calorieGoal } }) => {
      const profile = await updateProfile(ctx.user.id, { calorieGoal });

      // Today's log keeps its own copy of the goal, so stats stay consistent.
      const today = dayStart(new Date().toISOString().slice(0, 10));
      await ctx.db
        .update(dailyLogs)
        .set({ calorieGoal })
        .where(and(eq(dailyLogs.userId, ctx.user.id), eq(dailyLogs.date, today)));

      return profile;
    }),

  // Update energy unit preference
  updateEnergyUnit: protectedProcedure
    .meta({ openapi: { method: "PUT", path: "/profile/energy-unit" } })
    .input(z.object({ energyUnit: energyUnitSchema }))
    .output(z.any())
    .mutation(({ ctx, input }) => updateProfile(ctx.user.id, input)),

  // Calculate BMR preview (without saving)
  calculateBMRPreview: protectedProcedure
    .meta({ openapi: { method: "POST", path: "/profile/calculate-bmr" } })
    .input(bodyMetricsSchema)
    .output(z.object({ bmr: z.number(), tdee: z.number() }))
    .query(({ input }) => energyNeeds(input)),

  // Complete onboarding wizard - creates profile and marks user as onboarded
  completeOnboarding: protectedProcedure
    .meta({ openapi: { method: "POST", path: "/profile/complete-onboarding" } })
    .input(bodyMetricsSchema.extend({ calorieGoal: calorieGoalSchema }))
    .output(z.any())
    .mutation(async ({ ctx, input }) => {
      const needs = energyNeeds(input);
      const [[profile]] = await ctx.db.batch([
        upsertProfile(ctx.user.id, { ...input, ...needs }),
        ctx.db.update(users).set({ profileCompleted: true }).where(eq(users.id, ctx.user.id)),
      ]);
      return { profile, ...needs };
    }),

  // Update display mode preference (Qualitative vs Exact)
  updateDisplayMode: protectedProcedure
    .meta({ openapi: { method: "PUT", path: "/profile/display-mode" } })
    .input(z.object({ displayMode: displayModeSchema }))
    .output(z.any())
    .mutation(({ ctx, input }) => updateProfile(ctx.user.id, input)),

  // Update weekly budget settings
  updateWeeklyBudget: protectedProcedure
    .meta({ openapi: { method: "PUT", path: "/profile/weekly-budget" } })
    .input(
      z.object({
        weeklyCalorieBudget: z.number().min(7000).max(70000).nullable().optional(),
        weekStartDay: z.number().min(0).max(6).optional(),
      })
    )
    .output(z.any())
    .mutation(({ ctx, input }) => updateProfile(ctx.user.id, input)),
});
