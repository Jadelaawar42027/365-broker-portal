/**
 * File: packages/shared/src/api-coaching.ts
 * Purpose: The Coaching section's API contract (team overview, broker page, excuse decisions, Shelly's weekly pulse)
 * and the small pure helpers both the API and the web app use to label and format coaching metrics. The numbers
 * themselves come from the coach service's weekly snapshots; nothing here computes a score.
 *
 * Functions:
 * - inCoachingTable(metric): false for a metric shown only in a broker's drill-down (showing performed, coach rules v15), true otherwise.
 * - coachingMetricGroup(metric): "behaviour" or "results", the half of the score a metric belongs to.
 * - scoreSplitOf(metrics): the week's behaviour / results split in whole percent from the snapshot's metric weights, or null without weights.
 * - formatCoachingValue(metric, value): "47 min", "82%", "61" (points or a count), "1.5" (closes with a small deal counted as part of a close, coach rules v12) or "$1.2M" (closed value) for a metric value, "—" when unknown.
 * - formatCoachingTarget(metric, target): "≤ 30 min" or "≥ 85%" for a target, "—" when there is none.
 * - formatWorkMinutes(value): working minutes as "47 min" or "2.5 h", "—" when unknown.
 * - formatPoints(points): a metric's own 0-100 points as "56", "—" when unknown.
 * - windowLabel(windowDays): "90-day data" (or "12-month data" from 365 days) when a metric was measured over more than 28 days, else null.
 * - scoreBand(score, provisional): the label and tone for a broker's score ("At risk", "Needs attention", "On track", "Provisional", "No score").
 * - scoreGroup(row): "full" (a non-provisional score), "provisional" or "none" (no score).
 * - compareCoachingRows(a, b): the order brokers are listed in: full scores highest first, then provisional highest first, then no score A-Z.
 * - offTargetMetrics(metrics): every metric below its target (red or amber), largest weighted point gap first.
 * - formatOneDecimal(metric, value): a value with one decimal ("57.5", "54.1%"); minutes and money as usual.
 * - formatAgainstTarget(metric, value, target): "54% (≥ 57%)", with one decimal when rounding would hide the gap.
 * - needsOneOnOneReason(row): why a broker with a full score needs a 1:1 (every metric below target, or a drop of 10+ points), or null; provisional and no-score brokers never get one.
 * - oneOnOneTopic(metrics, focusAreas): the 1:1 topic: the first off-target metric with its playbook action when it has one, else the first focus area; null when neither.
 * - suggestedTopic(focusAreas): the topic from the first focus area and its playbook action, or null.
 */
import { z } from "zod";

export const COACHING_METRICS = [
  "speed_to_follow",
  "on_time_touches",
  "follow_consistency",
  "next_step_coverage",
  "call_quality",
  "responsiveness",
  "promises_kept",
  "showing_booked",
  "closes",
  "closed_value",
  "pipeline_movement",
  "showing_performed",
] as const;
export const coachingMetricSchema = z.enum(COACHING_METRICS);
export type CoachingMetricId = z.infer<typeof coachingMetricSchema>;

export const COACHING_METRIC_LABELS: Record<CoachingMetricId, string> = {
  speed_to_follow: "Speed to follow",
  next_step_coverage: "Next step",
  on_time_touches: "On-time touches",
  follow_consistency: "Follow-up consistency",
  responsiveness: "Reply time",
  showing_booked: "Showing booked",
  showing_performed: "Showing performed",
  call_quality: "Call quality",
  promises_kept: "Promises kept",
  pipeline_movement: "Pipeline movement",
  closes: "Closes",
  closed_value: "Closed value",
};

const BEHAVIOUR_METRICS: ReadonlySet<CoachingMetricId> = new Set([
  "speed_to_follow",
  "on_time_touches",
  "follow_consistency",
  "next_step_coverage",
  "call_quality",
  "responsiveness",
  "promises_kept",
]);

const DRILL_DOWN_ONLY: ReadonlySet<CoachingMetricId> = new Set(["showing_performed"]);

export const COACHING_TABLE_METRICS: readonly CoachingMetricId[] = COACHING_METRICS.filter((m) => !DRILL_DOWN_ONLY.has(m));

export function inCoachingTable(metric: CoachingMetricId): boolean {
  return !DRILL_DOWN_ONLY.has(metric);
}

