import { and, desc, eq, inArray, or, sql } from "drizzle-orm";
import { z } from "zod";
import { foodEntries, friendCodes, friendships, users } from "@/db/schema";
import { router, protectedProcedure } from "../trpc";
import { TRPCError } from "@trpc/server";
import { nanoid } from "nanoid";
import { afterCursor, cursorSchema, toPage } from "../pagination";
import { isPair, orderedPair } from "../services/friendships";

// Friend code lifetime (24h, matches the old partner code semantics).
const FRIEND_CODE_TTL_MS = 24 * 60 * 60 * 1000;

const friendCodeOutputSchema = z.object({
  code: z.string(),
  expiresAt: z.date(),
});

const acceptFriendCodeOutputSchema = z.object({
  success: z.boolean(),
  friendName: z.string().nullable(),
});

const removeFriendOutputSchema = z.object({
  success: z.boolean(),
});

const friendListOutputSchema = z.array(
  z.object({
    id: z.string(),
    name: z.string().nullable(),
    email: z.string(),
    friendedAt: z.date(),
  })
);

const friendFeedItemSchema = z.object({
  id: z.string(),
  userId: z.string(),
  userName: z.string().nullable(),
  name: z.string(),
  imageUrl: z.string().nullable(),
  calories: z.number(),
  mealType: z.string().nullable(),
  mood: z.string().nullable(),
  note: z.string().nullable(),
  consumedAt: z.date(),
});

const friendFeedOutputSchema = z.object({
  items: z.array(friendFeedItemSchema),
  nextCursor: z.string().nullable(),
});

export const friendRouter = router({
  // Generate a personal friend code that another user can redeem.
  // Replaces an existing code for the same user (one active code per user).
  generateFriendCode: protectedProcedure
    .meta({ openapi: { method: "POST", path: "/friends/code" } })
    .input(z.void())
    .output(friendCodeOutputSchema)
    .mutation(async ({ ctx }) => {
      const code = nanoid(6).toUpperCase();
      const expiresAt = new Date(Date.now() + FRIEND_CODE_TTL_MS);
      await ctx.db
        .insert(friendCodes)
        .values({ userId: ctx.user.id, code, expiresAt })
        .onConflictDoUpdate({
          target: friendCodes.userId,
          set: { code, expiresAt, createdAt: new Date() },
        });
      return { code, expiresAt };
    }),

  // Redeem someone else's friend code. Creates an ACCEPTED friendship row.
  acceptFriendCode: protectedProcedure
    .meta({ openapi: { method: "POST", path: "/friends/accept" } })
    .input(z.object({ code: z.string().length(6) }))
    .output(acceptFriendCodeOutputSchema)
    .mutation(async ({ ctx, input }) => {
      const [match] = await ctx.db
        .select({ code: friendCodes, friendName: users.name })
        .from(friendCodes)
        .innerJoin(users, eq(users.id, friendCodes.userId))
        .where(eq(friendCodes.code, input.code.toUpperCase()));

      if (!match || match.code.expiresAt < new Date()) {
        throw new TRPCError({ code: "NOT_FOUND", message: "Invalid or expired code" });
      }
      if (match.code.userId === ctx.user.id) {
        throw new TRPCError({ code: "BAD_REQUEST", message: "Cannot friend yourself" });
      }

      const accepted = { status: "ACCEPTED", acceptedAt: new Date() } as const;
      await ctx.db.batch([
        ctx.db
          .insert(friendships)
          .values({ ...orderedPair(ctx.user.id, match.code.userId), ...accepted })
          .onConflictDoUpdate({
            target: [friendships.userAId, friendships.userBId],
            set: accepted,
          }),
        // Burn the code so it can't be re-used.
        ctx.db.delete(friendCodes).where(eq(friendCodes.code, match.code.code)),
      ]);

      return { success: true, friendName: match.friendName };
    }),

  // Remove a friend (deletes the Friendship row regardless of status).
  removeFriend: protectedProcedure
    .meta({ openapi: { method: "POST", path: "/friends/remove" } })
    .input(z.object({ friendId: z.string() }))
    .output(removeFriendOutputSchema)
    .mutation(async ({ ctx, input }) => {
      const { meta } = await ctx.db
        .delete(friendships)
        .where(isPair(ctx.user.id, input.friendId));
      if (meta.changes === 0) {
        throw new TRPCError({ code: "NOT_FOUND", message: "Friendship not found" });
      }
      return { success: true };
    }),

  // List the current user's accepted friends.
  listFriends: protectedProcedure
    .meta({ openapi: { method: "GET", path: "/friends" } })
    .input(z.void())
    .output(friendListOutputSchema)
    .query(async ({ ctx }) => {
      const me = ctx.user.id;
      const rows = await ctx.db
        .select({
          id: users.id,
          name: users.name,
          email: users.email,
          acceptedAt: friendships.acceptedAt,
          createdAt: friendships.createdAt,
        })
        .from(friendships)
        .innerJoin(
          users,
          or(
            and(eq(friendships.userAId, me), eq(users.id, friendships.userBId)),
            and(eq(friendships.userBId, me), eq(users.id, friendships.userAId))
          )
        )
        .where(eq(friendships.status, "ACCEPTED"))
        .orderBy(desc(friendships.acceptedAt));

      return rows.map(({ acceptedAt, createdAt, ...friend }) => ({
        ...friend,
        friendedAt: acceptedAt ?? createdAt,
      }));
    }),

  // Paginated feed of recent meals from accepted friends.
  friendFeed: protectedProcedure
    .meta({ openapi: { method: "GET", path: "/friends/feed" } })
    .input(
      z.object({
        cursor: cursorSchema.nullish(),
        limit: z.number().min(1).max(50).default(20),
      })
    )
    .output(friendFeedOutputSchema)
    .query(async ({ ctx, input }) => {
      const me = ctx.user.id;
      const friendIds = ctx.db
        .select({
          id: sql<string>`case when ${friendships.userAId} = ${me} then ${friendships.userBId} else ${friendships.userAId} end`,
        })
        .from(friendships)
        .where(
          and(
            eq(friendships.status, "ACCEPTED"),
            or(eq(friendships.userAId, me), eq(friendships.userBId, me))
          )
        );

      const entries = await ctx.db
        .select({
          id: foodEntries.id,
          userId: foodEntries.userId,
          userName: users.name,
          name: foodEntries.name,
          imageUrl: foodEntries.imageUrl,
          calories: foodEntries.calories,
          mealType: foodEntries.mealType,
          mood: foodEntries.mood,
          note: foodEntries.note,
          consumedAt: foodEntries.consumedAt,
        })
        .from(foodEntries)
        .innerJoin(users, eq(users.id, foodEntries.userId))
        .where(
          and(
            inArray(foodEntries.userId, friendIds),
            afterCursor(input.cursor, foodEntries.consumedAt, foodEntries.id)
          )
        )
        .orderBy(desc(foodEntries.consumedAt), desc(foodEntries.id))
        .limit(input.limit + 1);

      return toPage(entries, input.limit, (entry) => entry.consumedAt);
    }),
});
