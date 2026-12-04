/**
 * File: apps/api/test/bot-routes.int.test.ts
 * Purpose: Integration tests for the bot-facing API (/v1/bot) the 365 Yachts AI calls, on a real Postgres container: the
 * bearer secret (503 when PORTAL_BOT_API_SECRET is unset, 401 when missing or wrong, no Origin check), finding a broker
 * by personal phone digits (404 for an unknown phone and for an inactive broker), the onboarding progress it returns,
 * first contact ticking off the AI agent step once (idempotent, audited "step.completed_by_bot", approved even when the
 * step needs approval, and making the broker active when it was their last step), check-in reports stored as one row per
 * broker and kind (a repeat updates it without erasing what it leaves out), the check-ins on the admin profile and the
 * warning flag on the brokers list, and the broker no longer being able to send the AI agent step by hand.
 *
 * Functions:
 * - bot(method, url, body, secret): calls the bot API as the 365 Yachts AI would (bearer secret, no cookie, no Origin).
 * - brokerWithPhone(email, phone, status): creates a broker with that personal phone and returns their ids and cookie.
 * - aiAgentStep(brokerId): the broker's AI agent step row.
 */
import { auditLog, brokerSteps, brokers, onboardingSteps, ONBOARDING_STEP_SEEDS, users } from "@bp/db";
import { AI_AGENT_STEP_KEY, type BrokerListResponse, type BrokerProfileResponse, type BrokerStatus } from "@bp/shared";
import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestContext, OWNER, type TestContext } from "./helpers/context";

const SECRET = "bot-secret-that-is-long-enough-0123456789";
let ctx: TestContext;
let unconfigured: TestContext;
let adminCookie: string;

async function bot(method: "GET" | "POST", url: string, body?: unknown, secret: string | null = SECRET, target: TestContext = ctx) {
  return target.app.inject({
    method,
    url,
    headers: secret === null ? {} : { authorization: `Bearer ${secret}` },
    ...(body !== undefined ? { payload: body as object } : {}),
  });
}

async function brokerWithPhone(email: string, phone: string, status: BrokerStatus = "onboarding") {
  const broker = await ctx.createBroker({ name: `${email.split("@")[0]} Tester`, email, status });
  await ctx.db.update(users).set({ phone }).where(eq(users.id, broker.userId));
  return broker;
}

async function aiAgentStep(brokerId: string) {
  const [row] = await ctx.db
    .select({ id: brokerSteps.id, status: brokerSteps.status, submittedAt: brokerSteps.submittedAt, reviewedBy: brokerSteps.reviewedBy })
    .from(brokerSteps)
    .innerJoin(onboardingSteps, eq(onboardingSteps.id, brokerSteps.stepId))
    .where(and(eq(brokerSteps.brokerId, brokerId), eq(onboardingSteps.key, AI_AGENT_STEP_KEY)));
  return row!;
}

beforeAll(async () => {
  ctx = await createTestContext({ env: { PORTAL_BOT_API_SECRET: SECRET, AI_AGENT_SMS_NUMBER: "+1 (954) 738-1542" } });
  unconfigured = await createTestContext();
  adminCookie = await ctx.login(OWNER.email, OWNER.password);
}, 180_000);

afterAll(async () => {
  await ctx?.close();
  await unconfigured?.close();
});

