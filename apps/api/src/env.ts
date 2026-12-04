/**
 * File: apps/api/src/env.ts
 * Purpose: Validates the API's environment variables with Zod and gives the rest of the code a typed config.
 * Required secrets have no defaults, so a misconfigured deploy fails at start-up instead of at the first request.
 * The Google Workspace and GoHighLevel variables (phase H2) are optional here; services/provisioning/config.ts checks
 * them and treats a system with missing or malformed values as not configured instead of refusing to start.
 * GOOGLE_STARTING_PASSWORD, when set, is the first password every new 365 email gets (at least 8 characters).
 * The WhatsApp help contact defaults to the 365 Yachts AI; an empty SUPPORT_WHATSAPP_NUMBER hides the help buttons.
 * AI_ROSTER_SYNC_ENABLED is off unless it is exactly "true"; only then (and with AI_ROSTER_API_URL and AI_ROSTER_API_SECRET
 * set) does the provisioning queue keep the 365 Yachts AI's roster in step with each broker (the "AI bot" system).
 * Lead matching: ANTHROPIC_API_KEY turns on persona-tag extraction and Claude's background-fit judgement (MATCH_MODEL picks
 * the model), MATCH_API_KEY is the key the 365 Yachts AI sends to POST /api/match (unset turns the route off).
 * The 365 Yachts AI's own API calls (/v1/bot) need PORTAL_BOT_API_SECRET (unset turns those routes off with 503, and the
 * AI agent step then keeps its confirm box); AI_AGENT_SMS_NUMBER (E.164) is the number the AI agent step texts. And
 * HEALTH_SOURCE picks where broker health comes from: none (default), mock (fake scores, refused in production) or coach,
 * which reads coach-api's snapshot tables over COACH_DATABASE_URL (the read-only coach_portal role); without it health is null.
 *
 * Functions:
 * - loadApiEnv(source): parses source (defaults to process.env) and returns the typed config; throws listing every invalid variable.
 */
import { DEFAULT_SUPPORT_CONTACT, isValidE164 } from "@bp/shared";
import { z } from "zod";
import { DEFAULT_MATCH_MODEL } from "./services/match/claude";

const optionalString = z
  .string()
  .trim()
  .optional()
  .transform((value) => (value ? value : undefined));

