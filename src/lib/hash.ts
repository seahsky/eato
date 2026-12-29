import { createHash } from "node:crypto";

/** Cache key for text that should match regardless of case and outer spaces. */
export function hashText(value: string): string {
  return createHash("sha256").update(value.toLowerCase().trim()).digest("hex");
}
