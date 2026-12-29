import { and, eq, gt, lt } from "drizzle-orm";
import { db } from "@/db";
import { searchCache } from "@/db/schema";
import { hashText } from "@/lib/hash";
import type { FoodProduct, FoodSearchResult } from "@/types/food";

const CACHE_TTL_MS = 24 * 60 * 60 * 1000; // 24 hours

export interface CachedSearchResult {
  products: FoodProduct[];
  totalCount: number;
  sources: FoodSearchResult["sources"];
}

export async function getCachedResults(query: string): Promise<CachedSearchResult | null> {
  const cached = await db.query.searchCache.findFirst({
    where: and(eq(searchCache.queryHash, hashText(query)), gt(searchCache.expiresAt, new Date())),
  });
  return cached
    ? { products: cached.results, totalCount: cached.totalCount, sources: cached.sources }
    : null;
}

export async function cacheResults(query: string, results: FoodSearchResult): Promise<void> {
  const row = {
    results: results.products,
    totalCount: results.totalCount,
    sources: results.sources,
    expiresAt: new Date(Date.now() + CACHE_TTL_MS),
  };
  await db
    .insert(searchCache)
    .values({ queryHash: hashText(query), query: query.toLowerCase().trim(), ...row })
    .onConflictDoUpdate({ target: searchCache.queryHash, set: row });
}

export async function clearCachedResults(query: string): Promise<number> {
  const { meta } = await db.delete(searchCache).where(eq(searchCache.queryHash, hashText(query)));
  return meta.changes;
}

export async function cleanupExpiredCache(): Promise<number> {
  const { meta } = await db.delete(searchCache).where(lt(searchCache.expiresAt, new Date()));
  return meta.changes;
}
