import { expect, test } from "vitest";
import { unstable_startWorker } from "wrangler";

// The other tests load modules through Vite. Only the real bundle shows that a
// package can't start in a Worker, and a dry-run deploy does not run it.
test("the bundled Worker starts and answers", { timeout: 30_000 }, async () => {
  const worker = await unstable_startWorker({
    config: "wrangler.jsonc",
    dev: { server: { port: 0 }, inspector: false, logLevel: "error" },
  });
  try {
    const health = await worker.fetch("http://localhost/api/rest/health");
    expect(await health.json()).toMatchObject({ status: "ok" });
    const code = await worker.fetch("http://localhost/api/rest/friends/code", { method: "POST" });
    expect(code.status).toBe(401);
  } finally {
    await worker.dispose();
  }
});
