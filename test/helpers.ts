import { env, exports } from "cloudflare:workers";
import { vi } from "vitest";
import { db } from "@/db";
import { users } from "@/db/schema";

const base64Url = (data: string | ArrayBuffer) => Buffer.from(data as string).toString("base64url");

// How Clerk marks session tokens, so that other tokens can't pass for one.
const SESSION_HEADER = { typ: "JWT", cat: "cl_B7d4PD111AAA" };

export async function signToken(claims: object, header: object = SESSION_HEADER) {
  const algorithm = { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" };
  const der = env.TEST_CLERK_PRIVATE_KEY.replace(/-----[^-]+-----|\s/g, "");
  const key = await crypto.subtle.importKey("pkcs8", Buffer.from(der, "base64"), algorithm, false, [
    "sign",
  ]);
  const now = Math.floor(Date.now() / 1000);
  const unsigned = [
    { alg: "RS256", kid: "test", ...header },
    { iss: "https://clerk.example.com", iat: now - 5, nbf: now - 5, exp: now + 300, ...claims },
  ]
    .map((part) => base64Url(JSON.stringify(part)))
    .join(".");
  const signature = await crypto.subtle.sign(algorithm, key, new TextEncoder().encode(unsigned));
  return `${unsigned}.${base64Url(signature)}`;
}

export const request = (path: string, init?: RequestInit) =>
  exports.default.fetch(new Request(`https://eato.test${path}`, init));

export interface Reply {
  status: number;
  // Every test reads a different shape.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  body: any;
}

let created = 0;

/** A user in the database, and a function that calls the REST API as them. */
export async function signUp(name = "Test") {
  created += 1;
  const clerkId = `user_${created}`;
  const [user] = await db
    .insert(users)
    .values({ clerkId, email: `${clerkId}@example.com`, name })
    .returning();
  const token = await signToken({ sub: clerkId });

  const api = async (method: string, path: string, body?: object): Promise<Reply> => {
    const response = await request(`/api/rest${path}`, {
      method,
      headers: {
        authorization: `Bearer ${token}`,
        "x-api-key": "Test-Key",
        ...(body && { "content-type": "application/json" }),
      },
      body: body && JSON.stringify(body),
    });
    return { status: response.status, body: await response.json() };
  };
  return { ...user, api };
}

export type TestUser = Awaited<ReturnType<typeof signUp>>;

export async function befriend(a: TestUser, b: TestUser) {
  const { body } = await a.api("POST", "/friends/code");
  return b.api("POST", "/friends/accept", { code: body.code });
}

export const today = () => new Date().toISOString().slice(0, 10);

export const food = (overrides: object = {}) => ({
  name: "Rice",
  calories: 200,
  protein: 4,
  carbs: 44,
  fat: 0.5,
  servingSize: 150,
  servingUnit: "g",
  consumedAt: today(),
  ...overrides,
});

/** Answers outgoing requests, and records them. */
export function mockFetch(answer: (url: string, init?: RequestInit) => Response | undefined) {
  return vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const url = input instanceof Request ? input.url : String(input);
    const response = answer(url, init);
    if (!response) throw new Error(`Unexpected request to ${url}`);
    return response;
  });
}
