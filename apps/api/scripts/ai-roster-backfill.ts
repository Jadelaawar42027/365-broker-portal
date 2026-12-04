/**
 * File: apps/api/scripts/ai-roster-backfill.ts
 * Purpose: `pnpm ai-roster:backfill` lists, for every broker, whether the 365 Yachts AI roster needs an add (not inactive,
 * with a personal phone) or a suspend (inactive), without changing anything. `-- --apply` queues those tasks on the
 * provisioning queue, where the running api worker makes the calls with retries. Safe to run again: brokers already in
 * step and open tasks are skipped. --apply refuses to run unless AI_ROSTER_SYNC_ENABLED is "true" and AI_ROSTER_API_URL
 * and AI_ROSTER_API_SECRET are set, the same gate as the api. Built into dist/ai-roster-backfill.js so it can run inside
 * the Railway api service (see docs/DEPLOY.md).
 *
 * Functions:
 * - rosterEnv(): the roster variables from the environment, read the way the api reads them.
 * - main(argv): prints the plan, and with --apply queues it and prints a summary.
 */
import { createDb, readDatabaseUrl } from "@bp/db";
import { loadRootEnvFile } from "@bp/shared/node";
import { readAiRosterConfig, type AiRosterEnv } from "../src/services/ai-roster";
import { applyRosterBackfill, planRosterBackfill } from "../src/services/ai-roster-backfill";

function rosterEnv(): AiRosterEnv {
  return {
    AI_ROSTER_SYNC_ENABLED: process.env.AI_ROSTER_SYNC_ENABLED?.trim() === "true",
    AI_ROSTER_API_URL: process.env.AI_ROSTER_API_URL?.trim().replace(/\/+$/, "") || undefined,
    AI_ROSTER_API_SECRET: process.env.AI_ROSTER_API_SECRET?.trim() || undefined,
  };
}

async function main(argv: string[]): Promise<void> {
  loadRootEnvFile();
  const apply = argv.includes("--apply");
  const roster = readAiRosterConfig(rosterEnv());
  if (apply && !roster.configured) {
    throw new Error(`The AI roster sync is off (${roster.problem}). Nothing was queued: tasks would wait until the api's sync is switched on.`);
  }
  const { db, close } = createDb(readDatabaseUrl(), { max: 2 });
  try {
    const plan = await planRosterBackfill(db);
    for (const entry of plan.entries) {
      console.log(`${entry.action ? (entry.action === "create" ? "ADD    " : "SUSPEND") : "skip   "} ${entry.name} (${entry.status}): ${entry.reason}`);
    }
    const adds = plan.toQueue.filter((entry) => entry.action === "create").length;
    const suspends = plan.toQueue.length - adds;
    console.log(`\n${plan.entries.length} brokers: ${adds} to add, ${suspends} to deactivate, ${plan.entries.length - plan.toQueue.length} skipped.`);
    if (!apply) {
      console.log(`Dry run: nothing was queued. Run again with --apply to queue these tasks.${roster.configured ? "" : ` (The sync is off here: ${roster.problem})`}`);
      return;
    }
    const result = await applyRosterBackfill(db, plan, new Date());
    console.log(`Queued ${result.queued} task${result.queued === 1 ? "" : "s"}${result.alreadyOpen ? ` (${result.alreadyOpen} already open)` : ""}. The api's provisioning worker runs them within a few seconds; follow them in each broker's Accounts panel.`);
  } finally {
    await close();
  }
}

main(process.argv.slice(2)).catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
