/**
 * File: apps/api/src/services/checkins.ts
 * Purpose: Stores and reads the check-ins the 365 Yachts AI reports for each broker (broker_checkins): the welcome nudge
 * and the day 3, 30, 60 and 90 check-ins, one row per broker and kind. A report updates the row in place: fields it
 * leaves out or sends as null keep what was there, and escalated stays true once any report said so (the bot's outbox can
 * deliver an older report after a newer one). Admin only: nothing here is returned on broker-facing routes.
 *
 * Functions:
 * - toCheckinRecord(row): a broker_checkins row in the API's shape (ISO times).
 * - loadCheckins(db, brokerId): one broker's check-ins in send order.
 * - loadCheckinAlerts(db): the ids of brokers whose latest check-in was negative or escalated (the warning icon on the brokers list).
 * - recordCheckin(tx, input): upserts one check-in report, writes audit_log "checkin.recorded" and returns the stored record.
 */
import { brokerCheckins, type DbOrTx } from "@bp/db";
import { CHECKIN_KINDS, checkinNeedsAttention, type BotCheckinRequest, type CheckinRecord } from "@bp/shared";
import { asc, eq, sql } from "drizzle-orm";
import { writeAudit } from "./audit";

type CheckinRow = typeof brokerCheckins.$inferSelect;

export function toCheckinRecord(row: CheckinRow): CheckinRecord {
  return {
    kind: row.kind,
    sentAt: row.sentAt ? row.sentAt.toISOString() : null,
    replyText: row.replyText,
    sentiment: row.sentiment,
    escalated: row.escalated,
    updatedAt: row.updatedAt.toISOString(),
  };
}

export async function loadCheckins(db: DbOrTx, brokerId: string): Promise<CheckinRecord[]> {
  const rows = await db.select().from(brokerCheckins).where(eq(brokerCheckins.brokerId, brokerId)).orderBy(asc(brokerCheckins.createdAt));
  return rows.map(toCheckinRecord).sort((a, b) => CHECKIN_KINDS.indexOf(a.kind) - CHECKIN_KINDS.indexOf(b.kind));
}

export async function loadCheckinAlerts(db: DbOrTx): Promise<Set<string>> {
  const rows = await db.select().from(brokerCheckins);
  const byBroker = new Map<string, CheckinRecord[]>();
  for (const row of rows) byBroker.set(row.brokerId, [...(byBroker.get(row.brokerId) ?? []), toCheckinRecord(row)]);
  return new Set([...byBroker].filter(([, records]) => checkinNeedsAttention(records)).map(([brokerId]) => brokerId));
}

export async function recordCheckin(tx: DbOrTx, input: { brokerId: string; report: BotCheckinRequest; now: Date }): Promise<CheckinRecord> {
  const { report } = input;
  const values = {
    brokerId: input.brokerId,
    kind: report.kind,
    sentAt: report.sentAt ? new Date(report.sentAt) : null,
    replyText: report.replyText?.trim() || null,
    sentiment: report.sentiment ?? null,
    escalated: report.escalated ?? false,
    updatedAt: input.now,
  };
  const [row] = await tx
    .insert(brokerCheckins)
    .values(values)
    .onConflictDoUpdate({
      target: [brokerCheckins.brokerId, brokerCheckins.kind],
      set: {
        sentAt: sql`coalesce(excluded.sent_at, ${brokerCheckins.sentAt})`,
        replyText: sql`coalesce(excluded.reply_text, ${brokerCheckins.replyText})`,
        sentiment: sql`coalesce(excluded.sentiment, ${brokerCheckins.sentiment})`,
        escalated: sql`${brokerCheckins.escalated} or excluded.escalated`,
        updatedAt: input.now,
      },
    })
    .returning();
  const record = toCheckinRecord(row!);
  await writeAudit(tx, { actorUserId: null, action: "checkin.recorded", entityType: "broker", entityId: input.brokerId, after: record });
  return record;
}