const apiEnvSchema = z
  .object({
    NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
    API_HOST: z.string().default("0.0.0.0"),
    PORT: z.coerce.number().int().min(1).max(65535).default(4000),
    LOG_LEVEL: z.enum(["fatal", "error", "warn", "info", "debug", "trace", "silent"]).default("info"),
    DATABASE_URL: z.string().min(1, "is required"),
    WEB_ORIGIN: z.url().default("http://localhost:3000").transform((value) => value.replace(/\/+$/, "")),
    BETTER_AUTH_SECRET: z.string().min(32, "must be at least 32 characters (openssl rand -base64 32)"),
    S3_ENDPOINT: optionalString,
    S3_REGION: z.string().default("us-east-1"),
    S3_BUCKET: z.string().min(1, "is required"),
    S3_ACCESS_KEY_ID: z.string().min(1, "is required"),
    S3_SECRET_ACCESS_KEY: z.string().min(1, "is required"),
    S3_FORCE_PATH_STYLE: z
      .enum(["true", "false"])
      .default("false")
      .transform((value) => value === "true"),
    STORAGE_UPLOAD_MODE: z.enum(["direct", "proxy"]).default("direct"),
    RESEND_API_KEY: optionalString,
    EMAIL_FROM: z.string().default("365 Yachts <onboarding@365yachts.org>"),
    SUPPORT_CONTACT_NAME: z.string().trim().min(1).default(DEFAULT_SUPPORT_CONTACT.name),
    SUPPORT_WHATSAPP_NUMBER: z.string().trim().default(DEFAULT_SUPPORT_CONTACT.whatsappNumber),
    EMAIL_OUTBOX_DIR: optionalString,
    GOOGLE_SERVICE_ACCOUNT_JSON: optionalString,
    GOOGLE_ADMIN_SUBJECT: optionalString,
    GOOGLE_DOMAIN: optionalString,
    GOOGLE_ORG_UNIT: optionalString,
    GOOGLE_STARTING_PASSWORD: z
      .string()
      .min(8, "must be at least 8 characters (Google's minimum)")
      .optional()
      .or(z.literal("").transform(() => undefined)),
    GHL_AGENCY_TOKEN: optionalString,
    GHL_COMPANY_ID: optionalString,
    GHL_LOCATION_ID: optionalString,
    COACHING_BROKER_VIEW: z
      .string()
      .trim()
      .optional()
      .transform((value) => value === "true"),
    PROVISIONING_WORKER: z.enum(["on", "off"]).default("on"),
    PROVISIONING_MODE: z.enum(["live", "dry-run"]).default("live"),
    AI_ROSTER_SYNC_ENABLED: z
      .string()
      .trim()
      .optional()
      .transform((value) => value === "true"),
    AI_ROSTER_API_URL: z
      .url()
      .optional()
      .or(z.literal("").transform(() => undefined))
      .transform((value) => value?.replace(/\/+$/, "")),
    AI_ROSTER_API_SECRET: optionalString,
    ANTHROPIC_API_KEY: optionalString,
    MATCH_MODEL: z
      .string()
      .trim()
      .optional()
      .transform((value) => value || DEFAULT_MATCH_MODEL),
    MATCH_API_KEY: z
      .string()
      .trim()
      .min(24, "must be at least 24 characters (openssl rand -hex 24)")
      .optional()
      .or(z.literal("").transform(() => undefined)),
    PORTAL_BOT_API_SECRET: z
      .string()
      .trim()
      .min(24, "must be at least 24 characters (openssl rand -hex 24)")
      .optional()
      .or(z.literal("").transform(() => undefined)),
    AI_AGENT_SMS_NUMBER: z
      .string()
      .trim()
      .optional()
      .transform((value) => (value ? value.replace(/[\s().-]/g, "") : undefined))
      .pipe(z.string().refine(isValidE164, "must be an E.164 number like +19547381542").optional()),
    HEALTH_SOURCE: z
      .string()
      .trim()
      .optional()
      .transform((value) => value || "none")
      .pipe(z.enum(["none", "mock", "coach"])),
    COACH_DATABASE_URL: optionalString,
    COMPANY_SIGNER_EMAIL: z
      .string()
      .trim()
      .toLowerCase()
      .pipe(z.email("must be the email of the owner or admin who signs for 365 Yachts"))
      .optional()
      .or(z.literal("").transform(() => undefined)),
  })
  .refine((env) => env.NODE_ENV !== "production" || env.WEB_ORIGIN.startsWith("https://"), {
    path: ["WEB_ORIGIN"],
    message: "must use https in production",
  })
  .refine((env) => env.NODE_ENV !== "production" || !env.EMAIL_OUTBOX_DIR, {
    path: ["EMAIL_OUTBOX_DIR"],
    message: "is for local development and tests only",
  })
  .refine((env) => env.NODE_ENV !== "production" || env.HEALTH_SOURCE !== "mock", {
    path: ["HEALTH_SOURCE"],
    message: "mock is for local development and tests only",
  });

export type ApiEnv = z.infer<typeof apiEnvSchema>;

export function loadApiEnv(source: NodeJS.ProcessEnv = process.env): ApiEnv {
  const result = apiEnvSchema.safeParse(source);
  if (!result.success) {
    const problems = result.error.issues
      .map((issue) => `${issue.path.join(".")}: ${issue.message}`)
      .join("; ");
    throw new Error(`Invalid API environment: ${problems}`);
  }
  return result.data;
}
