// Variables and secrets that `wrangler types` can't see, because they are set in the
// Cloudflare dashboard. .dev.vars.example describes each one.
declare namespace NodeJS {
  interface ProcessEnv {
    CLERK_PUBLISHABLE_KEY?: string;
    CLERK_SECRET_KEY?: string;
    CLERK_JWT_KEY?: string;
    CLERK_WEBHOOK_SECRET?: string;
    MOBILE_API_KEY?: string;
    MCP_RESOURCE_URL?: string;
    FATSECRET_CLIENT_ID?: string;
    FATSECRET_CLIENT_SECRET?: string;
    FATSECRET_SCOPE?: string;
    GOOGLE_TRANSLATE_API_KEY?: string;
    OPENAI_API_KEY?: string;
    R2_ACCOUNT_ID?: string;
    R2_ACCESS_KEY_ID?: string;
    R2_SECRET_ACCESS_KEY?: string;
    R2_BUCKET_NAME?: string;
    R2_PUBLIC_URL?: string;
    APN_KEY_ID?: string;
    APN_TEAM_ID?: string;
    APN_BUNDLE_ID?: string;
    APN_PRIVATE_KEY?: string;
  }
}
