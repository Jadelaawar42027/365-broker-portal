/**
 * File: apps/api/src/services/bot.ts
 * Purpose: What the bot-facing API (/v1/bot) does for the 365 Yachts AI. A broker is found by their personal phone
 * (users.phone as digits only, the roster key; never the CRM phone), and an inactive broker is treated as unknown so
 * the bot never gets their data. It reports onboarding progress and ticks off the AI agent step when the AI receives the
 * broker's first message (approved straight away, whatever the step's approval setting, for that step only).
 *
 * Functions:
 * - findBotBroker(db, phone): the broker who isn't inactive whose personal phone has these digits; throws 404 when there is none and 409 when two brokers share it.
 * - botOnboarding(db, broker): the broker's first name, status and onboarding progress (steps approved, the next step to do).
 * - completeAiAgentStep(tx, input): marks the broker's AI agent step approved at the bot's time (audit "step.completed_by_bot") unless it is already approved, then makes the broker active when that was their last step.
 */
import { brokerSteps, brokers, users, type DbOrTx } from "@bp/db";
import { AI_AGENT_STEP_KEY, countProgress, findNextStep, type BotOnboardingResponse, type BrokerStatus } from "@bp/shared";
import { and, eq, ne, sql } from "drizzle-orm";
import { conflict, notFound } from "../errors";
import { rosterPhone } from "./ai-roster";
import { writeAudit } from "./audit";
import { activateIfComplete, loadBrokerSteps } from "./steps";
import { todayFor } from "./support";

export type BotBroker = { brokerId: string; name: string; status: BrokerStatus };

export async function findBotBroker(db: DbOrTx, phone: string): Promise<BotBroker> {
  const digits = rosterPhone(phone);
  if (digits.length < 8) throw notFound("No broker has that phone number.");
  const rows = await db
    .select({ brokerId: brokers.id, name: users.name, status: brokers.status })
    .from(brokers)
    .innerJoin(users, eq(users.id, brokers.userId))
    .where(and(sql`regexp_replace(${users.phone}, '\\D', '', 'g') = ${digits}`, ne(brokers.status, "inactive")));
  if (rows.length === 0) throw notFound("No broker has that phone number.");
  if (rows.length > 1) throw conflict("More than one broker has that phone number. Ask an admin to fix it in the portal.", "phone_not_unique");
  return rows[0]!;
}

export async function botOnboarding(db: DbOrTx, broker: BotBroker): Promise<BotOnboardingResponse> {
  const steps = await loadBrokerSteps(db, broker.brokerId);
  const progress = countProgress(steps);
  const next = findNextStep(steps);
  return {
    brokerId: broker.brokerId,
    firstName: broker.name.trim().split(/\s+/)[0] ?? "",
    status: broker.status,
    onboarded: broker.status === "active",
    currentStep: next ? { position: next.position, title: next.title } : null,
    stepsDone: progress.approved,
    stepsTotal: progress.total,
  };
}

export async function completeAiAgentStep(
  tx: DbOrTx,
  input: { broker: BotBroker; at: Date; now: Date },
): Promise<{ stepCompleted: boolean; alreadyCompleted: boolean; onboardingComplete: boolean }> {
  const step = (await loadBrokerSteps(tx, input.broker.brokerId)).find((row) => row.key === AI_AGENT_STEP_KEY);
  if (!step) throw notFound("This broker has no AI agent step.");
  if (step.status === "approved") return { stepCompleted: false, alreadyCompleted: true, onboardingComplete: false };
  const at = input.at > input.now ? input.now : input.at;
  const updated = await tx
    .update(brokerSteps)
    .set({ status: "approved", submittedAt: at, reviewedAt: input.now, reviewedBy: null, reviewNote: null, attempts: sql`${brokerSteps.attempts} + 1` })
    .where(and(eq(brokerSteps.id, step.brokerStepId), ne(brokerSteps.status, "approved")))
    .returning({ id: brokerSteps.id });
  if (updated.length === 0) return { stepCompleted: false, alreadyCompleted: true, onboardingComplete: false };
  await writeAudit(tx, {
    actorUserId: null,
    action: "step.completed_by_bot",
    entityType: "broker_step",
    entityId: step.brokerStepId,
    before: { status: step.status },
    after: { status: "approved", firstContactAt: at.toISOString() },
  });
  const onboardingComplete = await activateIfComplete(tx, { brokerId: input.broker.brokerId, actorUserId: null, today: todayFor(input.now) });
  return { stepCompleted: true, alreadyCompleted: false, onboardingComplete };
}
