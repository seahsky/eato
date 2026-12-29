import { and, eq } from "drizzle-orm";
import { db } from "@/db";
import { friendships } from "@/db/schema";

/** A pair is stored once, with the lower ID first. */
export function orderedPair(a: string, b: string) {
  return a < b ? { userAId: a, userBId: b } : { userAId: b, userBId: a };
}

export function isPair(a: string, b: string) {
  const { userAId, userBId } = orderedPair(a, b);
  return and(eq(friendships.userAId, userAId), eq(friendships.userBId, userBId));
}

export async function areFriends(a: string, b: string): Promise<boolean> {
  const accepted = and(isPair(a, b), eq(friendships.status, "ACCEPTED"));
  return (await db.$count(friendships, accepted)) > 0;
}
