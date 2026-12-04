/**
 * File: packages/shared/test/checkins.test.ts
 * Purpose: Tests for the check-in data the admin screens show: the profile timeline always lists the five kinds in send
 * order with what was recorded for each, the plain-words state of each check-in, the sentiment pill colours, the warning
 * flag on the brokers list (only the latest check-in counts: negative or escalated), and the bot API's report schema.
 *
 * Functions:
 * - record(overrides): a check-in record with sensible defaults.
 */
import { describe, expect, it } from "vitest";
import { botCheckinRequestSchema, botFirstContactRequestSchema } from "../src/api-bot";
import { CHECKIN_SENTIMENT_TONES, checkinNeedsAttention, checkinStatusText, checkinTimeline, latestCheckin, type CheckinRecord } from "../src/checkins";
import { CHECKIN_KINDS } from "../src/constants";

function record(overrides: Partial<CheckinRecord>): CheckinRecord {
  return { kind: "checkin_day3", sentAt: "2026-11-15T14:00:00.000Z", replyText: null, sentiment: null, escalated: false, updatedAt: "2026-11-15T14:00:00.000Z", ...overrides };
}

describe("checkinTimeline", () => {
  it("lists every kind in send order, with the record when there is one", () => {
    const day30 = record({ kind: "checkin_day30", sentAt: "2026-12-01T14:00:00.000Z" });
    const timeline = checkinTimeline([day30]);
    expect(timeline.map((entry) => entry.kind)).toEqual([...CHECKIN_KINDS]);
    expect(timeline.map((entry) => entry.label)).toEqual(["Welcome nudge", "Day 3 check-in", "Day 30 check-in", "Day 60 check-in", "Day 90 check-in"]);
    expect(timeline[2]!.record).toBe(day30);
    expect(timeline.filter((entry) => entry.record === null)).toHaveLength(4);
    expect(timeline[0]!.description).toMatch(/haven't texted the AI/);
  });
});

describe("checkinStatusText", () => {
  it("says whether the check-in was sent, skipped or answered", () => {
    expect(checkinStatusText(null)).toBe("Not sent yet");
    expect(checkinStatusText(record({ sentAt: null }))).toBe("Skipped");
    expect(checkinStatusText(record({}))).toBe("Sent, no reply yet");
    expect(checkinStatusText(record({ replyText: "Going well" }))).toBe("Replied");
  });

  it("colours each sentiment", () => {
    expect(CHECKIN_SENTIMENT_TONES).toEqual({ positive: "success", needs_help: "warning", negative: "danger", unclassified: "neutral" });
  });
});

describe("checkinNeedsAttention", () => {
  it("is false with no check-ins or a calm latest one", () => {
    expect(checkinNeedsAttention([])).toBe(false);
    expect(checkinNeedsAttention([record({ sentiment: "positive" })])).toBe(false);
    expect(checkinNeedsAttention([record({ sentiment: "needs_help" })])).toBe(false);
  });

  it("is true when the latest is negative or escalated", () => {
    expect(checkinNeedsAttention([record({ sentiment: "negative" })])).toBe(true);
    expect(checkinNeedsAttention([record({ sentiment: "positive", escalated: true })])).toBe(true);
  });

  it("only looks at the latest check-in by send time", () => {
    const older = record({ kind: "checkin_day3", sentAt: "2026-11-01T14:00:00.000Z", sentiment: "negative", escalated: true });
    const newer = record({ kind: "checkin_day30", sentAt: "2026-11-28T14:00:00.000Z", sentiment: "positive" });
    expect(latestCheckin([older, newer])).toBe(newer);
    expect(checkinNeedsAttention([newer, older])).toBe(false);
    expect(checkinNeedsAttention([older, record({ ...newer, sentiment: "negative" })])).toBe(true);
  });

  it("uses the last report time for a check-in that was never sent", () => {
    const sent = record({ sentAt: "2026-11-01T14:00:00.000Z", sentiment: "positive" });
    const skipped = record({ kind: "checkin_day60", sentAt: null, escalated: true, updatedAt: "2026-12-02T14:00:00.000Z" });
    expect(latestCheckin([sent, skipped])).toBe(skipped);
  });
});

describe("bot API schemas", () => {
  it("accepts the bot's check-in report and refuses unknown kinds and sentiments", () => {
    expect(botCheckinRequestSchema.parse({ kind: "welcome_nudge", sentAt: "2026-11-10T14:00:00.000Z", replyText: null, sentiment: "unclassified", escalated: false })).toMatchObject({ kind: "welcome_nudge" });
    expect(botCheckinRequestSchema.safeParse({ kind: "checkin_day7" }).success).toBe(false);
    expect(botCheckinRequestSchema.safeParse({ kind: "checkin_day3", sentiment: "angry" }).success).toBe(false);
    expect(botCheckinRequestSchema.safeParse({ kind: "checkin_day3", sentAt: "Nov 10" }).success).toBe(false);
  });

  it("needs an ISO date-time for first contact", () => {
    expect(botFirstContactRequestSchema.safeParse({ at: "2026-11-10T14:00:00.000Z" }).success).toBe(true);
    expect(botFirstContactRequestSchema.safeParse({ at: "2026-11-10T09:00:00-05:00" }).success).toBe(true);
    expect(botFirstContactRequestSchema.safeParse({ at: "yesterday" }).success).toBe(false);
  });
});
