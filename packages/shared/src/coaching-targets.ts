/**
 * File: packages/shared/src/coaching-targets.ts
 * Purpose: The fixed coaching targets admins edit (one per metric) and their change log: the API contract, the unit each
 * target is typed in and the allowed range. A target sets a metric's colour (green at target, amber within 20%,
 * red beyond), and so what's slipping and the 1:1 topic. Since coach rules v15 a results metric's target also sets its
 * points (value / target, capped at 100); behaviour points stay absolute and never use it. Shares are stored
 * as 0-1 and typed as percentages; reply time in working minutes; closed value in dollars. The API takes the typed value
 * and converts it, so the range check and the conversion happen in one place.
 *
 * Functions:
 * - targetUnit(metric): how a metric's target is typed: "minutes", "percent", "points", "count" or "dollars".
 * - targetToInput(metric, target): the stored target as the number typed in the form (0.8 becomes 80 for a percentage).
 * - targetFromInput(metric, input): the typed number as the stored target (80 becomes 0.8 for a percentage).
 * - targetRangeError(metric, input): why a typed target is out of range or not allowed, or null when it can be saved.
 * - splitRangeError(resultsPercent): why a typed score split is not allowed (a whole percentage from 0 to 100), or null.
 * - cadenceRangeError(limitDays, graceDays): why a typed follow-up cadence is not allowed (whole working days from 1 to
 *   90, grace at least the expected rhythm), or null.
 *
 * The score split (coach rules v12+) sets how much results and behaviour weigh in the score: results take
 * `resultsPercent`, behaviour the rest. It is edited on the same page and logged the same way as the targets. In the
 * targets response, `split` is null until the coach service has the score split.
 *
 * The follow-up cadence (coach rules v17+) sets, per lead tier (Buy Now, Active, Nurture, ...), the expected contact
 * rhythm and the grace limit in working days. Follow-up consistency counts time past the grace limit against a lead;
 * the rhythm is what brokers are told. `cadence` is empty until the coach service has it.
 */
import { z } from "zod";
import { coachingMetricSchema, type CoachingMetricId } from "./api-coaching";

export type TargetUnit = "minutes" | "percent" | "points" | "count" | "dollars";

const UNITS: Record<CoachingMetricId, TargetUnit> = {
  responsiveness: "minutes",
  on_time_touches: "percent",
  follow_consistency: "percent",
  promises_kept: "percent",
  next_step_coverage: "percent",
  showing_booked: "percent",
  showing_performed: "percent",
  pipeline_movement: "percent",
  call_quality: "points",
  speed_to_follow: "points",
  closes: "count",
  closed_value: "dollars",
};

const RANGES: Record<TargetUnit, { min: number; max: number; whole: boolean; text: string }> = {
  minutes: { min: 1, max: 2400, whole: true, text: "a whole number of working minutes from 1 to 2,400" },
  percent: { min: 1, max: 100, whole: false, text: "a percentage from 1 to 100" },
  points: { min: 1, max: 100, whole: false, text: "a number from 1 to 100" },
  count: { min: 1, max: 1000, whole: true, text: "a whole number from 1 to 1,000" },
  dollars: { min: 1, max: 1_000_000_000, whole: true, text: "a whole dollar amount from $1 to $1,000,000,000" },
};

export const TARGET_WINDOWS: Partial<Record<CoachingMetricId, string>> = {
  closes: "per 12 months",
  closed_value: "per 12 months",
  showing_booked: "of consulted leads, 90 days",
  showing_performed: "of booked showings, 90 days",
  pipeline_movement: "over 90 days",
  follow_consistency: "average share of each lead's 30 days within its grace limit",
  responsiveness: "in working hours",
};

export function targetUnit(metric: CoachingMetricId): TargetUnit {
  return UNITS[metric];
}

export function targetToInput(metric: CoachingMetricId, target: number): number {
  return UNITS[metric] === "percent" ? Math.round(target * 1000) / 10 : target;
}

