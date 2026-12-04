/**
 * File: apps/api/test/ai-roster-routes.int.test.ts
 * Purpose: Integration tests that the 365 Yachts AI roster follows each broker through the provisioning queue (system
 * "AI bot") when AI_ROSTER_SYNC_ENABLED is "true": inviting and adding an existing broker add them at once, setting them
 * inactive deactivates the entry, reactivating restores it (or adds it when the bot has none), changing the personal
 * phone moves the entry to the new number, a failed call retries with backoff and Retry re-queues a stopped task,
 * deleting a broker deactivates their number without keeping it, and the backfill queues exactly what is missing. With
 * the switch off nothing is queued and the bot is never called. The bot is an in-memory stand-in that follows the real
 * roster API's contract (POST adds or reactivates, 409 when already active; PATCH edits; DELETE only deactivates).
 *
 * Functions:
 * - fakeBot(request): answers one roster API request the way the bot does, from the in-memory roster.
 * - invite(ctx, cookie, name, phone): invites a broker through the API and returns their id.
 * - rosterTasks(ctx, brokerId): the broker's AI roster tasks, oldest first.
 * - aiView(ctx, cookie, brokerId): the AI bot row of the broker's Accounts panel.
 * - setStatus(ctx, cookie, brokerId, status): changes a broker's status through the API.
 */
import { auditLog, brokers, provisioningTasks, users } from "@bp/db";
import { PROVISIONING_BASE_DELAY_MS, type AccountSystemView, type BrokerStatus } from "@bp/shared";
import { and, asc, eq, isNull } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { applyRosterBackfill, planRosterBackfill } from "../src/services/ai-roster-backfill";
import { createTestContext, OWNER, type TestContext } from "./helpers/context";

const BOT = "https://bot.example.com";
type RosterRow = { name: string; role: string; email: string | null; active: boolean };
const roster = new Map<string, RosterRow>();
const calls: { method: string; path: string; body: Record<string, unknown> | null }[] = [];
const failNext: number[] = [];
const realFetch = globalThis.fetch;

function fakeBot(request: { method: string; path: string; body: Record<string, unknown> | null }): { status: number; body: unknown } {
  const failure = failNext.shift();
  if (failure) return { status: failure, body: { error: failure === 409 ? '"Someone" is already on the roster under 1999.' : "Couldn't save to the database." } };
  const phone = request.path.split("/")[3];
  const entry = phone ? roster.get(phone) : undefined;
  if (request.method === "GET") return { status: 200, body: { brokers: [...roster.values()].filter((row) => row.active) } };
  if (request.method === "POST") {
    const body = request.body!;
    const existing = roster.get(String(body.phone));
    if (existing?.active) return { status: 409, body: { error: "This phone is already on the roster - use PATCH to edit it." } };
    roster.set(String(body.phone), { name: String(body.name), role: String(body.role), email: (body.email as string | null) ?? null, active: true });
    return { status: existing ? 200 : 201, body: { broker: {}, reactivated: Boolean(existing) } };
  }
  if (!entry) return { status: 404, body: { error: "No roster entry with that phone." } };
  if (request.method === "PATCH") {
    Object.assign(entry, request.body);
    return { status: 200, body: { broker: entry } };
  }
  if (!entry.active) return { status: 200, body: { broker: entry, alreadyInactive: true } };
  entry.active = false;
  return { status: 200, body: { broker: entry } };
}

async function invite(ctx: TestContext, cookie: string, name: string, phone: string): Promise<string> {
  const response = await ctx.call("POST", "/v1/admin/brokers", { cookie, body: { name, phone, email: `${name.split(" ")[0]!.toLowerCase()}@example.com`, level: "junior", inHouseSplit: 40, selfGeneratedSplit: 60 } });
  expect(response.statusCode).toBe(201);
  return (response.json() as { brokerId: string }).brokerId;
}

async function rosterTasks(ctx: TestContext, brokerId: string) {
  return ctx.db
    .select()
    .from(provisioningTasks)
    .where(and(eq(provisioningTasks.brokerId, brokerId), eq(provisioningTasks.system, "ai_roster")))
    .orderBy(asc(provisioningTasks.createdAt));
}

