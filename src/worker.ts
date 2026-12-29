import { createHash, timingSafeEqual } from "node:crypto";
import { createOpenApiFetchHandler } from "trpc-to-openapi";
import { createContext } from "@/server/context";
import { handleClerkWebhook } from "@/server/clerk-webhook";
import { runCron } from "@/server/cron";
import { appRouter } from "@/server/routers";

const REST = "/api/rest";
const MCP_PATHS = new Set([
  "/mcp",
  "/.well-known/oauth-protected-resource/mcp",
  "/.well-known/oauth-authorization-server",
]);

function hasApiKey(req: Request): boolean {
  const expected = process.env.MOBILE_API_KEY;
  if (!expected) return false;
  // Hashing makes the lengths equal, which timingSafeEqual requires.
  const digest = (text: string) => createHash("sha256").update(text).digest();
  return timingSafeEqual(digest(req.headers.get("x-api-key") ?? ""), digest(expected));
}

function handleRest(req: Request) {
  // The app sends no content type when it has no body, and trpc-to-openapi refuses that.
  // (req.body can't tell: Cloudflare gives a POST without a body an empty stream.)
  if (!req.headers.has("content-type")) {
    req = new Request(req, { headers: [...req.headers, ["content-type", "application/json"]] });
  }
  return createOpenApiFetchHandler({
    endpoint: REST,
    router: appRouter,
    createContext: () => createContext(req),
    onError: ({ error, path }: { error: { code: string }; path?: string }) => {
      if (error.code === "INTERNAL_SERVER_ERROR") console.error(`REST ${path} failed:`, error);
    },
    req,
  });
}

async function route(req: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
  const { pathname } = new URL(req.url);

  if (pathname === `${REST}/health`) return handleRest(req);
  if (pathname.startsWith(`${REST}/`)) {
    return hasApiKey(req) ? handleRest(req) : Response.json({ error: "unauthorized" }, { status: 401 });
  }
  if (pathname === "/api/webhooks/clerk" && req.method === "POST") return handleClerkWebhook(req);
  if (MCP_PATHS.has(pathname)) {
    // Loaded on demand so that the app's requests don't pay for starting the MCP SDK.
    const { handleMcp } = await import("@/server/mcp");
    return handleMcp(req, env, ctx);
  }
  return Response.json({ error: "not found" }, { status: 404 });
}

export default {
  async fetch(req, env, ctx) {
    try {
      return await route(req, env, ctx);
    } catch (error) {
      console.error(`${req.method} ${new URL(req.url).pathname} failed:`, error);
      return Response.json({ error: "internal error" }, { status: 500 });
    }
  },
  async scheduled(event) {
    await runCron(new Date(event.scheduledTime));
  },
} satisfies ExportedHandler<Env>;
