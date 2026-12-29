import { verifyToken } from "@clerk/backend";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { users } from "@/db/schema";

/** Clerk user ID from the request's session token, or null when there is no valid one. */
async function authenticate(req: Request): Promise<string | null> {
  const token = req.headers.get("authorization")?.match(/^Bearer (.+)$/i)?.[1];
  if (!token) return null;

  const { CLERK_JWT_KEY, CLERK_SECRET_KEY } = process.env;
  if (!CLERK_JWT_KEY && !CLERK_SECRET_KEY) {
    throw new Error("Set CLERK_JWT_KEY or CLERK_SECRET_KEY to verify sign-ins.");
  }
  try {
    // With the JWT key, Clerk's SDK verifies without a network request.
    const { sub } = await verifyToken(token, {
      jwtKey: CLERK_JWT_KEY?.replace(/\\n/g, "\n"),
      secretKey: CLERK_SECRET_KEY,
    });
    return sub;
  } catch (error) {
    console.warn("Rejected session token:", error instanceof Error ? error.message : error);
    return null;
  }
}

export async function createContext(req: Request) {
  return createContextForClerkUser(await authenticate(req));
}

export async function createContextForClerkUser(userId: string | null) {
  const dbUser = userId
    ? await db.query.users.findFirst({ where: eq(users.clerkId, userId) })
    : undefined;
  return { userId, dbUser: dbUser ?? null, db };
}

export type Context = Awaited<ReturnType<typeof createContextForClerkUser>>;
