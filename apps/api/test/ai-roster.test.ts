/**
 * File: apps/api/test/ai-roster.test.ts
 * Purpose: Unit tests for the 365 Yachts AI roster client: it stays off unless AI_ROSTER_SYNC_ENABLED is exactly "true" with
 * the bot's URL and secret set (and the provisioning config then shows "Not configured"), it sends the bot's exact
 * requests (POST to add, with addedAt and portalBrokerId, DELETE to deactivate, PATCH active: true to restore, GET to test), treats "already on the roster"
 * as done and a missing entry as "nothing there", and turns every other answer into a ProvisioningError that retries only
 * when trying again can help.
 *
 * Functions:
 * - envWith(overrides): a parsed API config with the required variables plus the given ones.
 * - stubBot(status, body): a fetch stand-in that answers with that status and body and records every call.
 * - client(fetchImpl): a roster client for the test bot.
 */
import { describe, expect, it } from "vitest";
import { loadApiEnv } from "../src/env";
import { createAiRosterClient, readAiRosterConfig, rosterAddedAt, rosterPhone, rosterTarget } from "../src/services/ai-roster";
import { readIntegrationConfig } from "../src/services/provisioning/config";
import { ProvisioningError } from "../src/services/provisioning/errors";
import { createIntegrations, isConfigured } from "../src/services/provisioning/integrations";

const BOT = "https://bot.example.com";
const required = {
  DATABASE_URL: "postgres://bp:bp@localhost:5432/broker_portal",
  BETTER_AUTH_SECRET: "x".repeat(32),
  S3_BUCKET: "broker-files",
  S3_ACCESS_KEY_ID: "key",
  S3_SECRET_ACCESS_KEY: "secret",
};
const configured = { AI_ROSTER_API_URL: `${BOT}/`, AI_ROSTER_API_SECRET: "roster-secret" };
const enabled = { ...configured, AI_ROSTER_SYNC_ENABLED: "true" };
const entry = {
  phone: "16159483641",
  name: "Charlie Seitz",
  email: "charlie@365yachts.org",
  addedAt: "2026-11-05T17:00:00.000Z",
  portalBrokerId: "6f1c2c43-1a7f-4a52-9a3e-1d9b6c7e2f10",
};

function envWith(overrides: Record<string, string>) {
  return loadApiEnv({ ...required, ...overrides });
}

function stubBot(status: number, body: unknown = {}) {
  const calls: { url: string; method: string; headers: Record<string, string>; body: unknown }[] = [];
  const fetchImpl = (async (url: string, init: RequestInit) => {
    calls.push({ url, method: init.method ?? "GET", headers: init.headers as Record<string, string>, body: init.body ? JSON.parse(String(init.body)) : null });
    return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
  }) as unknown as typeof fetch;
  return { calls, fetchImpl };
}

function client(fetchImpl: typeof fetch) {
  return createAiRosterClient({ url: BOT, secret: "roster-secret" }, fetchImpl);
}

describe("the roster gate", () => {
  it("is off unless the switch is exactly true and the bot's URL and secret are set", () => {
    expect(rosterTarget(envWith(configured))).toBeNull();
    for (const value of ["", "false", "TRUE", "1", "yes"]) {
      expect(rosterTarget(envWith({ ...configured, AI_ROSTER_SYNC_ENABLED: value }))).toBeNull();
    }
    expect(rosterTarget(envWith({ ...enabled, AI_ROSTER_API_URL: "" }))).toBeNull();
    expect(rosterTarget(envWith({ ...enabled, AI_ROSTER_API_SECRET: "" }))).toBeNull();
    expect(rosterTarget(envWith(enabled))).toEqual({ url: BOT, secret: "roster-secret" });
  });

  it("says why the sync is off, and the AI bot system is then not configured", () => {
    expect(readAiRosterConfig(envWith(configured))).toEqual({ configured: false, problem: 'AI_ROSTER_SYNC_ENABLED is not "true".' });
    expect(readAiRosterConfig(envWith({ ...enabled, AI_ROSTER_API_SECRET: "" }))).toEqual({ configured: false, problem: "Missing AI_ROSTER_API_SECRET." });
    const off = createIntegrations(envWith(configured));
    expect(off.aiRoster).toBeNull();
    expect(isConfigured(off, "ai_roster")).toBe(false);
    const on = createIntegrations(envWith(enabled));
    expect(isConfigured(on, "ai_roster")).toBe(true);
  });

  it("is not switched on by provisioning dry-run mode", () => {
    expect(readIntegrationConfig(envWith({ ...configured, PROVISIONING_MODE: "dry-run" })).ai_roster.configured).toBe(false);
    expect(readIntegrationConfig(envWith({ ...enabled, PROVISIONING_MODE: "dry-run" })).ai_roster.configured).toBe(true);
  });

  it("turns a phone into the roster's digits-only id", () => {
    expect(rosterPhone("+1 (615) 948-3641")).toBe("16159483641");
  });

  it("sends the joining date as noon Florida time, never in the future", () => {
    const now = new Date("2026-12-04T15:00:00.000Z");
    expect(rosterAddedAt("2026-11-05", now)).toBe("2026-11-05T17:00:00.000Z");
    expect(rosterAddedAt("2026-12-04", now)).toBe(now.toISOString());
    expect(rosterAddedAt("2027-01-10", now)).toBe(now.toISOString());
  });
});

