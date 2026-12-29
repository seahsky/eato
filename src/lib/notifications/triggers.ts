import { BADGES } from "@/lib/gamification/badges";
import { sendNotification } from "./sender";

/** Sends a nudge to a friend. Returns whether any device received it. */
export async function sendNudgeNotification(
  toUserId: string,
  fromUserName: string,
  message?: string
): Promise<boolean> {
  const sent = await sendNotification(
    [toUserId],
    {
      title: `Nudge from ${fromUserName}`,
      body: message || "Don't forget to log your meals today!",
      tag: "nudge",
    },
    "receiveNudges"
  );
  return sent > 0;
}

export async function notifyBadgesUnlocked(userId: string, badgeIds: string[]): Promise<void> {
  const badges = badgeIds.flatMap((id) => BADGES[id]?.name ?? []);
  if (badges.length === 0) return;

  await sendNotification([userId], {
    title: `🏆 New Badge${badges.length > 1 ? "s" : ""} Unlocked!`,
    body: badges.join(", "),
    tag: "badge-unlocked",
    data: { type: "badge_unlocked", badges },
  });
}
