/**
 * File: apps/api/src/services/ai-roster.ts
 * Purpose: The client for the 365 Yachts AI's roster API (the WhatsApp bot's /api/brokers), used by the provisioning
 * worker's "AI bot" system. The bot keys each entry by the broker's personal phone as digits only; POST adds an entry (or
 * reactivates an inactive one), PATCH edits one (active: true restores it), and DELETE only ever deactivates. The client
 * exists only when AI_ROSTER_SYNC_ENABLED is "true" and the bot's URL and secret are set, so test accounts never reach the bot.
 * Every failure is a ProvisioningError in plain words that says whether trying again can help.
 *
 * Functions:
 * - readAiRosterConfig(env): the bot's URL and secret when syncing is switched on and configured, or { configured: false, problem }.
 * - rosterTarget(env): the bot's URL and secret when syncing is switched on and configured, otherwise null.
 * - rosterPhone(phone): a phone number as the digits-only id the roster uses.
 * - rosterAddedAt(joinedAt, now): the broker's joining date as the ISO date-time the bot stores (noon Florida time, never later than now).
 * - rosterError(status, text): a ProvisioningError for a refused or failed roster call (retryable for 408, 429, 503 and 5xx).
 * - createAiRosterClient(target, fetchImpl): the roster client with call, add, deactivate, reactivate and testConnection.
 * - call(method, path, body): sends one request with a 10 second limit; returns { status, error } and throws only when the bot can't be reached.
 * - add(entry): POST as role "broker" with addedAt and portalBrokerId (the bot schedules its welcome nudge and check-ins from them); an entry that is already active counts as done; returns { alreadyOnRoster, reactivated }.
 * - deactivate(phone): DELETE; returns false when the bot has no entry for the phone (nothing to deactivate).
 * - reactivate(phone): PATCH active: true; returns false when the bot has no entry for the phone.
 * - testConnection(): one harmless read (GET /api/brokers) that reports how many active entries the roster has.
 */
import type { ApiEnv } from "../env";
import { isRetryableStatus, ProvisioningError } from "./provisioning/errors";

export type RosterTarget = { url: string; secret: string };
export type AiRosterConfig = { configured: true; url: string; secret: string };
export type RosterEntry = { phone: string; name: string; email: string | null; addedAt: string; portalBrokerId: string };
export type AiRosterClient = {
  add(entry: RosterEntry): Promise<{ alreadyOnRoster: boolean; reactivated: boolean }>;
  deactivate(phone: string): Promise<boolean>;
  reactivate(phone: string): Promise<boolean>;
  testConnection(): Promise<string>;
};
export type AiRosterEnv = Partial<Pick<ApiEnv, "AI_ROSTER_SYNC_ENABLED" | "AI_ROSTER_API_URL" | "AI_ROSTER_API_SECRET">>;

const ROSTER_TIMEOUT_MS = 10_000;
const ALREADY_ON_ROSTER = "already on the roster - use PATCH";

export function readAiRosterConfig(env: AiRosterEnv): AiRosterConfig | { configured: false; problem: string } {
  if (!env.AI_ROSTER_SYNC_ENABLED) return { configured: false, problem: 'AI_ROSTER_SYNC_ENABLED is not "true".' };
  const missing = (["AI_ROSTER_API_URL", "AI_ROSTER_API_SECRET"] as const).filter((name) => !env[name]);
  if (missing.length > 0) return { configured: false, problem: `Missing ${missing.join(", ")}.` };
  return { configured: true, url: env.AI_ROSTER_API_URL!, secret: env.AI_ROSTER_API_SECRET! };
}

export function rosterTarget(env: AiRosterEnv): RosterTarget | null {
  const config = readAiRosterConfig(env);
  return config.configured ? { url: config.url, secret: config.secret } : null;
}

export function rosterPhone(phone: string): string {
  return phone.replace(/\D/g, "");
}

export function rosterAddedAt(joinedAt: string, now: Date): string {
  const noonInFlorida = new Date(`${joinedAt}T17:00:00.000Z`);
  return (Number.isNaN(noonInFlorida.getTime()) || noonInFlorida > now ? now : noonInFlorida).toISOString();
}

function rosterError(status: number, text: string): ProvisioningError {
  const reason = text || `HTTP ${status}`;
  if (status === 401) return new ProvisioningError("ai_roster", "AI bot: the roster refused the secret. AI_ROSTER_API_SECRET must match the bot's ROSTER_API_SECRET.", { status });
  if (status === 503 || isRetryableStatus(status)) return new ProvisioningError("ai_roster", `AI bot: ${reason} We'll try again.`, { status, retryable: true });
  return new ProvisioningError("ai_roster", `AI bot: ${reason}`, { status });
}

export function createAiRosterClient(target: RosterTarget, fetchImpl: typeof fetch = fetch): AiRosterClient {
  async function call(method: "GET" | "POST" | "PATCH" | "DELETE", path: string, body?: unknown): Promise<{ status: number; error: string | null; payload: Record<string, unknown> | null }> {
    let response: Response;
    try {
      response = await fetchImpl(`${target.url}${path}`, {
        method,
        headers: { authorization: `Bearer ${target.secret}`, ...(body ? { "content-type": "application/json" } : {}) },
        body: body ? JSON.stringify(body) : undefined,
        signal: AbortSignal.timeout(ROSTER_TIMEOUT_MS),
      });
    } catch {
      throw new ProvisioningError("ai_roster", "AI bot: couldn't reach the roster API. We'll try again.", { retryable: true });
    }
    const payload = (await response.json().catch(() => null)) as Record<string, unknown> | null;
    if (response.ok) return { status: response.status, error: null, payload };
    return { status: response.status, error: typeof payload?.error === "string" ? payload.error : "", payload };
  }

  return {
    async add(entry) {
      const result = await call("POST", "/api/brokers", {
        phone: entry.phone,
        name: entry.name,
        role: "broker",
        email: entry.email,
        addedAt: entry.addedAt,
        portalBrokerId: entry.portalBrokerId,
      });
      if (result.error === null) return { alreadyOnRoster: false, reactivated: result.payload?.reactivated === true };
      if (result.status === 409 && result.error.includes(ALREADY_ON_ROSTER)) return { alreadyOnRoster: true, reactivated: false };
      throw rosterError(result.status, result.error);
    },
    async deactivate(phone) {
      const result = await call("DELETE", `/api/brokers/${phone}`);
      if (result.error === null) return true;
      if (result.status === 404) return false;
      throw rosterError(result.status, result.error);
    },
    async reactivate(phone) {
      const result = await call("PATCH", `/api/brokers/${phone}`, { active: true });
      if (result.error === null) return true;
      if (result.status === 404) return false;
      throw rosterError(result.status, result.error);
    },
    async testConnection() {
      const result = await call("GET", "/api/brokers");
      if (result.error !== null) throw rosterError(result.status, result.error);
      const brokers = Array.isArray(result.payload?.brokers) ? result.payload.brokers.length : 0;
      return `Connected. The roster has ${brokers} active entr${brokers === 1 ? "y" : "ies"}.`;
    },
  };
}
