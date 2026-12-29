import { waitUntil } from "cloudflare:workers";

/**
 * Runs work whose result the caller does not need. Without waitUntil, Cloudflare
 * cancels it once the response has been sent.
 */
export function inBackground(label: string, work: Promise<unknown>): void {
  waitUntil(work.catch((error) => console.error(`${label} failed:`, error)));
}