export function coachingMetricGroup(metric: CoachingMetricId): "behaviour" | "results" {
  return BEHAVIOUR_METRICS.has(metric) ? "behaviour" : "results";
}

export function scoreSplitOf(metrics: Array<{ metric: CoachingMetricId; weight: number | null }>): { behaviour: number; results: number } | null {
  let behaviour = 0;
  let total = 0;
  for (const m of metrics) {
    if (typeof m.weight !== "number") continue;
    total += m.weight;
    if (coachingMetricGroup(m.metric) === "behaviour") behaviour += m.weight;
  }
  if (total <= 0) return null;
  const b = Math.round((behaviour / total) * 100);
  return { behaviour: b, results: 100 - b };
}

const MINUTE_METRICS: ReadonlySet<CoachingMetricId> = new Set(["responsiveness"]);
const POINT_METRICS: ReadonlySet<CoachingMetricId> = new Set(["speed_to_follow", "call_quality", "closes"]);
const MONEY_METRICS: ReadonlySet<CoachingMetricId> = new Set(["closed_value"]);
const COMPACT_USD = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", notation: "compact", maximumFractionDigits: 2 });
const BASE_WINDOW_DAYS = 28;
const YEAR_DAYS = 365;

export const coachingStatusSchema = z.enum(["green", "amber", "red", "unknown"]);
export type CoachingStatus = z.infer<typeof coachingStatusSchema>;

export const coachingWeekSchema = z.object({ weekStart: z.string(), isoWeek: z.string(), weekNumber: z.number() });
export type CoachingWeek = z.infer<typeof coachingWeekSchema>;

export const coachingEvidenceSchema = z.object({
  leadId: z.string(),
  at: z.string(),
  note: z.string(),
  ghlUrl: z.string().nullable(),
});

const metricCellSchema = z.object({
  value: z.number().nullable(),
  points: z.number().nullable(),
  weight: z.number().nullable(),
  target: z.number().nullable(),
  targetPlaceholder: z.boolean(),
  status: coachingStatusSchema,
  sample: z.number(),
  windowDays: z.number().nullable(),
  filledPoints: z.number().nullable(),
});

export const coachingOneOnOneDetailsSchema = z.object({
  lastWeek: z.object({ text: z.string(), direction: z.enum(["improving", "about the same", "getting worse"]).nullable(), stuck: z.boolean() }).nullable(),
  slipping: z.array(
    z.object({
      metric: coachingMetricSchema,
      sentence: z.string(),
      examples: z.array(z.object({ name: z.string(), text: z.string(), ghlUrl: z.string().nullable() })),
    }),
  ),
  results: z.string(),
  focus: z
    .object({
      topic: z.string(),
      question: z.string(),
      agree: z.array(z.string()),
      action: z.string().nullable(),
      source: z.enum(["behaviour", "results", "override"]),
      setBy: z.string().nullable(),
      note: z.string().nullable(),
      automaticTopic: z.string().nullable(),
      why: z.string().nullable(),
    })
    .nullable(),
  focusMessage: z.string().nullable(),
});

export const coachingTopicSourceSchema = z.object({
  source: z.enum(["behaviour", "results", "override"]),
  setBy: z.string().nullable(),
  note: z.string().nullable(),
  automaticTopic: z.string().nullable(),
});

export const topicOverrideBodySchema = z.object({
  weekStart: z.iso.date(),
  topic: z.string().trim().min(1).max(120).nullable(),
  note: z.string().trim().max(280),
});
export type TopicOverrideBody = z.infer<typeof topicOverrideBodySchema>;

export const coachingOverviewResponseSchema = z.object({
  configured: z.boolean(),
  weeks: z.array(coachingWeekSchema),
  week: coachingWeekSchema.nullable(),
  totals: z.object({
    teamScore: z.number().nullable(),
    onTimeRate: z.number().nullable(),
    medianFollowMinutes: z.number().nullable(),
    callsReviewed: z.number().nullable(),
    excusesToConfirm: z.number(),
  }),
  needsOneOnOne: z.array(
    z.object({
      brokerId: z.string(),
      name: z.string(),
      score: z.number().nullable(),
      provisional: z.boolean(),
      trend: z.number().nullable(),
      reason: z.string(),
      topic: z.string().nullable(),
      details: coachingOneOnOneDetailsSchema,
    }),
  ),
  brokers: z.array(
    z.object({
      brokerId: z.string(),
      name: z.string(),
      level: z.string(),
      tag: z.enum(["Senior", "Junior", "New"]),
      score: z.number().nullable(),
      provisional: z.boolean(),
      coverage: z.number(),
      trend: z.number().nullable(),
      metrics: z.record(coachingMetricSchema, metricCellSchema),
      focus: z.array(coachingMetricSchema),
    }),
  ),
});
export type CoachingOverviewResponse = z.infer<typeof coachingOverviewResponseSchema>;
export type CoachingOverviewBroker = CoachingOverviewResponse["brokers"][number];