async function aiView(ctx: TestContext, cookie: string, brokerId: string): Promise<AccountSystemView> {
  const response = await ctx.call("GET", `/v1/admin/brokers/${brokerId}/accounts`, { cookie });
  expect(response.statusCode).toBe(200);
  return (response.json() as { systems: AccountSystemView[] }).systems.find((view) => view.system === "ai_roster")!;
}

async function setStatus(ctx: TestContext, cookie: string, brokerId: string, status: BrokerStatus) {
  const response = await ctx.call("PATCH", `/v1/admin/brokers/${brokerId}`, { cookie, body: { status } });
  expect(response.statusCode).toBe(200);
}

beforeAll(() => {
  vi.stubGlobal("fetch", async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input instanceof Request ? input.url : input);
    if (!url.startsWith(BOT)) return realFetch(input, init);
    const request = { method: init?.method ?? "GET", path: url.slice(BOT.length), body: init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : null };
    calls.push(request);
    const answer = fakeBot(request);
    return new Response(JSON.stringify(answer.body), { status: answer.status, headers: { "content-type": "application/json" } });
  });
});
afterAll(() => vi.unstubAllGlobals());
beforeEach(() => {
  calls.length = 0;
  failNext.length = 0;
});

describe("the AI roster sync, when switched on", () => {
  let ctx: TestContext;
  let owner: string;

  beforeAll(async () => {
    ctx = await createTestContext({ env: { AI_ROSTER_SYNC_ENABLED: "true", AI_ROSTER_API_URL: BOT, AI_ROSTER_API_SECRET: "roster-secret" } });
    owner = await ctx.login(OWNER.email, OWNER.password);
  });
  afterAll(async () => ctx?.close());
  beforeEach(() => ctx.setNow(null));

  it("queues adding an invited broker at once, and the worker adds them", async () => {
    const brokerId = await invite(ctx, owner, "Ben Fisher", "+1 843 697 3736");
    expect(calls).toEqual([]);
    expect((await rosterTasks(ctx, brokerId)).map((task) => [task.action, task.status])).toEqual([["create", "pending"]]);
    expect(await aiView(ctx, owner, brokerId)).toMatchObject({ label: "AI bot", status: "pending", statusLabel: "Pending" });

    await ctx.runProvisioning();
    expect(calls).toEqual([
      {
        method: "POST",
        path: "/api/brokers",
        body: { phone: "18436973736", name: "Ben Fisher", role: "broker", email: "ben@example.com", addedAt: expect.any(String), portalBrokerId: brokerId },
      },
    ]);
    expect(roster.get("18436973736")).toMatchObject({ name: "Ben Fisher", role: "broker", active: true });
    expect(await aiView(ctx, owner, brokerId)).toMatchObject({ status: "created", accountId: "+18436973736", email: null, canLink: false });
    const list = await ctx.call("GET", "/v1/admin/brokers", { cookie: owner });
    const row = (list.json() as { brokers: { brokerId: string; accounts?: Record<string, string> }[] }).brokers.find((entry) => entry.brokerId === brokerId);
    expect(row?.accounts).toMatchObject({ ai_roster: "created", google: "not_configured", ghl: "not_configured" });
    const audits = await ctx.db.select({ action: auditLog.action }).from(auditLog).where(eq(auditLog.entityId, brokerId));
    expect(audits.map((entry) => entry.action)).toEqual(expect.arrayContaining(["provisioning.queued", "provisioning.ai_roster.added"]));
  });

  it("adds an existing broker with their 365 email, even when already onboarded", async () => {
    const response = await ctx.call("POST", "/v1/admin/brokers/existing", {
      cookie: owner,
      body: { name: "Mark Husk", phone: "+19547785521", corporateEmail: "markhusk@365yachts.org", level: "senior", joinedAt: "2026-11-05", progress: "onboarded" },
    });
    expect(response.statusCode).toBe(201);
    await ctx.runProvisioning();
    expect(calls).toEqual([
      expect.objectContaining({
        method: "POST",
        body: expect.objectContaining({ phone: "19547785521", email: "markhusk@365yachts.org", addedAt: "2026-11-05T17:00:00.000Z", portalBrokerId: response.json().brokerId }),
      }),
    ]);
  });

  it("counts a broker who is already active on the roster as added", async () => {
    roster.set("17725384547", { name: "Nicolette Cervone", role: "broker", email: null, active: true });
    const brokerId = await invite(ctx, owner, "Nicolette Cervone", "+17725384547");
    await ctx.runProvisioning();
    expect(await aiView(ctx, owner, brokerId)).toMatchObject({ status: "created" });
    const [added] = await ctx.db.select().from(auditLog).where(and(eq(auditLog.entityId, brokerId), eq(auditLog.action, "provisioning.ai_roster.added")));
    expect(added?.after).toMatchObject({ alreadyOnRoster: true });
  });

  it("deactivates the entry when the broker is set inactive, and restores it when reactivated", async () => {
    const brokerId = await invite(ctx, owner, "Cheryl Hazel", "+17542074504");
    await ctx.runProvisioning();
    calls.length = 0;

    await setStatus(ctx, owner, brokerId, "inactive");
    expect((await rosterTasks(ctx, brokerId)).at(-1)).toMatchObject({ action: "suspend", status: "pending" });
    await ctx.runProvisioning();
    expect(calls).toEqual([{ method: "DELETE", path: "/api/brokers/17542074504", body: null }]);
    expect(roster.get("17542074504")?.active).toBe(false);
    expect(await aiView(ctx, owner, brokerId)).toMatchObject({ status: "suspended", accountId: "+17542074504" });

    calls.length = 0;
    await setStatus(ctx, owner, brokerId, "active");
    await ctx.runProvisioning();
    expect(calls).toEqual([{ method: "PATCH", path: "/api/brokers/17542074504", body: { active: true } }]);
    expect(roster.get("17542074504")?.active).toBe(true);
    expect(await aiView(ctx, owner, brokerId)).toMatchObject({ status: "created" });
  });

  it("cancels a pending add when the broker is set inactive before it ran", async () => {
    const brokerId = await invite(ctx, owner, "Quick Leaver", "+15615550188");
    await setStatus(ctx, owner, brokerId, "inactive");
    await ctx.runProvisioning();
    expect(calls).toEqual([{ method: "DELETE", path: "/api/brokers/15615550188", body: null }]);
    expect(roster.has("15615550188")).toBe(false);
    expect((await rosterTasks(ctx, brokerId)).map((task) => [task.action, task.status])).toEqual([
      ["create", "failed"],
      ["suspend", "done"],
    ]);
  });

  it("adds a reactivated broker the bot has no entry for", async () => {
    const brokerId = await invite(ctx, owner, "Joseph Graffeo", "+19788268166");
    await setStatus(ctx, owner, brokerId, "inactive");
    await ctx.runProvisioning();
    roster.delete("19788268166");
    calls.length = 0;
    await setStatus(ctx, owner, brokerId, "onboarding");
    await ctx.runProvisioning();
    expect(calls.map((call) => [call.method, call.path])).toEqual([
      ["PATCH", "/api/brokers/19788268166"],
      ["POST", "/api/brokers"],
    ]);
    expect(roster.get("19788268166")?.active).toBe(true);
  });

  it("moves the entry to the new number when an admin changes the personal phone", async () => {
    const brokerId = await invite(ctx, owner, "James Klier", "+17152203264");
    await ctx.runProvisioning();
    calls.length = 0;

    const response = await ctx.call("PATCH", `/v1/admin/brokers/${brokerId}`, { cookie: owner, body: { phone: "+1 (715) 555-0199" } });
    expect(response.statusCode).toBe(200);
    const [user] = await ctx.db.select({ phone: users.phone }).from(users).innerJoin(brokers, eq(brokers.userId, users.id)).where(eq(brokers.id, brokerId));
    expect(user?.phone).toBe("+17155550199");
    await ctx.runProvisioning();
    expect(calls.map((call) => [call.method, call.path])).toEqual([
      ["DELETE", "/api/brokers/17152203264"],
      ["POST", "/api/brokers"],
    ]);
    expect(roster.get("17152203264")?.active).toBe(false);
    expect(roster.get("17155550199")).toMatchObject({ name: "James Klier", active: true });
    expect(await aiView(ctx, owner, brokerId)).toMatchObject({ status: "created", accountId: "+17155550199" });
    const [changed] = await ctx.db.select().from(auditLog).where(and(eq(auditLog.entityId, brokerId), eq(auditLog.action, "broker.updated")));
    expect(changed).toMatchObject({ before: { phone: "+17152203264" }, after: expect.objectContaining({ phone: "+17155550199" }) });
  });

  it("changes an inactive broker's phone without calling the bot, then restores them under the new number", async () => {
    const brokerId = await invite(ctx, owner, "Martin Herbert-Burns", "+17812582070");
    await ctx.runProvisioning();
    await setStatus(ctx, owner, brokerId, "inactive");
    await ctx.runProvisioning();
    calls.length = 0;

    await ctx.call("PATCH", `/v1/admin/brokers/${brokerId}`, { cookie: owner, body: { phone: "+17815550123" } });
    expect(await ctx.runProvisioning()).toBe(0);
    expect(calls).toEqual([]);

    await setStatus(ctx, owner, brokerId, "active");
    await ctx.runProvisioning();
    expect(calls.map((call) => [call.method, call.path])).toEqual([
      ["DELETE", "/api/brokers/17812582070"],
      ["PATCH", "/api/brokers/17815550123"],
      ["POST", "/api/brokers"],
    ]);
    expect(roster.get("17812582070")?.active).toBe(false);
    expect(roster.get("17815550123")?.active).toBe(true);
  });

  it("retries a failed call with backoff until the bot answers", async () => {
    const brokerId = await invite(ctx, owner, "Retry Broker", "+15615550144");
    failNext.push(500);
    const start = new Date();
    ctx.setNow(start);
    await ctx.runProvisioning();
    const [waiting] = await rosterTasks(ctx, brokerId);
    expect(waiting).toMatchObject({ status: "pending", attempts: 1, lastError: "AI bot: Couldn't save to the database. We'll try again." });
    expect(waiting!.nextAttemptAt.getTime()).toBe(start.getTime() + PROVISIONING_BASE_DELAY_MS);
    expect(await aiView(ctx, owner, brokerId)).toMatchObject({ status: "pending", error: "AI bot: Couldn't save to the database. We'll try again." });
    expect(roster.has("15615550144")).toBe(false);

    expect(await ctx.runProvisioning()).toBe(0);
    ctx.setNow(new Date(start.getTime() + PROVISIONING_BASE_DELAY_MS));
    await ctx.runProvisioning();
    expect(roster.get("15615550144")?.active).toBe(true);
    expect(await aiView(ctx, owner, brokerId)).toMatchObject({ status: "created", error: null });
  });

  it("stops at once on a refusal, and Retry queues the add again", async () => {
    const brokerId = await invite(ctx, owner, "Name Clash", "+15615550145");
    failNext.push(409);
    await ctx.runProvisioning();
    expect(await aiView(ctx, owner, brokerId)).toMatchObject({ status: "failed", canRetry: true, error: 'AI bot: "Someone" is already on the roster under 1999.' });

    const retry = await ctx.call("POST", `/v1/admin/brokers/${brokerId}/accounts/ai_roster/retry`, { cookie: owner });
    expect(retry.json()).toEqual({ queued: ["ai_roster"], skipped: [] });
    await ctx.runProvisioning();
    expect(await aiView(ctx, owner, brokerId)).toMatchObject({ status: "created" });
  });

  it("deactivates a deleted broker's number and keeps nothing personal about them", async () => {
    const brokerId = await invite(ctx, owner, "Gone Broker", "+15615550161");
    await ctx.runProvisioning();
    calls.length = 0;

    const deleted = await ctx.call("DELETE", `/v1/admin/brokers/${brokerId}`, { cookie: owner, body: { confirmName: "Gone Broker" } });
    expect(deleted.statusCode).toBe(200);
    const [removal] = await ctx.db.select().from(provisioningTasks).where(and(isNull(provisioningTasks.brokerId), eq(provisioningTasks.status, "pending")));
    expect(removal).toMatchObject({ system: "ai_roster", action: "remove", targetPhone: "15615550161" });

    await ctx.runProvisioning();
    expect(calls).toEqual([{ method: "DELETE", path: "/api/brokers/15615550161", body: null }]);
    expect(roster.get("15615550161")?.active).toBe(false);
    const [done] = await ctx.db.select().from(provisioningTasks).where(eq(provisioningTasks.id, removal!.id));
    expect(done).toMatchObject({ status: "done", targetPhone: null });
    const brokerRows = await ctx.db.select().from(auditLog).where(eq(auditLog.entityId, brokerId));
    expect(brokerRows.map((row) => row.action)).toEqual(["broker.deleted"]);
    const taskRows = await ctx.db.select().from(auditLog).where(eq(auditLog.entityId, removal!.id));
    expect(taskRows.map((row) => row.action).sort()).toEqual(["provisioning.ai_roster.removed", "provisioning.queued"]);
    expect(JSON.stringify([...brokerRows, ...taskRows])).not.toMatch(/Gone Broker|15615550161/);
  });

  it("backfills brokers created before the sync: adds active ones, deactivates inactive ones, and is safe to run again", async () => {
    const active = await ctx.createBroker({ name: "Backfill Active", email: "backfill.active@example.com", status: "active" });
    const inactive = await ctx.createBroker({ name: "Backfill Inactive", email: "backfill.inactive@example.com", status: "inactive" });
    const noPhone = await ctx.createBroker({ name: "Backfill Nophone", email: "backfill.nophone@example.com", status: "active" });
    await ctx.db.update(users).set({ phone: "+15615550171" }).where(eq(users.id, active.userId));
    await ctx.db.update(users).set({ phone: "+15615550172" }).where(eq(users.id, inactive.userId));
    roster.set("15615550172", { name: "Backfill Inactive", role: "broker", email: null, active: true });

    const plan = await planRosterBackfill(ctx.db);
    const byName = (name: string) => plan.entries.find((entry) => entry.name === name);
    expect(byName("Backfill Active")).toMatchObject({ action: "create" });
    expect(byName("Backfill Inactive")).toMatchObject({ action: "suspend" });
    expect(byName("Backfill Nophone")).toMatchObject({ action: null, reason: "no personal phone" });
    expect(byName("Ben Fisher")).toMatchObject({ action: null, reason: "already on the roster" });
    expect(byName("Cheryl Hazel")).toMatchObject({ action: null, reason: "already on the roster" });

    const applied = await applyRosterBackfill(ctx.db, plan, new Date());
    expect(applied.queued).toBe(plan.toQueue.length);
    await ctx.runProvisioning();
    expect(roster.get("15615550171")?.active).toBe(true);
    expect(roster.get("15615550172")?.active).toBe(false);
    expect(await aiView(ctx, owner, inactive.brokerId)).toMatchObject({ status: "suspended" });
    expect(await aiView(ctx, owner, noPhone.brokerId)).toMatchObject({ status: "not_set_up" });

    const again = await planRosterBackfill(ctx.db);
    expect(again.toQueue.map((entry) => entry.name)).toEqual([]);
  });
});

