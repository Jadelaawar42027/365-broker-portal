/**
 * File: apps/api/src/services/provisioning/handlers.ts
 * Purpose: What each provisioning task does, per system and action. Every create looks the user up by email first, so
 * a retry never makes a duplicate: Google users are tagged with the broker's id (externalIds), and the address is saved
 * on the broker before Google is asked to create it. Google suspends and unsuspends. GoHighLevel has no deactivate
 * endpoint and the portal never deletes a GHL user, so suspending leaves the GHL user untouched and audits that it must
 * be handled manually in GHL; unsuspending finds the same user again by email (and only creates one if it was removed). Once the Google account
 * exists, the corporate email becomes the broker's portal login. Every change writes audit_log; passwords are generated
 * here, sent to the provider and forgotten, except that new Google users get GOOGLE_STARTING_PASSWORD when it is set
 * (the audit row then says startingPassword: true, never the password). In dry-run mode linking an address nobody
 * holds pretends it was found. The AI bot roster is keyed by the broker's personal phone (digits only); brokers.ai_roster_phone
 * records the number the portal last put on the roster, so after a phone change the next add or unsuspend deactivates the
 * old number and adds the new one (the bot can't change an entry's phone). Suspend and remove only deactivate (the bot
 * never deletes); unsuspend restores the entry with PATCH active: true, or adds it when the bot has none.
 *
 * Functions:
 * - DeferTask.constructor(message): signals that a task must wait for another one (it doesn't count as an attempt).
 * - loadTaskBroker(db, brokerId): the broker with their user's id, name, login email and personal phone; throws if gone.
 * - isUniqueViolation(error): true for a Postgres unique-constraint error (also when wrapped by Drizzle).
 * - addressInUseByOther(db, address, broker): true when another portal user or broker already holds the address.
 * - useAsLoginEmail(db, broker, email): makes the corporate email the broker's login when no one else uses it; audits the change.
 * - saveGoogleAccount(db, broker, user, action, extra): stores the Google user id (and address), switches the login email and audits.
 * - googleCreate(context, broker): finds or creates the broker's Workspace user (firstname, then firstname.lastname on a clash, then firstname.lastname2, 3, ...), with the starting password when one is set.
 * - googleLink(context, broker): stores the id of the existing Workspace user at the broker's corporate email (a pretend one in dry-run).
 * - googleSetSuspended(context, broker, suspended): suspends or unsuspends the broker's Workspace user.
 * - ghlEmail(context, broker): the address to use in GHL, or defers / fails when there is none yet.
 * - saveGhlAccount(db, broker, userId, action): stores the GHL user id and audits.
 * - ghlCreate(context, broker): finds or creates the broker's GHL user in the location.
 * - ghlLink(context, broker): stores the id of the existing GHL user with the broker's corporate email (a pretend one in dry-run).
 * - ghlSuspend(context, broker): never calls GHL (no deactivate endpoint, and GHL users are never deleted); audits that the GHL account must be handled manually.
 * - rosterEmail(broker): the email to give the roster: the 365 email, else the real login email, else null.
 * - rosterEntry(context, broker, phone): the roster POST body for the broker: phone, name, email, addedAt (their joining date) and portalBrokerId.
 * - currentRosterPhone(broker): the broker's personal phone as the roster id; fails (no retry) when they have none.
 * - saveRosterPhone(db, broker, phone, action, extra): stores the phone now on the roster (or null) and audits provisioning.ai_roster.<action>.
 * - retireOldRosterPhone(context, broker, phone): deactivates the number previously put on the roster when it differs from phone; returns the old number or null.
 * - rosterAdd(context, broker): adds the broker to the roster (already active counts as done), after retiring an old number; skipped while inactive.
 * - rosterSuspend(context, broker): deactivates every number the broker may have on the roster (the stored one and the current one).
 * - rosterUnsuspend(context, broker): restores the broker's entry (PATCH active: true), adding it when the bot has none; skipped while inactive.
 * - rosterRemove(context, task, broker): deactivates the task's phone (or the broker's) for a deleted broker; the audit row of a deleted broker keeps no phone.
 * - runRosterTask(context, task): loads the broker (none for a removal after deletion) and dispatches an AI roster task.
 * - runTaskAction(context, task): dispatches a claimed task to the handler for its system and action.
 */
