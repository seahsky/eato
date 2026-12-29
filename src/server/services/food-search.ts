/**
 * Unified Food Search Service
 *
 * Provides food search across FatSecret API with caching and translation support.
 */

import { searchProducts } from "./fatsecret";
import { getCachedResults, cacheResults } from "./search-cache";
import { translateToEnglish, mightNeedTranslation } from "./translation";
import { inBackground } from "@/lib/background";
import type { FoodProduct, FoodSearchResult, TranslationInfo } from "@/types/food";

/**
 * Search for foods across all available sources.
 * Flow:
 * 1. Translate query if non-English
 * 2. Check search result cache
 * 3. Query FatSecret API
 * 4. Cache and return results
 */
export async function searchFoods(
  query: string,
  page = 1,
  pageSize = 20
): Promise<FoodSearchResult> {
  // Step 1: Translate if needed
  let searchQuery = query;
  let translationInfo: TranslationInfo | undefined;

  if (mightNeedTranslation(query)) {
    const translation = await translateToEnglish(query);
    if (translation.wasTranslated) {
      searchQuery = translation.translatedText;
      translationInfo = {
        originalQuery: translation.originalText,
        translatedQuery: translation.translatedText,
        detectedLanguage: translation.detectedLang,
        fromCache: translation.fromCache,
      };
    }
  }

  // Step 2: Check cache (only for page 1, using translated query)
  if (page === 1) {
    const cached = await getCachedResults(searchQuery);
    if (cached) {
      return {
        ...cached,
        page: 1,
        hasMore: cached.totalCount > pageSize,
        translationInfo,
      };
    }
  }

  // Step 3: Query FatSecret API
  let products: FoodProduct[] = [];
  let totalCount = 0;
  let error: string | undefined;

  try {
    const result = await searchProducts(searchQuery, page, pageSize);
    products = result.products;
    totalCount = result.totalCount;
  } catch (err) {
    error = err instanceof Error ? err.message : "FatSecret search failed";
    console.error("FatSecret search error:", err);
  }

  const result: FoodSearchResult = {
    products,
    totalCount,
    page,
    hasMore: page * pageSize < totalCount,
    sources: {
      fatsecret: { count: totalCount, error },
    },
    translationInfo,
  };

  // Step 4: Cache results for page 1 only
  if (page === 1 && products.length > 0) {
    inBackground("Search caching", cacheResults(searchQuery, result));
  }

  return result;
}

/**
 * Fast search - returns cached results immediately if available,
 * otherwise queries FatSecret API directly.
 */
export async function searchFoodsFast(
  query: string,
  pageSize = 20
): Promise<FoodSearchResult & { fromCache?: boolean }> {
  // Step 1: Translate if needed
  let searchQuery = query;
  let translationInfo: TranslationInfo | undefined;

  if (mightNeedTranslation(query)) {
    const translation = await translateToEnglish(query);
    if (translation.wasTranslated) {
      searchQuery = translation.translatedText;
      translationInfo = {
        originalQuery: translation.originalText,
        translatedQuery: translation.translatedText,
        detectedLanguage: translation.detectedLang,
        fromCache: translation.fromCache,
      };
    }
  }

  // Step 2: Check cache first
  const cached = await getCachedResults(searchQuery);
  if (cached) {
    return {
      ...cached,
      page: 1,
      hasMore: cached.totalCount > pageSize,
      translationInfo,
      fromCache: true,
    };
  }

  // Step 3: Query FatSecret API
  let products: FoodProduct[] = [];
  let totalCount = 0;
  let error: string | undefined;

  try {
    const result = await searchProducts(searchQuery, 1, pageSize);
    products = result.products;
    totalCount = result.totalCount;
  } catch (err) {
    error = err instanceof Error ? err.message : "FatSecret search failed";
  }

  return {
    products: products.slice(0, pageSize),
    totalCount,
    page: 1,
    hasMore: totalCount > pageSize,
    sources: {
      fatsecret: { count: totalCount, error },
    },
    translationInfo,
    fromCache: false,
  };
}
