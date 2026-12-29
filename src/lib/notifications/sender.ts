import { prisma } from "@/lib/prisma";
import { sendAPNsNotification } from "./apn-push";
import type { NotificationPayload, SendResult } from "./types";

/**
 * Send a notification to all of a user's devices. Triggers call this rather
 * than the APNs sender so the delivery channel can change in one place.
 */
export async function sendNotificationToUser(
  userId: string,
  payload: NotificationPayload
): Promise<SendResult> {
  return sendAPNsNotification(userId, payload);
}

/**
 * Check if user has any registered iOS device. The platform filter skips
 * rows the retired web client left behind.
 */
export async function userHasAnySubscription(userId: string): Promise<boolean> {
  const count = await prisma.pushSubscription.count({
    where: { userId, platform: "ios" },
  });
  return count > 0;
}

/**
 * Check if user has notifications enabled for a specific type
 */
export async function isNotificationEnabled(
  userId: string,
  settingKey:
    | "friendFoodLogged"
    | "friendGoalReached"
    | "friendAdded"
    | "receiveNudges"
): Promise<boolean> {
  const settings = await prisma.notificationSettings.findUnique({
    where: { userId },
  });

  // If no settings exist, use defaults (all enabled)
  if (!settings) {
    return true;
  }

  return settings[settingKey];
}
