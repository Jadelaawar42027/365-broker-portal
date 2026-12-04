/**
 * File: packages/shared/src/api-bot.ts
 * Purpose: The HTTP contract of the bot-facing API (/v1/bot), which the 365 Yachts AI calls with
 * "Authorization: Bearer <PORTAL_BOT_API_SECRET>". A broker is named by their personal phone as digits only (the roster
 * key, never the CRM phone). It reads a broker's onboarding progress, reports their first message to the AI (which
 * ticks off the AI agent step), and reports each check-in the AI sent with the reply it got.
 *
 * Functions:
 * - none
 */
import { z } from "zod";
import { BROKER_STATUSES, CHECKIN_KINDS, CHECKIN_SENTIMENTS } from "./constants";
import { checkinRecordSchema } from "./checkins";

const isoDateTimeSchema = z.iso.datetime({ offset: true }).describe("ISO 8601 date-time, e.g. 2026-12-04T15:00:00.000Z");

export const botPhoneParamsSchema = z.object({
  phone: z.string().trim().min(1).max(32).describe("The broker's personal phone, digits only (e.g. 18436973736)"),
});

export const botOnboardingResponseSchema = z.object({
  brokerId: z.string(),
  firstName: z.string(),
  status: z.enum(BROKER_STATUSES),
  onboarded: z.boolean().describe("True once every onboarding step is approved (the broker is active)"),
  currentStep: z.object({ position: z.number().int(), title: z.string() }).nullable().describe("The next step to do, or null when none is left to do"),
  stepsDone: z.number().int(),
  stepsTotal: z.number().int(),
});
export type BotOnboardingResponse = z.infer<typeof botOnboardingResponseSchema>;

export const botFirstContactRequestSchema = z.object({ at: isoDateTimeSchema.describe("When the bot received the broker's first message") });

export const botFirstContactResponseSchema = z.object({
  ok: z.literal(true),
  stepCompleted: z.boolean().describe("True when this call ticked off the AI agent step"),
  alreadyCompleted: z.boolean().describe("True when the step was already done (the call changed nothing)"),
  onboardingComplete: z.boolean().describe("True when this was the broker's last step, so they are now active"),
});
export type BotFirstContactResponse = z.infer<typeof botFirstContactResponseSchema>;

export const botCheckinRequestSchema = z.object({
  kind: z.enum(CHECKIN_KINDS),
  sentAt: isoDateTimeSchema.nullable().optional(),
  replyText: z.string().max(4000).nullable().optional(),
  sentiment: z.enum(CHECKIN_SENTIMENTS).nullable().optional(),
  escalated: z.boolean().optional(),
});
export type BotCheckinRequest = z.infer<typeof botCheckinRequestSchema>;

export const botCheckinResponseSchema = z.object({ ok: z.literal(true), checkin: checkinRecordSchema });
