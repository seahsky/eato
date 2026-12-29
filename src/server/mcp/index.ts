import { createClerkMcpWorker } from "@clerk/mcp-tools/fetch";
import { McpServer } from "@modelcontextprotocol/server";
import { registerEatoTools } from "./tools";

type McpWorker = ReturnType<typeof createClerkMcpWorker<Env, ExecutionContext>>;
let worker: McpWorker | undefined;

/** Serves /mcp and the sign-in metadata that Claude looks up under /.well-known. */
export function handleMcp(req: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
  const resourceUrl = process.env.MCP_RESOURCE_URL;
  if (!resourceUrl) throw new Error("Set MCP_RESOURCE_URL to use the Claude connector.");

  worker ??= createClerkMcpWorker<Env, ExecutionContext>({
    resourceUrl,
    requiredScopes: ["profile"],
    // Every request needs a token: Claude only starts sign-in on a 401.
    discoverable: false,
    // Off so that people's recipe and shopping activity is not sent to Clerk analytics.
    reporting: false,
    server: () => {
      const server = new McpServer({ name: "eato", version: "1.0.0" });
      registerEatoTools(server);
      return server;
    },
  });
  return worker.fetch(req, env, ctx);
}
