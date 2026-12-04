/**
 * File: packages/shared/src/checkins.ts
 * Purpose: The 365 Yachts AI's broker check-ins as the portal shows them: the welcome nudge (3 days after a broker is
 * added, only while they have never texted the AI) and the day 3, 30, 60 and 90 check-ins the AI texts each broker,
 * with the reply it got, the sentiment it read from the reply and whether it escalated to leadership. Pure helpers for
 * the broker profile timeline and the warning icon on the brokers list.
 *
 * Functions:
 * - checkinTimeline(records): one entry per check-in kind in send order, with what was recorded for it (or nothing yet).
 * - checkinMoment(record): the time a check-in counts as happening (sent, else last reported), in milliseconds.
 * - latestCheckin(records): the most recent check-in that was reported, or null.
 * - checkinNeedsAttention(records): true when the latest check-in's reply was negative or it was escalated.
 * - checkinStatusText(record): the plain-words state of one check-in on the timeline ("Not sent yet", "Skipped", "Sent, no reply yet", "Replied").
 */
import { z } from "zod";
import { CHECKIN_KINDS, CHECKIN_SENTIMENTS, type CheckinKind, type CheckinSentiment } from "./constants";

export const CHECKIN_KIND_LABELS: Record<CheckinKind, string> = {
  welcome_nudge: "Welcome nudge",
  checkin_day3: "Day 3 check-in",
  checkin_day30: "Day 30 check-in",
  checkin_day60: "Day 60 check-in",
  checkin_day90: "Day 90 check-in",
};

export const CHECKIN_KIND_DESCRIPTIONS: Record<CheckinKind, string> = {
  welcome_nudge: "Sent 3 days after they were added, only if they haven't texted the AI yet.",
  checkin_day3: "Sent 3 days after their first message to the AI.",
  checkin_day30: "Sent 30 days after they were added.",
  checkin_day60: "Sent 60 days after they were added.",
  checkin_day90: "Sent 90 days after they were added.",
};

export const CHECKIN_SENTIMENT_LABELS: Record<CheckinSentiment, string> = {
  positive: "Positive",
  needs_help: "Needs help",
  negative: "Negative",
  unclassified: "Not classified",
};

export const CHECKIN_SENTIMENT_TONES: Record<CheckinSentiment, "success" | "warning" | "danger" | "neutral"> = {
  positive: "success",
  needs_help: "warning",
  negative: "danger",
  unclassified: "neutral",
};

export const checkinRecordSchema = z.object({
  kind: z.enum(CHECKIN_KINDS),
  sentAt: z.string().nullable(),
  replyText: z.string().nullable(),
  sentiment: z.enum(CHECKIN_SENTIMENTS).nullable(),
  escalated: z.boolean(),
  updatedAt: z.string(),
});
export type CheckinRecord = z.infer<typeof checkinRecordSchema>;

export type CheckinTimelineEntry = {
  kind: CheckinKind;
  label: string;
  description: string;
  record: CheckinRecord | null;
};

export function checkinTimeline(records: CheckinRecord[]): CheckinTimelineEntry[] {
  return CHECKIN_KINDS.map((kind) => ({
    kind,
    label: CHECKIN_KIND_LABELS[kind],
    description: CHECKIN_KIND_DESCRIPTIONS[kind],
    record: records.find((record) => record.kind === kind) ?? null,
  }));
}

function checkinMoment(record: CheckinRecord): number {
  return new Date(record.sentAt ?? record.updatedAt).getTime();
}

export function latestCheckin(records: CheckinRecord[]): CheckinRecord | null {
  return records.reduce<CheckinRecord | null>((latest, record) => (!latest || checkinMoment(record) > checkinMoment(latest) ? record : latest), null);
}

export function checkinNeedsAttention(records: CheckinRecord[]): boolean {
  const latest = latestCheckin(records);
  return Boolean(latest && (latest.escalated || latest.sentiment === "negative"));
}

export function checkinStatusText(record: CheckinRecord | null): string {
  if (!record) return "Not sent yet";
  if (!record.sentAt) return "Skipped";
  return record.replyText ? "Replied" : "Sent, no reply yet";
}