export const coachingPulseSchema = z.object({
  engagement: z.number().int().min(1).max(5),
  attitude: z.number().int().min(1).max(5),
  supportNeeded: z.string(),
  reviewerName: z.string(),
  updatedAt: z.string(),
});

export const COACHING_WINDOW_LABELS: Record<CoachingMetricId, string> = {
  speed_to_follow: "28 d",
  on_time_touches: "28 d",
  follow_consistency: "30 d",
  next_step_coverage: "now",
  call_quality: "28 d",
  responsiveness: "28 d",
  promises_kept: "28 d",
  showing_booked: "90 d",
  closes: "12 mo",
  closed_value: "12 mo",
  pipeline_movement: "90 d",
  showing_performed: "90 d",
};

export const COACHING_METRIC_MEASURES: Record<CoachingMetricId, string> = {
  speed_to_follow: "After each call of a minute or more, how fast the broker followed up and whether a next contact was set (0-100 points per call, averaged).",
  on_time_touches: "Of the deadlines that fell due (first touch on a new lead, follow-up after a consultation or no-show, an agreed date, an appointment), the share met on time.",
  follow_consistency: "Every live lead is held to its tier's rhythm in working days (Buy Now 4, Active 7, Nurture 14, Low Priority, On Hold and Long Term 30). Time only counts against a lead past its grace limit; each lead scores the share of its last 30 days within grace, and this is the average. Time until a date agreed with the client does not count.",
  next_step_coverage: "Of the Buy Now, Active, Nurture and Needs More Time leads (untagged live leads count as Active), the share with an agreed next step still ahead right now.",
  call_quality: "The average AI review score of the broker's calls.",
  responsiveness: "The median working time the broker took to answer a client's message or missed call.",
  promises_kept: "Of the promises the broker made to clients that fell due, the share kept by their due date.",
  showing_booked: "Of the leads the broker consulted (a first call of a minute or more), the share that booked a showing within 90 days.",
  closes: "Deals won in the last 12 months (a deal under $150K counts as half).",
  closed_value: "The value of the deals won in the last 12 months.",
  pipeline_movement: "Of the open 365 leads with a deal, the share that moved forward a pipeline stage in the last 90 days.",
  showing_performed: "Of the booked showings dated in the last 90 days, the share that actually happened.",
};

export const coachingLeadRowSchema = z.object({
  leadId: z.string(),
  name: z.string().nullable(),
  ghlUrl: z.string().nullable(),
  note: z.string(),
  reason: z.string().nullable(),
});
export type CoachingLeadRow = z.infer<typeof coachingLeadRowSchema>;

export const coachingMetricDetailResponseSchema = z.object({
  broker: z.object({ brokerId: z.string(), name: z.string() }),
  week: coachingWeekSchema,
  metric: coachingMetricSchema,
  label: z.string(),
  measures: z.string(),
  window: z.string(),
  value: z.number().nullable(),
  numerator: z.number().nullable(),
  denominator: z.number().nullable(),
  sample: z.number(),
  minSample: z.number().nullable(),
  target: z.number().nullable(),
  status: coachingStatusSchema,
  filled: z.object({ points: z.number(), from: z.enum(["team_median", "fixed"]) }).nullable(),
  available: z.boolean(),
  missed: z.array(coachingLeadRowSchema),
  met: z.array(coachingLeadRowSchema),
  excluded: z.array(coachingLeadRowSchema),
});
export type CoachingMetricDetailResponse = z.infer<typeof coachingMetricDetailResponseSchema>;

