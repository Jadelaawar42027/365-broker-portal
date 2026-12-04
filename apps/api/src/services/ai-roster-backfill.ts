/**
 * File: apps/api/src/services/ai-roster-backfill.ts
 * Purpose: Brings the 365 Yachts AI roster in line with every broker already in the portal, through the provisioning
 * queue: "add" (a create task) for every broker who isn't inactive and has a personal phone, and "suspend" for every
 * inactive broker with a phone. It is idempotent: a broker whose roster entry already matches (the stored roster phone is
 * their current phone and the last roster task was a finished add or unsuspend, or a finished suspend for an inactive
 * broker) is skipped, and an open task is never queued twice. The api's provisioning worker then makes the calls.
 *
 * Functions:
 * - planRosterBackfill(db): what the backfill would queue and what it skips, with a reason, one entry per broker.
 * - rosterSyncedAlready(broker, latest): why a broker needs nothing (a plain-words reason), or null when a task is needed.
 * - applyRosterBackfill(db, plan, now): queues the planned tasks; returns how many were added and how many were already open.
 */
import { brokers, users, type Database, type provisioningTasks } from "@bp/db";
import { asc, eq } from "drizzle-orm";
import { rosterPhone } from "./ai-roster";
import { latestTasks } from "./provisioning/status";
import { enqueueTask } from "./provisioning/tasks";

type LatestTask = typeof provisioningTasks.$inferSelect;
type BackfillBroker = { brokerId: string; name: string; status: string; phone: string | null; aiRosterPhone: string | null };

export type RosterBackfillEntry = { brokerId: string; name: string; status: string; action: "create" | "suspend" | null; reason: string };
export type RosterBackfillPlan = { entries: RosterBackfillEntry[]; toQueue: RosterBackfillEntry[] };

function rosterSyncedAlready(broker: BackfillBroker, latest: LatestTask | null): string | null {
  if (latest && (latest.status === "pending" || latest.status === "running") && ((broker.status === "inactive") === (latest.action === "suspend"))) {
    return "already queued";
  }
  if (latest?.status !== "done") return null;
  if (broker.status === "inactive") return latest.action === "suspend" ? "already deactivated on the roster" : null;
  const current = broker.phone ? rosterPhone(broker.phone) : null;
  const added = latest.action === "create" || latest.action === "unsuspend";
  return added && current && broker.aiRosterPhone === current ? "already on the roster" : null;
}

export async function planRosterBackfill(db: Database): Promise<RosterBackfillPlan> {
  const rows: BackfillBroker[] = await db
    .select({ brokerId: brokers.id, name: users.name, status: brokers.status, phone: users.phone, aiRosterPhone: brokers.aiRosterPhone })
    .from(brokers)
    .innerJoin(users, eq(users.id, brokers.userId))
    .orderBy(asc(users.name));
  const latest = await latestTasks(db, rows.map((row) => row.brokerId));
  const entries = rows.map((broker): RosterBackfillEntry => {
    const base = { brokerId: broker.brokerId, name: broker.name, status: broker.status };
    if (!broker.phone && !broker.aiRosterPhone) return { ...base, action: null, reason: "no personal phone" };
    if (broker.status !== "inactive" && !broker.phone) return { ...base, action: null, reason: "no personal phone" };
    const synced = rosterSyncedAlready(broker, latest.get(`${broker.brokerId}:ai_roster`) ?? null);
    if (synced) return { ...base, action: null, reason: synced };
    return broker.status === "inactive" ? { ...base, action: "suspend", reason: "deactivate on the roster" } : { ...base, action: "create", reason: "add to the roster" };
  });
  return { entries, toQueue: entries.filter((entry) => entry.action !== null) };
}

export async function applyRosterBackfill(db: Database, plan: RosterBackfillPlan, now: Date): Promise<{ queued: number; alreadyOpen: number }> {
  let queued = 0;
  let alreadyOpen = 0;
  for (const entry of plan.toQueue) {
    const added = await db.transaction((tx) => enqueueTask(tx, { brokerId: entry.brokerId, system: "ai_roster", action: entry.action!, createdBy: null, now }));
    if (added) queued += 1;
    else alreadyOpen += 1;
  }
  return { queued, alreadyOpen };
}
