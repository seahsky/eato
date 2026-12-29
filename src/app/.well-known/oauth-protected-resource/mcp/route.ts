import { metadataCorsHandler, protectedResourceMetadataHandler } from "@clerk/mcp-tools/next";
import { getMcpAuthOptions } from "@/server/mcp/auth-options";

export const dynamic = "force-dynamic";

const handler = (req: Request) =>
  protectedResourceMetadataHandler(getMcpAuthOptions())(req);

export { handler as GET };
export const OPTIONS = metadataCorsHandler();
