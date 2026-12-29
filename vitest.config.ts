import { generateKeyPairSync } from "node:crypto";
import { cloudflareTest, readD1Migrations } from "@cloudflare/vitest-plugin";
import { defineConfig, defineProject } from "vitest/config";

// Stands in for Clerk: the tests sign tokens with the private key.
const clerk = generateKeyPairSync("rsa", {
  modulusLength: 2048,
  publicKeyEncoding: { type: "spki", format: "pem" },
  privateKeyEncoding: { type: "pkcs8", format: "pem" },
});
const apns = generateKeyPairSync("ec", {
  namedCurve: "P-256",
  publicKeyEncoding: { type: "spki", format: "pem" },
  privateKeyEncoding: { type: "pkcs8", format: "pem" },
});

const worker = defineProject({
  plugins: [
    cloudflareTest(async () => ({
      wrangler: { configPath: "./wrangler.jsonc" },
      miniflare: {
        bindings: {
          TEST_MIGRATIONS: await readD1Migrations("./migrations"),
          TEST_CLERK_PRIVATE_KEY: clerk.privateKey,
          CLERK_JWT_KEY: clerk.publicKey,
          CLERK_SECRET_KEY: "sk_test_x",
          CLERK_PUBLISHABLE_KEY: `pk_test_${btoa("clerk.example.com$")}`,
          CLERK_WEBHOOK_SECRET: `whsec_${btoa("webhook-secret")}`,
          MOBILE_API_KEY: "Test-Key",
          MCP_RESOURCE_URL: "https://eato.test/mcp",
          FATSECRET_CLIENT_ID: "id",
          FATSECRET_CLIENT_SECRET: "secret",
          OPENAI_API_KEY: "key",
          R2_ACCOUNT_ID: "account",
          R2_ACCESS_KEY_ID: "access",
          R2_SECRET_ACCESS_KEY: "secret",
          R2_BUCKET_NAME: "photos",
          R2_PUBLIC_URL: "https://photos.eato.test",
          APN_KEY_ID: "KEYID",
          APN_TEAM_ID: "TEAMID",
          APN_BUNDLE_ID: "com.eato.app",
          APN_PRIVATE_KEY: apns.privateKey,
        },
      },
    })),
  ],
  resolve: { tsconfigPaths: true },
  test: { name: "worker", include: ["test/**/*.test.ts"], setupFiles: ["./test/setup.ts"] },
});

// The import runs on a computer, not in the Worker.
const scripts = defineProject({
  test: { name: "scripts", include: ["scripts/**/*.test.ts"] },
});

export default defineConfig({ test: { projects: [worker, scripts] } });
