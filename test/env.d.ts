/// <reference types="@cloudflare/vitest-plugin/types" />

declare namespace Cloudflare {
  interface Env {
    TEST_MIGRATIONS: import("cloudflare:test").D1Migration[];
    TEST_CLERK_PRIVATE_KEY: string;
    CLERK_WEBHOOK_SECRET: string;
  }
}
