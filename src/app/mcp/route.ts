import { clerkInstrumentHandler } from "@clerk/mcp-tools/next";
import { createMcpHandler } from "mcp-handler";
import { getMcpAuthOptions } from "@/server/mcp/auth-options";
import { registerEatoTools } from "@/server/mcp/tools";

export const dynamic = "force-dynamic";

const mcpHandler = createMcpHandler(registerEatoTools, {
  serverInfo: { name: "eato", version: "1.0.0" },
});

const handler = (req: Request) =>
  clerkInstrumentHandler(mcpHandler, getMcpAuthOptions())(req);

export { handler as GET, handler as POST, handler as DELETE };
