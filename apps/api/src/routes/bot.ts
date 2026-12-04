/**
 * File: apps/api/src/routes/bot.ts
 * Purpose: The bot-facing API the 365 Yachts AI calls (its portalBot.js): read a broker's onboarding progress, report
 * the broker's first message (which ticks off the AI agent step) and report each check-in it sent. No session cookie:
 * every request must send "Authorization: Bearer <PORTAL_BOT_API_SECRET>" (compared in constant time), and with the
 * secret unset the routes answer 503. A broker is named by their personal phone as digits only; an unknown phone or an
 * inactive broker is 404, so the bot never gets an inactive broker's data.
 *
 * Functions:
 * - registerBotRoutes(app): mounts GET /v1/bot/brokers/:phone/onboarding, POST /v1/bot/brokers/:phone/first-contact and POST /v1/bot/brokers/:phone/checkins.
 * - requireBotSecret(request): preHandler that answers 503 when PORTAL_BOT_API_SECRET is unset and 401 for a missing or wrong secret.
 */
import {
  botCheckinRequestSchema,
  botCheckinResponseSchema,
  botFirstContactRequestSchema,
  botFirstContactResponseSchema,
  botOnboardingResponseSchema,
  botPhoneParamsSchema,
  errorResponseSchema,
} from "@bp/shared";
import type { FastifyInstance, FastifyRequest } from "fastify";
import type { ZodTypeProvider } from "fastify-type-provider-zod";
import { HttpError, unauthorized } from "../errors";
import { botOnboarding, completeAiAgentStep, findBotBroker } from "../services/bot";
import { recordCheckin } from "../services/checkins";
import { bearerToken, secretsMatch } from "../services/secrets";
import { notifyOnboardingComplete } from "./broker-steps";

const errors = { 401: errorResponseSchema, 404: errorResponseSchema, 409: errorResponseSchema, 503: errorResponseSchema };

export function registerBotRoutes(app: FastifyInstance): void {
  async function requireBotSecret(request: FastifyRequest): Promise<void> {
    const expected = app.deps.env.PORTAL_BOT_API_SECRET;
    if (!expected) throw new HttpError(503, "bot_api_not_configured", "The bot API is not switched on (PORTAL_BOT_API_SECRET is not set).");
    const provided = bearerToken(request);
    if (!provided || !secretsMatch(provided, expected)) throw unauthorized("Send PORTAL_BOT_API_SECRET as Authorization: Bearer <secret>.");
  }

  const r = app.withTypeProvider<ZodTypeProvider>();

  r.get(
    "/v1/bot/brokers/:phone/onboarding",
    {
      preHandler: requireBotSecret,
      schema: {
        tags: ["bot"],
        summary: "A broker's onboarding progress, by personal phone (digits only)",
        params: botPhoneParamsSchema,
        response: { 200: botOnboardingResponseSchema, ...errors },
      },
    },
    async (request) => {
      const broker = await findBotBroker(app.deps.db, request.params.phone);
      return botOnboarding(app.deps.db, broker);
    },
  );

  r.post(
    "/v1/bot/brokers/:phone/first-contact",
    {
      preHandler: requireBotSecret,
      schema: {
        tags: ["bot"],
        summary: "The broker texted the 365 Yachts AI for the first time: tick off their AI agent step (safe to repeat)",
        params: botPhoneParamsSchema,
        body: botFirstContactRequestSchema,
        response: { 200: botFirstContactResponseSchema, 400: errorResponseSchema, ...errors },
      },
    },
    async (request) => {
      const { db, now } = app.deps;
      const broker = await findBotBroker(db, request.params.phone);
      const result = await db.transaction((tx) => completeAiAgentStep(tx, { broker, at: new Date(request.body.at), now: now() }));
      if (result.onboardingComplete) await notifyOnboardingComplete(app, request.log, broker.brokerId);
      return { ok: true as const, ...result };
    },
  );

  r.post(
    "/v1/bot/brokers/:phone/checkins",
    {
      preHandler: requireBotSecret,
      schema: {
        tags: ["bot"],
        summary: "Record a check-in the 365 Yachts AI sent (one per broker and kind; a repeat updates it)",
        params: botPhoneParamsSchema,
        body: botCheckinRequestSchema,
        response: { 200: botCheckinResponseSchema, 400: errorResponseSchema, ...errors },
      },
    },
    async (request) => {
      const { db, now } = app.deps;
      const broker = await findBotBroker(db, request.params.phone);
      const checkin = await db.transaction((tx) => recordCheckin(tx, { brokerId: broker.brokerId, report: request.body, now: now() }));
      return { ok: true as const, checkin };
    },
  );
}