export const coachingBrokerResponseSchema = z.object({
  configured: z.boolean(),
  weeks: z.array(coachingWeekSchema),
  week: coachingWeekSchema.nullable(),
  broker: z.object({ brokerId: z.string(), name: z.string(), level: z.string(), status: z.string() }),
  snapshot: z
    .object({ score: z.number().nullable(), provisional: z.boolean(), coverage: z.number(), trend: z.number().nullable() })
    .nullable(),
  focusAreas: z.array(
    z.object({
      metric: coachingMetricSchema,
      value: z.number().nullable(),
      points: z.number().nullable(),
      target: z.number().nullable(),
      targetPlaceholder: z.boolean(),
      status: coachingStatusSchema,
      action: z.string().nullable(),
      evidence: z.array(coachingEvidenceSchema),
    }),
  ),
  metrics: z.array(
    z.object({
      metric: coachingMetricSchema,
      value: z.number().nullable(),
      points: z.number().nullable(),
      weight: z.number().nullable(),
      target: z.number().nullable(),
      targetPlaceholder: z.boolean(),
      status: coachingStatusSchema,
      sample: z.number(),
      windowDays: z.number().nullable(),
      detail: z.record(z.string(), z.number().nullable()).nullable(),
      history: z.array(z.number().nullable()),
      filledPoints: z.number().nullable(),
      filledFrom: z.enum(["team_median", "fixed"]).nullable(),
    }),
  ),
  excuses: z.array(
    z.object({
      momentKey: z.string(),
      leadId: z.string(),
      dueAt: z.string(),
      dueReason: z.string(),
      reason: z.string().nullable(),
      quote: z.string().nullable(),
      sourceKind: z.string().nullable(),
      needsConfirmation: z.boolean(),
      decision: z.enum(["confirm", "reject"]).nullable(),
      decidedBy: z.string().nullable(),
      ghlUrl: z.string().nullable(),
    }),
  ),
  staleActive: z.array(
    z.object({
      leadId: z.string(),
      name: z.string().nullable(),
      priority: z.string().nullable(),
      days: z.number(),
      lastContactAt: z.string().nullable(),
      ghlUrl: z.string().nullable(),
    }),
  ),
  topic: z.string().nullable(),
  topicSource: coachingTopicSourceSchema.nullable(),
  context: z.record(z.string(), z.number().nullable()),
  pulse: coachingPulseSchema.nullable(),
  history: z.array(
    z.object({ weekStart: z.string(), isoWeek: z.string(), topic: z.string().nullable(), topicSource: coachingTopicSourceSchema.nullable(), pulse: coachingPulseSchema.nullable() }),
  ),
});
export type CoachingBrokerResponse = z.infer<typeof coachingBrokerResponseSchema>;

export const excuseDecisionBodySchema = z.object({
  momentKey: z.string().min(1).max(300),
  decision: z.enum(["confirm", "reject"]),
});
export type ExcuseDecisionBody = z.infer<typeof excuseDecisionBodySchema>;

export const pulseBodySchema = z.object({
  weekStart: z.iso.date(),
  engagement: z.number().int().min(1).max(5),
  attitude: z.number().int().min(1).max(5),
  supportNeeded: z.string().trim().max(2000),
});
export type PulseBody = z.infer<typeof pulseBodySchema>;

export function formatCoachingValue(metric: CoachingMetricId, value: number | null): string {
  if (value === null) return "—";
  if (MINUTE_METRICS.has(metric)) return formatWorkMinutes(value);
  if (MONEY_METRICS.has(metric)) return COMPACT_USD.format(value);
  if (metric === "closes" && !Number.isInteger(value)) return String(Math.round(value * 10) / 10);
  if (POINT_METRICS.has(metric)) return String(Math.round(value));
  return `${Math.round(value * 100)}%`;
}

export function formatWorkMinutes(value: number | null): string {
  if (value === null) return "—";
  return value >= 120 ? `${Math.round(value / 6) / 10} h` : `${Math.round(value)} min`;
}

export function formatPoints(points: number | null): string {
  return points === null ? "—" : String(Math.round(points));
}

export function windowLabel(windowDays: number | null): string | null {
  if (windowDays === null || windowDays <= BASE_WINDOW_DAYS) return null;
  return windowDays >= YEAR_DAYS ? "12-month data" : `${windowDays}-day data`;
}

export function formatCoachingTarget(metric: CoachingMetricId, target: number | null): string {
  if (target === null) return "—";
  return `${MINUTE_METRICS.has(metric) ? "≤" : "≥"} ${formatCoachingValue(metric, target)}`;
}

