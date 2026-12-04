/**
 * File: packages/shared/src/sms.ts
 * Purpose: Builds sms: links that open the phone's messages app with a number and a pre-filled message. The AI agent
 * step uses one to text the 365 Yachts AI (AI_AGENT_SMS_NUMBER) the broker's hello message; SMS is the AI's main channel.
 *
 * Functions:
 * - normalizeSmsNumber(value): the number in E.164 form (+ and 8-15 digits, spaces and punctuation removed), or null.
 * - buildSmsLink(input): sms:+<number>?&body=<encoded message>, or null when the number is missing or invalid.
 * - buildAiAgentSmsLink(input): an sms: link to the AI agent's number with the broker's hello message.
 */
import { isValidE164 } from "./contact";
import { buildAiAgentMessage } from "./whatsapp";

export function normalizeSmsNumber(value: string | null | undefined): string | null {
  const compact = (value ?? "").trim().replace(/[\s().-]/g, "");
  return compact && isValidE164(compact) ? compact : null;
}

export function buildSmsLink(input: { number: string | null | undefined; message: string }): string | null {
  const number = normalizeSmsNumber(input.number);
  if (!number) return null;
  return `sms:${number}?&body=${encodeURIComponent(input.message)}`;
}

export function buildAiAgentSmsLink(input: { number: string | null | undefined; brokerName?: string | null }): string | null {
  return buildSmsLink({ number: input.number, message: buildAiAgentMessage(input) });
}