describe("bot API auth", () => {
  it("answers 503 while PORTAL_BOT_API_SECRET is unset", async () => {
    const response = await bot("GET", "/v1/bot/brokers/15550000000/onboarding", undefined, SECRET, unconfigured);
    expect(response.statusCode).toBe(503);
    expect(response.json()).toMatchObject({ error: "bot_api_not_configured" });
  });

  it("refuses a missing or wrong secret, and a session cookie is no substitute", async () => {
    await brokerWithPhone("auth@example.com", "+15615550100");
    expect((await bot("GET", "/v1/bot/brokers/15615550100/onboarding", undefined, null)).statusCode).toBe(401);
    expect((await bot("GET", "/v1/bot/brokers/15615550100/onboarding", undefined, `${SECRET}x`)).statusCode).toBe(401);
    expect((await ctx.call("GET", "/v1/bot/brokers/15615550100/onboarding", { cookie: adminCookie })).statusCode).toBe(401);
    expect((await bot("GET", "/v1/bot/brokers/15615550100/onboarding")).statusCode).toBe(200);
  });

  it("is not blocked by the browser Origin check, which only guards cookie requests", async () => {
    const response = await ctx.app.inject({
      method: "POST",
      url: "/v1/bot/brokers/15615550100/checkins",
      headers: { authorization: `Bearer ${SECRET}`, origin: "https://bot.example.com" },
      payload: { kind: "welcome_nudge", sentAt: "2026-11-10T14:00:00.000Z", escalated: false },
    });
    expect(response.statusCode).toBe(200);
  });
});

describe("finding the broker", () => {
  it("answers 404 for a phone no broker has, and for an inactive broker", async () => {
    expect((await bot("GET", "/v1/bot/brokers/19999999999/onboarding")).statusCode).toBe(404);
    await brokerWithPhone("gone@example.com", "+15615550101", "inactive");
    for (const [method, path, body] of [
      ["GET", "onboarding", undefined],
      ["POST", "first-contact", { at: "2026-11-10T14:00:00.000Z" }],
      ["POST", "checkins", { kind: "checkin_day30", sentAt: "2026-11-10T14:00:00.000Z", escalated: false }],
    ] as const) {
      const response = await bot(method, `/v1/bot/brokers/15615550101/${path}`, body);
      expect(response.statusCode).toBe(404);
      expect(JSON.stringify(response.json())).not.toContain("gone");
    }
  });

  it("matches the personal phone by digits, never the CRM phone", async () => {
    const broker = await brokerWithPhone("crm@example.com", "+1 (561) 555-0102");
    await ctx.db.update(brokers).set({ crmPhone: "+15615550199" }).where(eq(brokers.id, broker.brokerId));
    expect((await bot("GET", "/v1/bot/brokers/15615550102/onboarding")).json()).toMatchObject({ brokerId: broker.brokerId });
    expect((await bot("GET", "/v1/bot/brokers/15615550199/onboarding")).statusCode).toBe(404);
  });
});

describe("GET onboarding", () => {
  it("returns the first name, status and progress with the next step", async () => {
    const broker = await brokerWithPhone("dana@example.com", "+15615550103");
    await ctx.setStepStatus(broker.brokerId, ["start_here"], "approved");
    const response = await bot("GET", "/v1/bot/brokers/15615550103/onboarding");
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({
      brokerId: broker.brokerId,
      firstName: "dana",
      status: "onboarding",
      onboarded: false,
      currentStep: { position: 1, title: "Introducing your personal AI agent" },
      stepsDone: 1,
      stepsTotal: ONBOARDING_STEP_SEEDS.filter((step) => step.position < 100).length,
    });
  });
});

