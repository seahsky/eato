import { eq } from "drizzle-orm";
import { db } from "@/db";
import { serviceTokens } from "@/db/schema";

interface ServiceToken {
  token: string;
  expiresAt: Date;
}

const REFRESH_BUFFER_MS = 5 * 60 * 1000;
const memory = new Map<string, ServiceToken>();

const isFresh = (cached: ServiceToken | undefined): cached is ServiceToken =>
  !!cached && cached.expiresAt.getTime() - REFRESH_BUFFER_MS > Date.now();

/** Returns a cached access token from memory or D1, or creates and stores a new one. */
export async function getServiceToken(
  name: string,
  create: () => Promise<ServiceToken>
): Promise<string> {
  const inMemory = memory.get(name);
  if (isFresh(inMemory)) return inMemory.token;

  let current: ServiceToken | undefined = await db.query.serviceTokens.findFirst({
    where: eq(serviceTokens.name, name),
  });
  if (!isFresh(current)) {
    current = await create();
    await db
      .insert(serviceTokens)
      .values({ name, ...current })
      .onConflictDoUpdate({ target: serviceTokens.name, set: current });
  }
  memory.set(name, current);
  return current.token;
}
