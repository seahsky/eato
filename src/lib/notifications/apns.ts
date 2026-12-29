import { getServiceToken } from "@/server/services/service-token";
import type { NotificationPayload } from "./types";

// Development builds get sandbox tokens, which production rejects as BadDeviceToken.
const HOSTS = ["https://api.push.apple.com", "https://api.sandbox.push.apple.com"];

// Apple accepts a token for up to 60 minutes and throttles refreshes under 20 minutes.
const TOKEN_TTL_MS = 50 * 60 * 1000;

export interface ApnsResult {
  success: boolean;
  /** Apple says this device token will never work again. */
  tokenIsDead: boolean;
  error?: string;
}

const base64Url = (data: string | ArrayBuffer) =>
  Buffer.from(data as string).toString("base64url");

async function createProviderToken(keyId: string, teamId: string, privateKey: string) {
  const der = privateKey.replace(/\\n/g, "\n").replace(/-----[^-]+-----|\s/g, "");
  const algorithm = { name: "ECDSA", namedCurve: "P-256", hash: "SHA-256" };
  const key = await crypto.subtle.importKey("pkcs8", Buffer.from(der, "base64"), algorithm, false, [
    "sign",
  ]);
  const now = Date.now();
  const unsigned = [
    { alg: "ES256", kid: keyId },
    { iss: teamId, iat: Math.floor(now / 1000) },
  ]
    .map((part) => base64Url(JSON.stringify(part)))
    .join(".");
  const signature = await crypto.subtle.sign(algorithm, key, new TextEncoder().encode(unsigned));
  return { token: `${unsigned}.${base64Url(signature)}`, expiresAt: new Date(now + TOKEN_TTL_MS) };
}

/** Sends one push. Returns null when APNs is not configured. */
export async function sendToDevice(
  deviceToken: string,
  { title, body, tag, url, data }: NotificationPayload
): Promise<ApnsResult | null> {
  const { APN_KEY_ID, APN_TEAM_ID, APN_BUNDLE_ID, APN_PRIVATE_KEY } = process.env;
  if (!APN_KEY_ID || !APN_TEAM_ID || !APN_BUNDLE_ID || !APN_PRIVATE_KEY) return null;

  const providerToken = await getServiceToken("apns", () =>
    createProviderToken(APN_KEY_ID, APN_TEAM_ID, APN_PRIVATE_KEY)
  );

  let error = "unknown";
  for (const host of HOSTS) {
    const response = await fetch(`${host}/3/device/${deviceToken}`, {
      method: "POST",
      headers: {
        authorization: `bearer ${providerToken}`,
        "apns-topic": APN_BUNDLE_ID,
        "apns-push-type": "alert",
      },
      body: JSON.stringify({ aps: { alert: { title, body }, sound: "default" }, tag, url, ...data }),
    });
    if (response.ok) return { success: true, tokenIsDead: false };

    const { reason } = (await response.json().catch(() => ({}))) as { reason?: string };
    error = reason ?? `HTTP ${response.status}`;
    if (response.status === 410) return { success: false, tokenIsDead: true, error };
    if (reason !== "BadDeviceToken") return { success: false, tokenIsDead: false, error };
  }
  return { success: false, tokenIsDead: true, error };
}