describe("POST first-contact", () => {
  it("ticks off the AI agent step once, audited, and a repeat changes nothing", async () => {
    const broker = await brokerWithPhone("eli@example.com", "+15615550104");
    const first = await bot("POST", "/v1/bot/brokers/15615550104/first-contact", { at: "2026-11-12T15:30:00.000Z" });
    expect(first.statusCode).toBe(200);
    expect(first.json()).toEqual({ ok: true, stepCompleted: true, alreadyCompleted: false, onboardingComplete: false });
    const step = await aiAgentStep(broker.brokerId);
    expect(step).toMatchObject({ status: "approved", reviewedBy: null });
    expect(step.submittedAt?.toISOString()).toBe("2026-11-12T15:30:00.000Z");

    const again = await bot("POST", "/v1/bot/brokers/15615550104/first-contact", { at: "2026-11-13T09:00:00.000Z" });
    expect(again.json()).toEqual({ ok: true, stepCompleted: false, alreadyCompleted: true, onboardingComplete: false });
    expect((await aiAgentStep(broker.brokerId)).submittedAt?.toISOString()).toBe("2026-11-12T15:30:00.000Z");
    const audits = await ctx.db.select().from(auditLog).where(and(eq(auditLog.action, "step.completed_by_bot"), eq(auditLog.entityId, step.id)));
    expect(audits).toHaveLength(1);
    expect(audits[0]).toMatchObject({ actorUserId: null, before: { status: "todo" }, after: { status: "approved" } });
  });

  it("approves the step even when an admin made it need approval, and even after the broker sent it", async () => {
    const broker = await brokerWithPhone("fay@example.com", "+15615550105");
    await ctx.db.update(onboardingSteps).set({ needsApproval: true }).where(eq(onboardingSteps.key, AI_AGENT_STEP_KEY));
    try {
      await ctx.setStepStatus(broker.brokerId, [AI_AGENT_STEP_KEY], "submitted");
      expect((await bot("POST", "/v1/bot/brokers/15615550105/first-contact", { at: "2026-11-12T15:30:00.000Z" })).json()).toMatchObject({ stepCompleted: true });
      expect((await aiAgentStep(broker.brokerId)).status).toBe("approved");
    } finally {
      await ctx.db.update(onboardingSteps).set({ needsApproval: false }).where(eq(onboardingSteps.key, AI_AGENT_STEP_KEY));
    }
  });

  it("makes the broker active when the AI agent step was the last one left", async () => {
    const broker = await brokerWithPhone("gus@example.com", "+15615550106");
    const others = ONBOARDING_STEP_SEEDS.filter((step) => step.key !== AI_AGENT_STEP_KEY).map((step) => step.key);
    await ctx.setStepStatus(broker.brokerId, others, "approved");
    const response = await bot("POST", "/v1/bot/brokers/15615550106/first-contact", { at: "2026-11-12T15:30:00.000Z" });
    expect(response.json()).toMatchObject({ stepCompleted: true, onboardingComplete: true });
    const [row] = await ctx.db.select({ status: brokers.status }).from(brokers).where(eq(brokers.id, broker.brokerId));
    expect(row!.status).toBe("active");
    expect(ctx.emailsTo("gus@example.com").map((email) => email.subject).join(" ")).toMatch(/365 broker/i);
  });

  it("refuses a time that isn't an ISO date-time", async () => {
    await brokerWithPhone("hal@example.com", "+15615550107");
    expect((await bot("POST", "/v1/bot/brokers/15615550107/first-contact", { at: "yesterday" })).statusCode).toBe(400);
  });

  it("stops the broker sending the step by hand while the AI ticks it off", async () => {
    const broker = await brokerWithPhone("ivy@example.com", "+15615550108");
    const detail = await ctx.call("GET", `/v1/me/steps/${AI_AGENT_STEP_KEY}`, { cookie: broker.cookie });
    expect(detail.json()).toMatchObject({ canSubmit: false });
    const submit = await ctx.call("POST", `/v1/me/steps/${AI_AGENT_STEP_KEY}/submit`, { cookie: broker.cookie, body: { formData: { confirmed: true } } });
    expect(submit.statusCode).toBe(409);
    expect(submit.json()).toMatchObject({ error: "completed_by_bot" });
    const me = await ctx.call("GET", "/v1/me", { cookie: broker.cookie });
    expect(me.json()).toMatchObject({ aiAgent: { smsNumber: "+19547381542", autoCompletes: true } });
  });
});