import { brokers, provisioningTasks, users, type Database, type DbOrTx } from "@bp/db";
import {
  corporateAddressCandidate,
  corporateLocalPart,
  generateTemporaryPassword,
  splitPersonName,
  visibleEmail,
  type ProvisioningAction,
  type ProvisioningSystem,
} from "@bp/shared";
import { and, eq, inArray, ne, or } from "drizzle-orm";
import { rosterAddedAt, rosterPhone, type RosterEntry } from "../ai-roster";
import { writeAudit } from "../audit";
import { ProvisioningError } from "./errors";
import type { GoogleUser } from "./google";
import type { Integrations } from "./integrations";

export class DeferTask extends Error {
  constructor(message: string) {
    super(message);
    this.name = "DeferTask";
  }
}

export type TaskContext = { db: Database; integrations: Integrations; now: () => Date };

export type TaskBroker = Awaited<ReturnType<typeof loadTaskBroker>>;

const MAX_ADDRESS_CANDIDATES = 20;

export async function loadTaskBroker(db: DbOrTx, brokerId: string) {
  const [row] = await db
    .select({
      id: brokers.id,
      userId: brokers.userId,
      status: brokers.status,
      joinedAt: brokers.joinedAt,
      corporateEmail: brokers.corporateEmail,
      googleUserId: brokers.googleUserId,
      ghlUserId: brokers.ghlUserId,
      aiRosterPhone: brokers.aiRosterPhone,
      name: users.name,
      loginEmail: users.email,
      phone: users.phone,
    })
    .from(brokers)
    .innerJoin(users, eq(users.id, brokers.userId))
    .where(eq(brokers.id, brokerId));
  if (!row) throw new ProvisioningError("google", "The broker no longer exists.");
  return row;
}

function isUniqueViolation(error: unknown): boolean {
  const candidate = error as { code?: string; cause?: { code?: string } } | null;
  return candidate?.code === "23505" || candidate?.cause?.code === "23505";
}

async function addressInUseByOther(db: DbOrTx, address: string, broker: TaskBroker): Promise<boolean> {
  const [user] = await db.select({ id: users.id }).from(users).where(and(eq(users.email, address), ne(users.id, broker.userId))).limit(1);
  if (user) return true;
  const [other] = await db.select({ id: brokers.id }).from(brokers).where(and(eq(brokers.corporateEmail, address), ne(brokers.id, broker.id))).limit(1);
  return Boolean(other);
}

async function useAsLoginEmail(db: DbOrTx, broker: TaskBroker, email: string): Promise<void> {
  if (broker.loginEmail === email) return;
  if (await addressInUseByOther(db, email, broker)) return;
  await db.update(users).set({ email }).where(eq(users.id, broker.userId));
  await writeAudit(db, {
    actorUserId: null,
    action: "user.login_email_changed",
    entityType: "user",
    entityId: broker.userId,
    before: { email: broker.loginEmail },
    after: { email, reason: "365 email created" },
  });
}

async function saveGoogleAccount(db: Database, broker: TaskBroker, user: GoogleUser, action: string, extra: Record<string, unknown> = {}) {
  await db.transaction(async (tx) => {
    await tx.update(brokers).set({ googleUserId: user.id, corporateEmail: user.email }).where(eq(brokers.id, broker.id));
    await useAsLoginEmail(tx, broker, user.email);
    await writeAudit(tx, {
      actorUserId: null,
      action: `provisioning.google.${action}`,
      entityType: "broker",
      entityId: broker.id,
      before: { googleUserId: broker.googleUserId, corporateEmail: broker.corporateEmail },
      after: { googleUserId: user.id, corporateEmail: user.email, ...extra },
    });
  });
}