describe("the AI roster sync, when switched off", () => {
  let ctx: TestContext;
  let owner: string;

  beforeAll(async () => {
    ctx = await createTestContext({ env: { AI_ROSTER_API_URL: BOT, AI_ROSTER_API_SECRET: "roster-secret" } });
    owner = await ctx.login(OWNER.email, OWNER.password);
  });
  afterAll(async () => ctx?.close());

  it("queues nothing and never calls the bot, and shows the AI bot as not configured", async () => {
    const brokerId = await invite(ctx, owner, "Test Account", "+15615550199");
    await ctx.call("PATCH", `/v1/admin/brokers/${brokerId}`, { cookie: owner, body: { phone: "+15615550198" } });
    await setStatus(ctx, owner, brokerId, "inactive");
    await setStatus(ctx, owner, brokerId, "active");
    await ctx.runProvisioning();
    expect(await rosterTasks(ctx, brokerId)).toEqual([]);
    expect(calls).toEqual([]);
    expect(await aiView(ctx, owner, brokerId)).toMatchObject({ status: "not_configured", canRetry: false });
    const deleted = await ctx.call("DELETE", `/v1/admin/brokers/${brokerId}`, { cookie: owner, body: { confirmName: "Test Account" } });
    expect(deleted.statusCode).toBe(200);
    expect(await ctx.db.select().from(provisioningTasks).where(eq(provisioningTasks.system, "ai_roster"))).toEqual([]);
    expect(calls).toEqual([]);
    const integrations = await ctx.call("GET", "/v1/admin/integrations", { cookie: owner });
    expect((integrations.json() as { systems: { system: string; configured: boolean; problem: string | null }[] }).systems.find((system) => system.system === "ai_roster")).toMatchObject({
      configured: false,
      problem: 'AI_ROSTER_SYNC_ENABLED is not "true".',
    });
  });
});