describe("POST checkins", () => {
  it("stores one row per broker and kind; a repeat fills in the reply without erasing what it leaves out", async () => {
    const broker = await brokerWithPhone("jo@example.com", "+15615550109");
    const sent = await bot("POST", "/v1/bot/brokers/15615550109/checkins", { kind: "checkin_day3", sentAt: "2026-11-15T14:00:00.000Z", replyText: null, sentiment: null, escalated: false });
    expect(sent.statusCode).toBe(200);
    const replied = await bot("POST", "/v1/bot/brokers/15615550109/checkins", { kind: "checkin_day3", sentAt: null, replyText: "  All good, thanks!  ", sentiment: "positive", escalated: false });
    expect(replied.json()).toMatchObject({ ok: true, checkin: { kind: "checkin_day3", sentAt: "2026-11-15T14:00:00.000Z", replyText: "All good, thanks!", sentiment: "positive", escalated: false } });
    await bot("POST", "/v1/bot/brokers/15615550109/checkins", { kind: "checkin_day3", escalated: true });
    await bot("POST", "/v1/bot/brokers/15615550109/checkins", { kind: "checkin_day3", escalated: false });

    const profile = (await ctx.call("GET", `/v1/admin/brokers/${broker.brokerId}`, { cookie: adminCookie })).json() as BrokerProfileResponse;
    expect(profile.checkins).toEqual([
      { kind: "checkin_day3", sentAt: "2026-11-15T14:00:00.000Z", replyText: "All good, thanks!", sentiment: "positive", escalated: true, updatedAt: expect.any(String) },
    ]);
    const audits = await ctx.db.select().from(auditLog).where(and(eq(auditLog.action, "checkin.recorded"), eq(auditLog.entityId, broker.brokerId)));
    expect(audits).toHaveLength(4);
  });

  it("refuses an unknown kind or sentiment", async () => {
    await brokerWithPhone("kai@example.com", "+15615550110");
    expect((await bot("POST", "/v1/bot/brokers/15615550110/checkins", { kind: "checkin_day7", escalated: false })).statusCode).toBe(400);
    expect((await bot("POST", "/v1/bot/brokers/15615550110/checkins", { kind: "checkin_day30", sentiment: "angry" })).statusCode).toBe(400);
  });

  it("flags a broker on the brokers list when their latest check-in was negative or escalated", async () => {
    const calm = await brokerWithPhone("lee@example.com", "+15615550111");
    const upset = await brokerWithPhone("max@example.com", "+15615550112");
    await bot("POST", "/v1/bot/brokers/15615550111/checkins", { kind: "checkin_day30", sentAt: "2026-11-20T14:00:00.000Z", replyText: "Busy but fine", sentiment: "positive", escalated: false });
    await bot("POST", "/v1/bot/brokers/15615550112/checkins", { kind: "checkin_day3", sentAt: "2026-11-01T14:00:00.000Z", replyText: "Love it", sentiment: "positive", escalated: false });
    await bot("POST", "/v1/bot/brokers/15615550112/checkins", { kind: "checkin_day30", sentAt: "2026-11-28T14:00:00.000Z", replyText: "Thinking of leaving", sentiment: "negative", escalated: false });
    const list = (await ctx.call("GET", "/v1/admin/brokers", { cookie: adminCookie })).json() as BrokerListResponse;
    const flag = (brokerId: string) => list.brokers.find((row) => row.brokerId === brokerId)?.checkinAlert;
    expect(flag(calm.brokerId)).toBe(false);
    expect(flag(upset.brokerId)).toBe(true);
  });

  it("never shows check-ins on the broker's own routes", async () => {
    const broker = await brokerWithPhone("ned@example.com", "+15615550113");
    await bot("POST", "/v1/bot/brokers/15615550113/checkins", { kind: "checkin_day3", sentAt: "2026-11-15T14:00:00.000Z", replyText: "Secret reply", sentiment: "negative", escalated: true });
    const me = await ctx.call("GET", "/v1/me", { cookie: broker.cookie });
    const steps = await ctx.call("GET", "/v1/me/steps", { cookie: broker.cookie });
    expect(me.body + steps.body).not.toContain("Secret reply");
    expect((await ctx.call("GET", `/v1/admin/brokers/${broker.brokerId}`, { cookie: broker.cookie })).statusCode).toBe(403);
  });
});
