import { AwsClient } from "aws4fetch";

const PRESIGN_TTL_SECONDS = 5 * 60;

export interface PresignedPhotoUpload {
  uploadUrl: string;
  publicUrl: string;
  key: string;
}

/** Public base URL of the photo bucket, or null when photo storage is not set up. */
function publicBaseUrl(): string | null {
  const url = process.env.R2_PUBLIC_URL;
  // The slash stops "https://cdn.eato.app" from matching "https://cdn.eato.app.evil.com".
  return url ? url.replace(/\/+$/, "") + "/" : null;
}

/** Whether a client-supplied URL points at our bucket. Rejects everything when R2 is not set up. */
export function isOwnPhotoUrl(url: string): boolean {
  const base = publicBaseUrl();
  return base !== null && url.startsWith(base);
}

export async function presignFoodPhotoUpload(
  userId: string,
  contentType: string
): Promise<PresignedPhotoUpload> {
  const { R2_ACCOUNT_ID, R2_ACCESS_KEY_ID, R2_SECRET_ACCESS_KEY, R2_BUCKET_NAME } = process.env;
  const base = publicBaseUrl();
  if (!R2_ACCOUNT_ID || !R2_ACCESS_KEY_ID || !R2_SECRET_ACCESS_KEY || !R2_BUCKET_NAME || !base) {
    throw new Error("Photo storage is not configured. Set the R2_* variables.");
  }

  const key = `food-photos/${userId}/${crypto.randomUUID()}.${contentType === "image/png" ? "png" : "jpg"}`;
  const url = new URL(`https://${R2_ACCOUNT_ID}.r2.cloudflarestorage.com/${R2_BUCKET_NAME}/${key}`);
  url.searchParams.set("X-Amz-Expires", String(PRESIGN_TTL_SECONDS));

  const signed = await new AwsClient({
    accessKeyId: R2_ACCESS_KEY_ID,
    secretAccessKey: R2_SECRET_ACCESS_KEY,
    service: "s3",
    region: "auto",
  }).sign(url, { method: "PUT", aws: { signQuery: true } });

  return { uploadUrl: signed.url, publicUrl: base + key, key };
}
