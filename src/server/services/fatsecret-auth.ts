import { getServiceToken } from "./service-token";

const TOKEN_ENDPOINT = "https://oauth.fatsecret.com/connect/token";

/** Access token for the FatSecret Platform API (OAuth 2.0, valid for 24 hours). */
export function getAccessToken(): Promise<string> {
  return getServiceToken("fatsecret", requestToken);
}

async function requestToken() {
  const clientId = process.env.FATSECRET_CLIENT_ID;
  const clientSecret = process.env.FATSECRET_CLIENT_SECRET;
  if (!clientId || !clientSecret) {
    throw new Error(
      "FatSecret credentials not configured. Set FATSECRET_CLIENT_ID and FATSECRET_CLIENT_SECRET."
    );
  }

  const response = await fetch(TOKEN_ENDPOINT, {
    method: "POST",
    headers: {
      Authorization: `Basic ${btoa(`${clientId}:${clientSecret}`)}`,
      "Content-Type": "application/x-www-form-urlencoded",
    },
    body: new URLSearchParams({
      grant_type: "client_credentials",
      // Premier users can set FATSECRET_SCOPE="basic barcode".
      scope: process.env.FATSECRET_SCOPE || "basic",
    }).toString(),
  });
  if (!response.ok) {
    console.error("[FatSecret Auth] Token error:", response.status, await response.text());
    throw new Error(`Failed to get FatSecret access token: ${response.status}`);
  }

  const data = (await response.json()) as { access_token: string; expires_in: number };
  return {
    token: data.access_token,
    expiresAt: new Date(Date.now() + data.expires_in * 1000),
  };
}
