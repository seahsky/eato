import { and, eq, getTableColumns, inArray, or, isNull } from "drizzle-orm";
import { db } from "@/db";
import { notificationSettings, pushSubscriptions } from "@/db/schema";
import { sendToDevice } from "./apns";
import type { NotificationPayload } from "./types";

type Setting =
  | "friendFoodLogged"
  | "friendGoalReached"
  | "friendAdded"
  | "receiveNudges"
  | "circleMealMomentEnabled"
  | "circleAdhocCallsEnabled";

/**
 * Sends a push to every device of the given users and returns how many were
 * delivered. With `setting`, skips users who turned that kind off. Users without a
 * settings row have everything on.
 */
export async function sendNotification(
  userIds: string[],
  payload: NotificationPayload,
  setting?: Setting
): Promise<number> {
  if (userIds.length === 0) return 0;

  const devices = await db
    .select(getTableColumns(pushSubscriptions))
    .from(pushSubscriptions)
    .leftJoin(notificationSettings, eq(notificationSettings.userId, pushSubscriptions.userId))
    .where(
      and(
        inArray(pushSubscriptions.userId, userIds),
        setting &&
          or(isNull(notificationSettings.id), eq(notificationSettings[setting], true))
      )
    );

  const delivered = await Promise.all(
    devices.map(async (device) => {
      try {
        const result = await sendToDevice(device.apnToken, payload);
        if (!result || result.success) return !!result;
        console.error(`Push to device ${device.id} failed: ${result.error}`);
        if (result.tokenIsDead) {
          await db.delete(pushSubscriptions).where(eq(pushSubscriptions.id, device.id));
        }
      } catch (error) {
        console.error(`Push to device ${device.id} failed:`, error);
      }
      return false;
    })
  );
  return delivered.filter(Boolean).length;
}
