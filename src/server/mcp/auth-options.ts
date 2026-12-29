import type { McpAuthOptions } from "@clerk/mcp-tools/next";

// A function rather than a constant: the Docker build has no runtime
// environment, so reading the variable at import time would fail the build.
export function getMcpAuthOptions() {
  const resourceUrl = process.env.MCP_RESOURCE_URL;
  if (!resourceUrl) {
    throw new Error("Missing MCP_RESOURCE_URL environment variable");
  }
  return {
    resourceUrl,
    requiredScopes: ["profile"],
    // Every request needs a token: Claude only starts sign-in on a 401.
    discoverable: false,
    // Off so that people's recipe and shopping activity is not sent to Clerk analytics.
    reporting: false,
  } satisfies McpAuthOptions;
}