export function scoreBand(score: number | null, provisional: boolean): { label: string; tone: "success" | "warning" | "danger" | "neutral" } {
  if (score === null) return { label: "No score", tone: "neutral" };
  if (provisional) return { label: "Provisional", tone: "neutral" };
  if (score >= 80) return { label: "On track", tone: "success" };
  if (score >= 65) return { label: "Needs attention", tone: "warning" };
  return { label: "At risk", tone: "danger" };
}

type ScoredRow = { score: number | null; provisional: boolean; name: string };

export function scoreGroup(row: { score: number | null; provisional: boolean }): "full" | "provisional" | "none" {
  if (row.score === null) return "none";
  return row.provisional ? "provisional" : "full";
}

const GROUP_ORDER = { full: 0, provisional: 1, none: 2 } as const;

export function compareCoachingRows(a: ScoredRow, b: ScoredRow): number {
  const ga = scoreGroup(a);
  const gb = scoreGroup(b);
  if (ga !== gb) return GROUP_ORDER[ga] - GROUP_ORDER[gb];
  if (ga === "none") return a.name.localeCompare(b.name);
  return b.score! - a.score! || a.name.localeCompare(b.name);
}

type MetricCellLike = { status: CoachingStatus; value: number | null; target?: number | null; points?: number | null; weight?: number | null };

export function offTargetMetrics(metrics: Partial<Record<CoachingMetricId, MetricCellLike>>): CoachingMetricId[] {
  const gap = (m: CoachingMetricId) => {
    const c = metrics[m]!;
    return typeof c.points === "number" && typeof c.weight === "number" ? c.weight * (100 - c.points) : -1;
  };
  const severity = (m: CoachingMetricId) => (metrics[m]!.status === "red" ? 0 : 1);
  return COACHING_TABLE_METRICS.filter((m) => metrics[m]?.status === "red" || metrics[m]?.status === "amber").sort(
    (a, b) => gap(b) - gap(a) || severity(a) - severity(b) || COACHING_TABLE_METRICS.indexOf(a) - COACHING_TABLE_METRICS.indexOf(b),
  );
}

function formatOneDecimal(metric: CoachingMetricId, value: number): string {
  if (MINUTE_METRICS.has(metric) || MONEY_METRICS.has(metric)) return formatCoachingValue(metric, value);
  if (POINT_METRICS.has(metric)) return (Math.round(value * 10) / 10).toFixed(1);
  return `${(Math.round(value * 1000) / 10).toFixed(1)}%`;
}

export function formatAgainstTarget(metric: CoachingMetricId, value: number | null, target: number | null): string {
  let shown = formatCoachingValue(metric, value);
  let goal = formatCoachingTarget(metric, target);
  if (value !== null && target !== null && shown === formatCoachingValue(metric, target)) {
    shown = formatOneDecimal(metric, value);
    goal = `${MINUTE_METRICS.has(metric) ? "≤" : "≥"} ${formatOneDecimal(metric, target)}`;
  }
  return target === null ? shown : `${shown} (${goal})`;
}

export function needsOneOnOneReason(row: {
  score: number | null;
  provisional: boolean;
  trend: number | null;
  metrics: Partial<Record<CoachingMetricId, MetricCellLike>>;
}): string | null {
  if (scoreGroup(row) !== "full") return null;
  const below = offTargetMetrics(row.metrics);
  if (below.length) {
    return `Off target: ${below.map((m) => `${COACHING_METRIC_LABELS[m].toLowerCase()} ${formatAgainstTarget(m, row.metrics[m]?.value ?? null, row.metrics[m]?.target ?? null)}`).join(", ")}`;
  }
  if (row.trend !== null && row.trend <= -10) return `Score down ${Math.abs(Math.round(row.trend))} points on the 4-week average`;
  return null;
}

export function oneOnOneTopic(
  metrics: Partial<Record<CoachingMetricId, MetricCellLike>>,
  focusAreas: Array<{ metric: CoachingMetricId; action: string | null }>,
): string | null {
  const first = offTargetMetrics(metrics)[0];
  if (!first) return suggestedTopic(focusAreas);
  const action = focusAreas.find((f) => f.metric === first)?.action ?? null;
  return action ? `${COACHING_METRIC_LABELS[first]}: ${action}` : COACHING_METRIC_LABELS[first];
}

export function suggestedTopic(focusAreas: Array<{ metric: CoachingMetricId; action: string | null }>): string | null {
  const first = focusAreas[0];
  if (!first) return null;
  const label = COACHING_METRIC_LABELS[first.metric];
  return first.action ? `${label}: ${first.action}` : label;
}
