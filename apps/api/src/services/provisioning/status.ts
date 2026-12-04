/**
 * File: apps/api/src/services/provisioning/status.ts
 * Purpose: Works out what the Accounts panel (3c) and the brokers table icons (3b) show for each system: Not configured,
 * Not set up, Pending, Created, Failed or Suspended, from the broker's stored account id and their latest provisioning
 * task for that system. For the AI bot the "account id" is the phone the portal put on the roster (shown as +digits).
 *
 * Functions:
 * - deriveAccountStatus(input): the status for one system from configured, the stored id and the latest task (a finished GHL suspend is manual_action, because the portal never deletes GHL users).
 * - latestTasks(db, brokerIds): the newest provisioning task per broker and system, keyed "brokerId:system".
 * - accountIdFor(system, broker): the stored Google id, GHL id or roster phone (+digits) of the broker for one system.
 * - loadAccountViews(db, integrations, broker): the Accounts panel rows (status, id, email, plain-words error, Retry / Link availability; never Link for the AI bot).
 * - loadAccountSummaries(db, integrations, brokers): { google, ghl, ai_roster } status per broker id for the brokers table.
 */
import { provisioningTasks, type DbOrTx } from "@bp/db";
import {
  ACCOUNT_STATUS_LABELS,
  PROVISIONING_SYSTEM_LABELS,
  PROVISIONING_SYSTEMS,
  type AccountStatus,
  type AccountSystemView,
  type ProvisioningSystem,
} from "@bp/shared";
import { desc, inArray } from "drizzle-orm";
import { isConfigured, type Integrations } from "./integrations";

type TaskRow = typeof provisioningTasks.$inferSelect;

type AccountBroker = { id: string; corporateEmail: string | null; googleUserId: string | null; ghlUserId: string | null; aiRosterPhone: string | null };

function accountIdFor(system: ProvisioningSystem, broker: AccountBroker): string | null {
  if (system === "google") return broker.googleUserId;
  if (system === "ghl") return broker.ghlUserId;
  return broker.aiRosterPhone ? `+${broker.aiRosterPhone}` : null;
}

export function deriveAccountStatus(input: { system: ProvisioningSystem; configured: boolean; accountId: string | null; latest: Pick<TaskRow, "action" | "status"> | null }): AccountStatus {
  const { latest } = input;
  if (latest && (latest.status === "pending" || latest.status === "running")) return input.configured ? "pending" : "not_configured";
  if (latest?.status === "failed") return "failed";
  if (input.accountId && latest?.status === "done" && latest.action === "suspend") return input.system === "ghl" ? "manual_action" : "suspended";
  if (input.accountId) return "created";
  return input.configured ? "not_set_up" : "not_configured";
}

export async function latestTasks(db: DbOrTx, brokerIds: string[]): Promise<Map<string, TaskRow>> {
  const latest = new Map<string, TaskRow>();
  if (brokerIds.length === 0) return latest;
  const rows = await db.select().from(provisioningTasks).where(inArray(provisioningTasks.brokerId, brokerIds)).orderBy(desc(provisioningTasks.createdAt));
  for (const row of rows) {
    const key = `${row.brokerId}:${row.system}`;
    if (!latest.has(key)) latest.set(key, row);
  }
  return latest;
}

export async function loadAccountViews(db: DbOrTx, integrations: Integrations, broker: AccountBroker): Promise<AccountSystemView[]> {
  const latest = await latestTasks(db, [broker.id]);
  return PROVISIONING_SYSTEMS.map((system: ProvisioningSystem) => {
    const configured = isConfigured(integrations, system);
    const accountId = accountIdFor(system, broker);
    const task = latest.get(`${broker.id}:${system}`) ?? null;
    const status = deriveAccountStatus({ system, configured, accountId, latest: task });
    return {
      system,
      label: PROVISIONING_SYSTEM_LABELS[system],
      status,
      statusLabel: ACCOUNT_STATUS_LABELS[status],
      accountId,
      email: accountId && system !== "ai_roster" ? broker.corporateEmail : null,
      error: status === "failed" || status === "pending" ? (task?.lastError ?? null) : null,
      lastTask: task
        ? {
            action: task.action,
            status: task.status,
            attempts: task.attempts,
            updatedAt: task.updatedAt.toISOString(),
            nextAttemptAt: task.status === "pending" ? task.nextAttemptAt.toISOString() : null,
          }
        : null,
      canRetry: configured && (status === "failed" || status === "not_set_up"),
      canLink: system !== "ai_roster" && configured && status !== "pending" && Boolean(broker.corporateEmail),
    };
  });
}

export async function loadAccountSummaries(db: DbOrTx, integrations: Integrations, brokers: AccountBroker[]) {
  const latest = await latestTasks(db, brokers.map((broker) => broker.id));
  const summaries = new Map<string, Record<ProvisioningSystem, AccountStatus>>();
  for (const broker of brokers) {
    const statuses = PROVISIONING_SYSTEMS.map((system) => [
      system,
      deriveAccountStatus({ system, configured: isConfigured(integrations, system), accountId: accountIdFor(system, broker), latest: latest.get(`${broker.id}:${system}`) ?? null }),
    ]);
    summaries.set(broker.id, Object.fromEntries(statuses) as Record<ProvisioningSystem, AccountStatus>);
  }
  return summaries;
}