export function targetFromInput(metric: CoachingMetricId, input: number): number {
  return UNITS[metric] === "percent" ? Math.round(input * 10) / 1000 : input;
}

export function targetRangeError(metric: CoachingMetricId, input: number): string | null {
  const r = RANGES[UNITS[metric]];
  if (!Number.isFinite(input) || input < r.min || input > r.max || (r.whole && !Number.isInteger(input))) return `Enter ${r.text}.`;
  return null;
}

export const coachingTargetSchema = z.object({
  metric: coachingMetricSchema,
  target: z.number(),
  updatedByName: z.string(),
  updatedAt: z.string(),
});
export type CoachingTarget = z.infer<typeof coachingTargetSchema>;

export const coachingTargetChangeSchema = z.object({
  metric: coachingMetricSchema,
  oldTarget: z.number().nullable(),
  newTarget: z.number(),
  changedByName: z.string(),
  changedAt: z.string(),
});
export type CoachingTargetChange = z.infer<typeof coachingTargetChangeSchema>;

export function splitRangeError(resultsPercent: number): string | null {
  if (!Number.isInteger(resultsPercent) || resultsPercent < 0 || resultsPercent > 100) return "Enter a whole percentage from 0 to 100.";
  return null;
}

export const coachingScoreSplitSchema = z.object({
  resultsPercent: z.number(),
  updatedByName: z.string(),
  updatedAt: z.string(),
});
export type CoachingScoreSplit = z.infer<typeof coachingScoreSplitSchema>;

export const coachingScoreSplitChangeSchema = z.object({
  oldResultsPercent: z.number().nullable(),
  newResultsPercent: z.number(),
  changedByName: z.string(),
  changedAt: z.string(),
});
export type CoachingScoreSplitChange = z.infer<typeof coachingScoreSplitChangeSchema>;

export const CADENCE_MAX_DAYS = 90;

export function cadenceRangeError(limitDays: number, graceDays: number): string | null {
  const whole = (n: number) => Number.isInteger(n) && n >= 1 && n <= CADENCE_MAX_DAYS;
  if (!whole(limitDays) || !whole(graceDays)) return `Enter whole working days from 1 to ${CADENCE_MAX_DAYS}.`;
  if (graceDays < limitDays) return "The grace limit can't be shorter than the expected rhythm.";
  return null;
}

export const coachingCadenceSchema = z.object({
  tier: z.string(),
  limitDays: z.number(),
  graceDays: z.number(),
  updatedByName: z.string(),
  updatedAt: z.string(),
});
export type CoachingCadence = z.infer<typeof coachingCadenceSchema>;

export const coachingCadenceChangeSchema = z.object({
  tier: z.string(),
  oldLimitDays: z.number().nullable(),
  newLimitDays: z.number(),
  oldGraceDays: z.number().nullable(),
  newGraceDays: z.number(),
  changedByName: z.string(),
  changedAt: z.string(),
});
export type CoachingCadenceChange = z.infer<typeof coachingCadenceChangeSchema>;

export const coachingCadenceBodySchema = z.object({ limitDays: z.number().finite(), graceDays: z.number().finite() });
export type CoachingCadenceBody = z.infer<typeof coachingCadenceBodySchema>;

export const coachingTargetsResponseSchema = z.object({
  targets: z.array(coachingTargetSchema),
  changes: z.array(coachingTargetChangeSchema),
  split: coachingScoreSplitSchema.nullable(),
  splitChanges: z.array(coachingScoreSplitChangeSchema),
  cadence: z.array(coachingCadenceSchema),
  cadenceChanges: z.array(coachingCadenceChangeSchema),
});
export type CoachingTargetsResponse = z.infer<typeof coachingTargetsResponseSchema>;

export const coachingTargetBodySchema = z.object({ value: z.number().finite() });
export type CoachingTargetBody = z.infer<typeof coachingTargetBodySchema>;

export const coachingScoreSplitBodySchema = z.object({ resultsPercent: z.number().finite() });
export type CoachingScoreSplitBody = z.infer<typeof coachingScoreSplitBodySchema>;
