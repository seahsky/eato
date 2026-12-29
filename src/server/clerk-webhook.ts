import type { UserJSON } from "@clerk/backend";
import { verifyWebhook, type WebhookEvent } from "@clerk/backend/webhooks";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { users } from "@/db/schema";

async function saveUser(user: UserJSON) {
  const email = user.email_addresses.find((e) => e.id === user.primary_email_address_id);
  const values = {
    email: email?.email_address ?? "",
    name: [user.first_name, user.last_name].filter(Boolean).join(" ") || null,
  };
  await db
    .insert(users)
    .values({ clerkId: user.id, ...values })
    .onConflictDoUpdate({ target: users.clerkId, set: { ...values, updatedAt: new Date() } });
}

/** Keeps the user table in step with Clerk. Clerk retries when this fails. */
export async function handleClerkWebhook(req: Request): Promise<Response> {
  const signingSecret = process.env.CLERK_WEBHOOK_SECRET;
  if (!signingSecret) throw new Error("Set CLERK_WEBHOOK_SECRET to receive Clerk webhooks.");

  let event: WebhookEvent;
  try {
    event = await verifyWebhook(req, { signingSecret });
  } catch (error) {
    console.error("Webhook verification failed:", error);
    return new Response("Invalid signature", { status: 400 });
  }

  switch (event.type) {
    // An update can arrive before its creation, so both create the row if it is missing.
    case "user.created":
    case "user.updated":
      await saveUser(event.data);
      break;
    case "user.deleted":
      if (event.data.id) await db.delete(users).where(eq(users.clerkId, event.data.id));
      break;
  }
  return new Response("OK");
}
