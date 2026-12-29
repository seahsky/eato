/**
 * Energy Balance Utilities
 *
 * Provides qualitative categorization of calorie consumption
 * to reduce anxiety around exact numbers.
 *
 * Thresholds (strict ±10%):
 * - LIGHT: < 90% of goal
 * - BALANCED: 90-100% of goal
 * - FULL: > 100% of goal
 */

export type EnergyBalanceLevel = "LIGHT" | "BALANCED" | "FULL";

export interface EnergyBalanceThresholds {
  lightMax: number; // < this = LIGHT
  balancedMax: number; // <= this = BALANCED, > this = FULL
}

export const DEFAULT_THRESHOLDS: EnergyBalanceThresholds = {
  lightMax: 0.9, // < 90%
  balancedMax: 1.0, // <= 100%
};

/**
 * Calculate the energy balance level based on consumed vs goal
 */
export function getEnergyBalance(
  consumed: number,
  goal: number,
  thresholds: EnergyBalanceThresholds = DEFAULT_THRESHOLDS
): EnergyBalanceLevel {
  if (goal <= 0) return "BALANCED"; // Edge case: no goal set

  const ratio = consumed / goal;

  if (ratio < thresholds.lightMax) return "LIGHT";
  if (ratio <= thresholds.balancedMax) return "BALANCED";
  return "FULL";
}