async function googleCreate(context: TaskContext, broker: TaskBroker): Promise<void> {
  const google = context.integrations.google!;
  if (broker.googleUserId) return;
  const fixed = broker.corporateEmail;
  if (!fixed && !corporateLocalPart(broker.name)) {
    throw new ProvisioningError("google", "Google: the broker's name has no letters to build an address from. Enter the corporate email by hand.");
  }
  const candidates = fixed
    ? [fixed]
    : Array.from({ length: MAX_ADDRESS_CANDIDATES }, (_, index) => corporateAddressCandidate(broker.name, google.domain, index + 1)!);
  for (const address of candidates) {
    if (!fixed && (await addressInUseByOther(context.db, address, broker))) continue;
    const existing = await google.findUser(address);
    if (existing) {
      if (existing.brokerId === broker.id) {
        await saveGoogleAccount(context.db, broker, existing, "created", { found: "already created on an earlier attempt" });
        return;
      }
      if (fixed) {
        throw new ProvisioningError("google", `Google: ${address} already belongs to another Workspace account. If it is this broker's, use "Link existing account".`);
      }
      continue;
    }
    if (!fixed) {
      try {
        await context.db.update(brokers).set({ corporateEmail: address }).where(eq(brokers.id, broker.id));
      } catch (error) {
        if (isUniqueViolation(error)) continue;
        throw error;
      }
    }
    const { firstName, lastName } = splitPersonName(broker.name);
    const googleConfig = context.integrations.config.google;
    const startingPassword = googleConfig.configured ? googleConfig.startingPassword : undefined;
    let created: GoogleUser;
    try {
      created = await google.createUser({ email: address, firstName, lastName, password: startingPassword ?? generateTemporaryPassword(), recoveryPhone: broker.phone, brokerId: broker.id });
    } catch (error) {
      if (error instanceof ProvisioningError && error.status === 409 && !fixed) {
        await context.db.update(brokers).set({ corporateEmail: null }).where(eq(brokers.id, broker.id));
        continue;
      }
      throw error;
    }
    await saveGoogleAccount(context.db, broker, created, "created", startingPassword ? { startingPassword: true } : {});
    return;
  }
  throw new ProvisioningError("google", `Google: couldn't find a free address for ${broker.name}. Enter the corporate email by hand.`);
}

async function googleLink(context: TaskContext, broker: TaskBroker): Promise<void> {
  if (!broker.corporateEmail) throw new ProvisioningError("google", "Google: add the broker's corporate email first, then link.");
  const google = context.integrations.google!;
  const found =
    (await google.findUser(broker.corporateEmail)) ??
    (google.dryRun ? await google.createUser({ email: broker.corporateEmail, ...splitPersonName(broker.name), password: "", recoveryPhone: null, brokerId: broker.id }) : null);
  if (!found) throw new ProvisioningError("google", `Google: there's no Workspace account for ${broker.corporateEmail}.`);
  await saveGoogleAccount(context.db, broker, found, "linked", { suspended: found.suspended });
}

async function googleSetSuspended(context: TaskContext, broker: TaskBroker, suspended: boolean): Promise<void> {
  if (!broker.googleUserId) return;
  await context.integrations.google!.setSuspended(broker.googleUserId, suspended);
  await writeAudit(context.db, {
    actorUserId: null,
    action: suspended ? "provisioning.google.suspended" : "provisioning.google.unsuspended",
    entityType: "broker",
    entityId: broker.id,
    after: { googleUserId: broker.googleUserId },
  });
}

async function ghlEmail(context: TaskContext, broker: TaskBroker): Promise<string> {
  if (broker.corporateEmail) return broker.corporateEmail;
  if (context.integrations.google) {
    const [googleOpen] = await context.db
      .select({ id: provisioningTasks.id })
      .from(provisioningTasks)
      .where(and(eq(provisioningTasks.brokerId, broker.id), eq(provisioningTasks.system, "google"), inArray(provisioningTasks.status, ["pending", "running"]), or(eq(provisioningTasks.action, "create"), eq(provisioningTasks.action, "link"))))
      .limit(1);
    if (googleOpen) throw new DeferTask("Waiting for the 365 email to be created in Google first.");
  }
  throw new ProvisioningError("ghl", "GHL: the broker has no 365 email yet. Create the Google account or enter the corporate email, then Retry.");
}

