/**
 * File: packages/db/test/ai-agent-sms-migration.int.test.ts
 * Purpose: Integration tests on a real Postgres container for migration 0028 (the AI agent step moves to SMS): starting
 * from step 1's copy as it was seeded before (watch the video, tick the box), it updates the summary, intro,
 * instructions, What to do bullets and confirm label to today's seed (text the 365 Yachts AI; the step ticks itself
 * off), writes one audit row per change, leaves a field an admin edited alone, and changes nothing when run again.
 *
 * Functions:
 * - runMigration(): runs the SQL of migration 0028 against the test database.
 * - aiAgent(): loads the ai_agent onboarding step row.
 * - restoreOldCopy(overrides): puts the step's copy back to its earlier seeded values (with any fields overridden).
 * - migrationAudits(): the audit rows migration 0028 writes for the step.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { and, eq, inArray } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { auditLog, onboardingSteps, ONBOARDING_STEP_SEEDS, seedDatabase } from "../src";
import { STEP_GUIDANCE } from "../src/seed/step-guidance";
import { startTestDatabase } from "../src/testing";

const MIGRATION = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "drizzle", "0028_ai_agent_sms_step.sql");
const OLD = {
  summary: "Watch Aj introduce your personal AI agent. Takes about 5 minutes.",
  intro: "Part 2 of Start here: Aj introduces your personal AI agent.",
  instructionsMd: "1. Watch Part 2: Aj introduces your personal AI agent.\n2. Tick the box to say you've watched it.",
  todoItems: ["Watch the video above: Aj introduces your personal AI agent.", "Stuck? Tap Message Shelly on WhatsApp on any step.", "Tick the box below once you've watched it."],
  config: { minutes: 5, confirmLabel: "I've watched the AI agent video" },
};
const SEED = ONBOARDING_STEP_SEEDS.find((step) => step.key === "ai_agent")!;

let testDb: Awaited<ReturnType<typeof startTestDatabase>>;

async function runMigration(): Promise<void> {
  await testDb.sql.unsafe(readFileSync(MIGRATION, "utf8"));
}

async function aiAgent() {
  const [row] = await testDb.db.select().from(onboardingSteps).where(eq(onboardingSteps.key, "ai_agent"));
  return row!;
}

async function restoreOldCopy(overrides: Partial<typeof OLD> = {}): Promise<void> {
  await testDb.db.update(onboardingSteps).set({ ...OLD, ...overrides }).where(eq(onboardingSteps.key, "ai_agent"));
}

async function migrationAudits() {
  const step = await aiAgent();
  return testDb.db
    .select()
    .from(auditLog)
    .where(and(eq(auditLog.entityId, step.id), inArray(auditLog.action, ["step.copy_updated", "step.guidance_updated", "step.config_updated"])));
}

beforeAll(async () => {
  testDb = await startTestDatabase();
  await seedDatabase(testDb.db, {});
}, 120_000);

afterAll(async () => {
  await testDb?.stop();
});

describe("migration 0028: the AI agent step moves to SMS", () => {
  it("seeds the SMS copy on a fresh database", async () => {
    const step = await aiAgent();
    expect(step.summary).toMatch(/Text the 365 Yachts AI to say hello/);
    expect(step.config.confirmLabel).toBe("I've texted the 365 Yachts AI");
    expect(step.todoItems).toContain("Tap Text the 365 Yachts AI and send the hello message. This step ticks itself off once the AI receives it.");
  });

  it("updates the earlier seeded copy to today's seed, with one audit row per change", async () => {
    await restoreOldCopy();
    await runMigration();
    const step = await aiAgent();
    expect(step.summary).toBe(SEED.summary);
    expect(step.intro).toBe(SEED.intro);
    expect(step.instructionsMd).toBe(SEED.instructionsMd);
    expect(step.todoItems).toEqual(STEP_GUIDANCE.ai_agent!.todoItems);
    expect(step.config).toEqual(SEED.config);
    const audits = await migrationAudits();
    expect(audits.map((row) => row.action).sort()).toEqual(["step.config_updated", "step.copy_updated", "step.copy_updated", "step.copy_updated", "step.guidance_updated"]);
    expect(audits.every((row) => row.actorUserId === null)).toBe(true);
  });

  it("changes nothing when run again", async () => {
    const before = (await migrationAudits()).length;
    await runMigration();
    expect((await migrationAudits()).length).toBe(before);
  });

  it("leaves fields an admin edited alone and still updates the rest", async () => {
    await restoreOldCopy({ summary: "Say hi to the AI (edited by Shelly)", todoItems: ["Shelly's own bullet"] });
    await runMigration();
    const step = await aiAgent();
    expect(step.summary).toBe("Say hi to the AI (edited by Shelly)");
    expect(step.todoItems).toEqual(["Shelly's own bullet"]);
    expect(step.intro).toBe(SEED.intro);
    expect(step.config.confirmLabel).toBe("I've texted the 365 Yachts AI");
  });
});
