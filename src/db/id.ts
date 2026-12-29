/**
 * A 24-character hex ID, the shape MongoDB gave the rows that were imported and
 * the shape the API checks for. Starts with the time, so new rows are appended to
 * the primary key index instead of scattered through it.
 */
export function newId(): string {
  const seconds = Math.floor(Date.now() / 1000).toString(16).padStart(8, "0");
  const random = crypto.getRandomValues(new Uint8Array(8));
  return seconds + Array.from(random, (byte) => byte.toString(16).padStart(2, "0")).join("");
}
