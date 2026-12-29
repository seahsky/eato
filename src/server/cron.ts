import { and, eq, gte } from "drizzle-orm";
import { db } from "@/db";
import { circles, circleSchedules, mealMoments } from "@/db/schema";
import { fireMealMoment } from "./services/circles";
import { cleanupExpiredCache } from "./services/search-cache";
import { cleanupExpiredTranslations } from "./services/translation-cache";

const MINUTE_MS = 60 * 1000;
const DAY_MINUTES = 24 * 60;
// Cloudflare can start a run late or skip one, so a moment may still fire this long after its time.
const MAX_MINUTES_LATE = 10;
const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

export interface Schedule {
  localTime: string;
  daysOfWeek: number;
  createdAt: Date;
}

export function localClock(timezone: string, at: Date) {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: timezone,
    weekday: "short",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(at);
  const get = (type: string) => parts.find((part) => part.type === type)?.value ?? "";
  return {
    weekday: WEEKDAYS.indexOf(get("weekday")),
    minutes: Number(get("hour")) * 60 + Number(get("minute")),
  };
}

/** Whether a schedule's time came up within the last few minutes. */
export function isDue(schedule: Schedule, clock: ReturnType<typeof localClock>, now: Date) {
  const [hours, minutes] = schedule.localTime.split(":").map(Number);
  const scheduled = hours * 60 + minutes;
  const minutesLate = (clock.minutes - scheduled + DAY_MINUTES) % DAY_MINUTES;
  if (minutesLate >= MAX_MINUTES_LATE) return false;

  // Just after midnight, a schedule from 23:5x belongs to the day before.
  const weekday = scheduled > clock.minutes ? (clock.weekday + 6) % 7 : clock.weekday;
  if ((schedule.daysOfWeek & (1 << weekday)) === 0) return false;

  // Saving a schedule for a time that has just passed must not fire it.
  const dueAt = Math.floor(now.getTime() / MINUTE_MS - minutesLate) * MINUTE_MS;
  return schedule.createdAt.getTime() <= dueAt;
}

async function fireDueMoments(now: Date) {
  const schedules = await db
    .select({
      id: circleSchedules.id,
      circleId: circleSchedules.circleId,
      label: circleSchedules.label,
      localTime: circleSchedules.localTime,
      daysOfWeek: circleSchedules.daysOfWeek,
      createdAt: circleSchedules.createdAt,
      timezone: circles.timezone,
    })
    .from(circleSchedules)
    .innerJoin(circles, eq(circles.id, circleSchedules.circleId))
    .where(eq(circleSchedules.enabled, true));

  const clocks = new Map<string, ReturnType<typeof localClock>>();
  for (const schedule of schedules) {
    try {
      const clock = clocks.get(schedule.timezone) ?? localClock(schedule.timezone, now);
      clocks.set(schedule.timezone, clock);
      if (!isDue(schedule, clock, now)) continue;

      const alreadyFired = and(
        eq(mealMoments.scheduleId, schedule.id),
        gte(mealMoments.firedAt, new Date(now.getTime() - 12 * 60 * MINUTE_MS))
      );
      if ((await db.$count(mealMoments, alreadyFired)) > 0) continue;

      await fireMealMoment({
        circleId: schedule.circleId,
        kind: "SCHEDULED",
        label: schedule.label,
        scheduleId: schedule.id,
      });
    } catch (error) {
      console.error(`Schedule ${schedule.id} failed:`, error);
    }
  }
}

export async function runCron(now: Date): Promise<void> {
  await fireDueMoments(now);
  if (now.getUTCHours() === 3 && now.getUTCMinutes() === 0) {
    await Promise.all([cleanupExpiredCache(), cleanupExpiredTranslations()]);
  }
}