describe("the roster client", () => {
  it("adds a broker with the bearer secret as role broker", async () => {
    const bot = stubBot(201, { broker: {}, reactivated: false });
    await expect(client(bot.fetchImpl).add(entry)).resolves.toEqual({ alreadyOnRoster: false, reactivated: false });
    expect(bot.calls).toEqual([
      {
        url: `${BOT}/api/brokers`,
        method: "POST",
        headers: { authorization: "Bearer roster-secret", "content-type": "application/json" },
        body: {
          phone: "16159483641",
          name: "Charlie Seitz",
          role: "broker",
          email: "charlie@365yachts.org",
          addedAt: "2026-11-05T17:00:00.000Z",
          portalBrokerId: "6f1c2c43-1a7f-4a52-9a3e-1d9b6c7e2f10",
        },
      },
    ]);
  });

  it("reports a re-added inactive entry as reactivated, and an active one as already on the roster", async () => {
    await expect(client(stubBot(200, { broker: {}, reactivated: true }).fetchImpl).add(entry)).resolves.toEqual({ alreadyOnRoster: false, reactivated: true });
    const already = stubBot(409, { error: "This phone is already on the roster - use PATCH to edit it." });
    await expect(client(already.fetchImpl).add(entry)).resolves.toEqual({ alreadyOnRoster: true, reactivated: false });
  });

  it("fails without retrying when the bot refuses the entry, the secret or the input", async () => {
    for (const [status, error] of [
      [409, '"Charlie Seitz" is already on the roster under 1999.'],
      [400, "role must be one of: leadership, broker, setter"],
      [401, "Unauthorized"],
    ] as const) {
      const failure = await client(stubBot(status, { error }).fetchImpl).add(entry).catch((caught: unknown) => caught);
      expect(failure).toBeInstanceOf(ProvisioningError);
      expect(failure).toMatchObject({ system: "ai_roster", status, retryable: false });
    }
    await expect(client(stubBot(401, { error: "Unauthorized" }).fetchImpl).add(entry)).rejects.toThrow("ROSTER_API_SECRET");
  });

  it("retries when the bot is down, disabled, busy or unreachable", async () => {
    for (const status of [500, 503, 429]) {
      await expect(client(stubBot(status, { error: "Couldn't save to the database." }).fetchImpl).add(entry)).rejects.toMatchObject({ retryable: true, status });
    }
    const unreachable = (async () => {
      throw new Error("connect ECONNREFUSED");
    }) as unknown as typeof fetch;
    await expect(client(unreachable).deactivate("16159483641")).rejects.toMatchObject({ system: "ai_roster", retryable: true });
  });

  it("deactivates with DELETE (never a real delete) and reports a missing entry", async () => {
    const bot = stubBot(200, { broker: {} });
    await expect(client(bot.fetchImpl).deactivate("16159483641")).resolves.toBe(true);
    expect(bot.calls).toEqual([expect.objectContaining({ url: `${BOT}/api/brokers/16159483641`, method: "DELETE", body: null })]);
    await expect(client(stubBot(200, { broker: {}, alreadyInactive: true }).fetchImpl).deactivate("16159483641")).resolves.toBe(true);
    await expect(client(stubBot(404, { error: "No roster entry with that phone." }).fetchImpl).deactivate("16159483641")).resolves.toBe(false);
  });

  it("restores with PATCH active: true and reports a missing entry", async () => {
    const bot = stubBot(200, { broker: {} });
    await expect(client(bot.fetchImpl).reactivate("16159483641")).resolves.toBe(true);
    expect(bot.calls).toEqual([expect.objectContaining({ url: `${BOT}/api/brokers/16159483641`, method: "PATCH", body: { active: true } })]);
    await expect(client(stubBot(404, { error: "No roster entry with that phone." }).fetchImpl).reactivate("16159483641")).resolves.toBe(false);
  });

  it("tests the connection with one read", async () => {
    const bot = stubBot(200, { brokers: [{}, {}, {}], rosterSource: "database" });
    await expect(client(bot.fetchImpl).testConnection()).resolves.toBe("Connected. The roster has 3 active entries.");
    expect(bot.calls).toEqual([expect.objectContaining({ url: `${BOT}/api/brokers`, method: "GET" })]);
  });
});