async function saveGhlAccount(db: Database, broker: TaskBroker, userId: string, action: string) {
  await db.transaction(async (tx) => {
    await tx.update(brokers).set({ ghlUserId: userId }).where(eq(brokers.id, broker.id));
    await writeAudit(tx, {
      actorUserId: null,
      action: `provisioning.ghl.${action}`,
      entityType: "broker",
      entityId: broker.id,
      before: { ghlUserId: broker.ghlUserId },
      after: { ghlUserId: userId },
    });
  });
}

async function ghlCreate(context: TaskContext, broker: TaskBroker, action: "created" | "unsuspended"): Promise<void> {
  if (broker.ghlUserId && action === "created") return;
  const ghl = context.integrations.ghl!;
  const email = await ghlEmail(context, broker);
  const existing = await ghl.findUserByEmail(email);
  if (existing) {
    await saveGhlAccount(context.db, broker, existing.id, action);
    return;
  }
  const { firstName, lastName } = splitPersonName(broker.name);
  const created = await ghl.createUser({ email, firstName, lastName, phone: broker.phone, password: generateTemporaryPassword() });
  await saveGhlAccount(context.db, broker, created.id, action);
}

async function ghlLink(context: TaskContext, broker: TaskBroker): Promise<void> {
  if (!broker.corporateEmail) throw new ProvisioningError("ghl", "GHL: add the broker's corporate email first, then link.");
  const ghl = context.integrations.ghl!;
  const found =
    (await ghl.findUserByEmail(broker.corporateEmail)) ??
    (ghl.dryRun ? await ghl.createUser({ email: broker.corporateEmail, ...splitPersonName(broker.name), phone: null, password: "" }) : null);
  if (!found) throw new ProvisioningError("ghl", `GHL: there's no user with ${broker.corporateEmail} in the agency.`);
  await saveGhlAccount(context.db, broker, found.id, "linked");
}

export const GHL_MANUAL_SUSPEND_NOTE = "GHL account must be handled manually: GoHighLevel has no deactivate endpoint and the portal never deletes GHL users.";

async function ghlSuspend(context: TaskContext, broker: TaskBroker): Promise<void> {
  if (!broker.ghlUserId) return;
  await writeAudit(context.db, {
    actorUserId: null,
    action: "provisioning.ghl.manual_action_needed",
    entityType: "broker",
    entityId: broker.id,
    after: { ghlUserId: broker.ghlUserId, note: GHL_MANUAL_SUSPEND_NOTE },
  });
}

function rosterEmail(broker: TaskBroker): string | null {
  return broker.corporateEmail ?? visibleEmail(broker.loginEmail);
}

function currentRosterPhone(broker: TaskBroker): string {
  const phone = broker.phone ? rosterPhone(broker.phone) : "";
  if (!phone) throw new ProvisioningError("ai_roster", "AI bot: the broker has no personal phone. Add it on their profile, then Retry.");
  return phone;
}

async function saveRosterPhone(db: Database, broker: TaskBroker, phone: string | null, action: string, extra: Record<string, unknown> = {}) {
  await db.transaction(async (tx) => {
    await tx.update(brokers).set({ aiRosterPhone: phone }).where(eq(brokers.id, broker.id));
    await writeAudit(tx, {
      actorUserId: null,
      action: `provisioning.ai_roster.${action}`,
      entityType: "broker",
      entityId: broker.id,
      before: { aiRosterPhone: broker.aiRosterPhone },
      after: { aiRosterPhone: phone, ...extra },
    });
  });
}

async function retireOldRosterPhone(context: TaskContext, broker: TaskBroker, phone: string): Promise<string | null> {
  if (!broker.aiRosterPhone || broker.aiRosterPhone === phone) return null;
  await context.integrations.aiRoster!.deactivate(broker.aiRosterPhone);
  return broker.aiRosterPhone;
}

function rosterEntry(context: TaskContext, broker: TaskBroker, phone: string): RosterEntry {
  return { phone, name: broker.name, email: rosterEmail(broker), addedAt: rosterAddedAt(broker.joinedAt, context.now()), portalBrokerId: broker.id };
}

