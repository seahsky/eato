import { and, eq, gt, lt } from "drizzle-orm";
import { db } from "@/db";
import { translationCache } from "@/db/schema";
import { hashText } from "@/lib/hash";

// Translations rarely change.
const CACHE_TTL_MS = 30 * 24 * 60 * 60 * 1000;

export interface CachedTranslation {
  translatedText: string;
  detectedLang: string;
}

export async function getCachedTranslation(
  originalText: string
): Promise<CachedTranslation | null> {
  const cached = await db.query.translationCache.findFirst({
    columns: { translatedText: true, detectedLang: true },
    where: and(
      eq(translationCache.originalHash, hashText(originalText)),
      gt(translationCache.expiresAt, new Date())
    ),
  });
  return cached ?? null;
}

export async function cacheTranslation(
  originalText: string,
  translatedText: string,
  detectedLang: string
): Promise<void> {
  const row = { translatedText, detectedLang, expiresAt: new Date(Date.now() + CACHE_TTL_MS) };
  await db
    .insert(translationCache)
    .values({
      originalHash: hashText(originalText),
      originalText: originalText.toLowerCase().trim(),
      ...row,
    })
    .onConflictDoUpdate({ target: translationCache.originalHash, set: row });
}

export async function cleanupExpiredTranslations(): Promise<number> {
  const { meta } = await db
    .delete(translationCache)
    .where(lt(translationCache.expiresAt, new Date()));
  return meta.changes;
}