async function rosterAdd(context: TaskContext, broker: TaskBroker): Promise<void> {
  if (broker.status === "inactive") return;
  const phone = currentRosterPhone(broker);
  const retired = await retireOldRosterPhone(context, broker, phone);
  const result = await context.integrations.aiRoster!.add(rosterEntry(context, broker, phone));
  await saveRosterPhone(context.db, broker, phone, "added", {
    ...(result.alreadyOnRoster ? { alreadyOnRoster: true } : {}),
    ...(result.reactivated ? { reactivated: true } : {}),
    ...(retired ? { deactivatedOldPhone: retired } : {}),
  });
}

async function rosterSuspend(context: TaskContext, broker: TaskBroker): Promise<void> {
  const current = broker.phone ? rosterPhone(broker.phone) : null;
  const phones = [...new Set([current, broker.aiRosterPhone].filter((phone): phone is string => Boolean(phone)))];
  if (phones.length === 0) return;
  let deactivated: string | null = null;
  for (const phone of phones) {
    if ((await context.integrations.aiRoster!.deactivate(phone)) && !deactivated) deactivated = phone;
  }
  await saveRosterPhone(context.db, broker, deactivated ?? broker.aiRosterPhone, "suspended", deactivated ? {} : { notOnRoster: true });
}

async function rosterUnsuspend(context: TaskContext, broker: TaskBroker): Promise<void> {
  if (broker.status === "inactive") return;
  const phone = currentRosterPhone(broker);
  const retired = await retireOldRosterPhone(context, broker, phone);
  const restored = await context.integrations.aiRoster!.reactivate(phone);
  if (!restored) await context.integrations.aiRoster!.add(rosterEntry(context, broker, phone));
  await saveRosterPhone(context.db, broker, phone, "unsuspended", { ...(restored ? {} : { addedInstead: true }), ...(retired ? { deactivatedOldPhone: retired } : {}) });
}

async function rosterRemove(context: TaskContext, task: { id?: string; targetPhone?: string | null }, broker: TaskBroker | null): Promise<void> {
  const phone = task.targetPhone ?? broker?.aiRosterPhone ?? (broker?.phone ? rosterPhone(broker.phone) : null);
  if (!phone) return;
  const found = await context.integrations.aiRoster!.deactivate(phone);
  if (broker) {
    await saveRosterPhone(context.db, broker, null, "removed", found ? {} : { notOnRoster: true });
    return;
  }
  if (!task.id) return;
  await writeAudit(context.db, {
    actorUserId: null,
    action: "provisioning.ai_roster.removed",
    entityType: "provisioning_task",
    entityId: task.id,
    after: { brokerDeleted: true, ...(found ? {} : { notOnRoster: true }) },
  });
}

type RunnableTask = { id?: string; brokerId: string | null; system: ProvisioningSystem; action: ProvisioningAction; targetPhone?: string | null };

async function runRosterTask(context: TaskContext, task: RunnableTask): Promise<void> {
  const broker = task.brokerId ? await loadTaskBroker(context.db, task.brokerId) : null;
  if (task.action === "remove") return rosterRemove(context, task, broker);
  if (!broker) throw new ProvisioningError("ai_roster", "AI bot: the broker no longer exists.");
  if (task.action === "suspend") return rosterSuspend(context, broker);
  if (task.action === "unsuspend") return rosterUnsuspend(context, broker);
  if (task.action === "create") return rosterAdd(context, broker);
  throw new ProvisioningError("ai_roster", `AI bot: "${task.action}" isn't something the roster can do.`);
}

export async function runTaskAction(context: TaskContext, task: RunnableTask): Promise<void> {
  if (task.system === "ai_roster") return runRosterTask(context, task);
  if (!task.brokerId || task.action === "remove") throw new ProvisioningError(task.system, "This task has no broker to act on.");
  const broker = await loadTaskBroker(context.db, task.brokerId);
  if (task.system === "google") {
    if (task.action === "create") return googleCreate(context, broker);
    if (task.action === "link") return googleLink(context, broker);
    return googleSetSuspended(context, broker, task.action === "suspend");
  }
  if (task.action === "create") return ghlCreate(context, broker, "created");
  if (task.action === "link") return ghlLink(context, broker);
  if (task.action === "suspend") return ghlSuspend(context, broker);
  return ghlCreate(context, broker, "unsuspended");
}
