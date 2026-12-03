/**
 * File: apps/api/src/services/coaching/store.ts
 * Purpose: Reads and writes the coach service's tables (schema "coach") over the same coach_portal connection the lead
 * matching health adapter uses (app.deps.coachDb, opened once from COACH_DATABASE_URL). It stays inside coach_portal's
 * grants: SELECT on coach.weekly_snapshot, config, excuse_checks and excuse_decisions, SELECT (id, name) on coach.leads, INSERT on excuse_decisions,
 * INSERT/UPDATE on manager_pulse, SELECT and UPDATE (target and who/when) on metric_targets, SELECT/INSERT on
 * metric_target_changes, SELECT and UPDATE (results percent and who/when) on score_split, SELECT/INSERT on
 * score_split_changes, SELECT and UPDATE (limit, grace and who/when) on consistency_cadence, SELECT/INSERT on
 * consistency_cadence_changes and SELECT/INSERT on topic_overrides (append-only); nothing in the portal's own schema. Every query is a postgres.js tagged template
 * on that connection's client, so values are always sent as parameters; dates are sent as ISO strings cast to
 * timestamptz, because the Drizzle driver leaves postgres.js without a Date serializer.
 *
 * Functions:
 * - createCoachStore(coachDb): returns the store on top of the shared coach_portal connection (it opens and closes nothing).
 * - weeks(): the snapshot weeks available, newest first (up to 26).
 * - snapshots(weekStart): every broker's frozen snapshot for one week.
 * - brokerHistory(brokerId, upToWeekStart, count): one broker's snapshots up to a week, newest first.
 * - playbook(): the active coach rules' playbook (coaching text per metric).
 * - leadNames(leadIds): the display names of the given leads (id and name only).
 * - excusesToConfirm(): broker-note-only excuses that have no decision yet.
 * - excuses(brokerId, from, to): one broker's excused misses due between two dates, with the latest decision.
 * - excuseBroker(momentKey): the broker an excused miss belongs to, or null.
 * - decideExcuse(input): records Shelly's confirm or reject (append-only).
 * - pulse(brokerId, weekStart): Shelly's pulse for a broker and week, or null.
 * - pulses(brokerId): every pulse for a broker, newest first.
 * - savePulse(input): creates or updates the pulse for a broker and week.
 * - targets(): every metric's fixed target with who changed it last and when.
 * - targetChanges(limit): the target change log, newest first.
 * - setTarget(input): changes one metric's target and logs the change in one transaction; returns the old target, or
 *   null (nothing changed) when the metric has no target row.
 * - scoreSplit(): the behaviour / results score split with who changed it last and when, or null before coach rules v12
 *   (no score_split table yet).
 * - scoreSplitChanges(limit): the score split change log, newest first (empty before rules v12).
 * - setScoreSplit(input): changes the results percent and logs the change in one transaction; returns the old percent, or
 *   null when there is no split row.
 * - cadence(): every lead tier's follow-up cadence (expected rhythm and grace limit, working days) with who changed it
 *   last and when, in the coach's order, or empty before coach rules v17 (no consistency_cadence table yet).
 * - cadenceChanges(limit): the cadence change log, newest first (empty before rules v17).
 * - setCadence(input): changes one tier's rhythm and grace limit and logs the change in one transaction; returns the old
 *   values, or null when the tier has no cadence row.
 * - topicOverrides(weekStarts, brokerId): the newest 1:1 topic override per broker and week for the given weeks (one broker or all).
 * - brokerTopicOverrides(brokerId): the newest override per week for one broker.
 * - setTopicOverride(input): appends an override for a broker and week (topic null clears it).
 */
import type { Database } from "@bp/db";

export type SnapshotRow = {
  brokerId: string;
  weekStart: string;
  isoWeek: string;
  score: number | null;
  coverage: number;
  provisional: boolean;
  metrics: Record<
    string,
    {
      value: number | null;
      points?: number | null;
      weight?: number | null;
      target: number | null;
      target_placeholder?: boolean;
      status: string;
      sample: number;
      numerator?: number | null;
      denominator?: number | null;
      window_days?: number | null;
      detail?: Record<string, number | null>;
      evidence?: Array<{ leadId: string; at: string; note: string; facts?: Record<string, string | number | boolean | null> }>;
      stale?: Array<{ leadId: string; priority: string | null; lastContactAt: string | null; days: number }>;
      filled_points?: number;
      filled_from?: "team_median" | "fixed";
      leads?: Array<{ leadId: string; outcome: "met" | "missed" | "excluded"; note: string; reason?: string }>;
      min_sample?: number | null;
    }
  >;
  focusAreas: Array<{ metric: string; action?: string | null; evidence?: Array<{ leadId: string; at: string; note: string }> }>;
  trend: Record<string, number | null>;
  context: Record<string, number | null>;
};

export type ExcuseRow = {
  momentKey: string;
  brokerId: string | null;
  leadId: string;
  dueAt: string;
  dueReason: string;
  reason: string | null;
  quote: string | null;
  sourceKind: string | null;
  needsConfirmation: boolean;
  decision: "confirm" | "reject" | null;
  decidedBy: string | null;
};

export type PulseRow = {
  brokerId: string;
  weekStart: string;
  engagement: number;
  attitude: number;
  supportNeeded: string;
  reviewerName: string;
  updatedAt: string;
};

export type TopicOverrideRow = { brokerId: string; weekStart: string; topic: string | null; note: string; setByName: string; setAt: string };

export type CoachStore = ReturnType<typeof createCoachStore>;

export function createCoachStore(coachDb: Database) {
  const sql = coachDb.$client;
  const hasScoreSplit = async () => {
    const [row] = await sql<Array<{ ok: boolean }>>`SELECT to_regclass('coach.score_split') IS NOT NULL AS ok`;
    return row?.ok === true;
  };

  const hasCadence = async () => {
    const [row] = await sql<Array<{ ok: boolean }>>`SELECT to_regclass('coach.consistency_cadence') IS NOT NULL AS ok`;
    return row?.ok === true;
  };

  return {
    async weeks(): Promise<Array<{ weekStart: string; isoWeek: string }>> {
      return sql<Array<{ weekStart: string; isoWeek: string }>>`
        SELECT DISTINCT to_char(week_start, 'YYYY-MM-DD') AS "weekStart", iso_week AS "isoWeek"
        FROM coach.weekly_snapshot ORDER BY "weekStart" DESC LIMIT 26`;
    },

    async snapshots(weekStart: string): Promise<SnapshotRow[]> {
      const rows = await sql<SnapshotRow[]>`
        SELECT broker_id AS "brokerId", to_char(week_start, 'YYYY-MM-DD') AS "weekStart", iso_week AS "isoWeek",
               score::float8 AS score, coverage::float8 AS coverage, provisional, metrics, focus_areas AS "focusAreas", trend, context
        FROM coach.weekly_snapshot WHERE week_start = ${weekStart}`;
      return [...rows];
    },

    async brokerHistory(brokerId: string, upToWeekStart: string, count: number): Promise<SnapshotRow[]> {
      const rows = await sql<SnapshotRow[]>`
        SELECT broker_id AS "brokerId", to_char(week_start, 'YYYY-MM-DD') AS "weekStart", iso_week AS "isoWeek",
               score::float8 AS score, coverage::float8 AS coverage, provisional, metrics, focus_areas AS "focusAreas", trend, context
        FROM coach.weekly_snapshot WHERE broker_id = ${brokerId} AND week_start <= ${upToWeekStart}
        ORDER BY week_start DESC LIMIT ${count}`;
      return [...rows];
    },

    async playbook(): Promise<Record<string, unknown>> {
      const [row] = await sql<Array<{ playbook: Record<string, unknown> }>>`
        SELECT playbook FROM coach.config WHERE active_from <= now()
        ORDER BY active_from DESC, created_at DESC, rules_version DESC LIMIT 1`;
      return row?.playbook ?? {};
    },

    async leadNames(leadIds: string[]): Promise<Map<string, string>> {
      if (!leadIds.length) return new Map();
      const rows = await sql<Array<{ id: string; name: string | null }>>`
        SELECT id, name FROM coach.leads WHERE id = ANY(${leadIds})`;
      return new Map(rows.filter((r) => r.name).map((r) => [r.id, r.name!]));
    },

    async excusesToConfirm(): Promise<number> {
      const [row] = await sql<Array<{ n: number }>>`
        SELECT count(*)::int AS n FROM coach.excuse_checks c
        WHERE c.excused AND c.needs_confirmation
          AND NOT EXISTS (SELECT 1 FROM coach.excuse_decisions d WHERE d.moment_key = c.moment_key)`;
      return row?.n ?? 0;
    },

    async excuses(brokerId: string, from: Date, to: Date): Promise<ExcuseRow[]> {
      const rows = await sql<ExcuseRow[]>`
        SELECT c.moment_key AS "momentKey", c.broker_id AS "brokerId", c.lead_id AS "leadId", c.due_at AS "dueAt",
               c.due_reason AS "dueReason", c.reason, c.quote, c.source_kind AS "sourceKind",
               c.needs_confirmation AS "needsConfirmation", d.decision, d.decided_by_name AS "decidedBy"
        FROM coach.excuse_checks c
        LEFT JOIN LATERAL (
          SELECT decision, decided_by_name FROM coach.excuse_decisions
          WHERE moment_key = c.moment_key ORDER BY decided_at DESC, id DESC LIMIT 1
        ) d ON true
        WHERE c.broker_id = ${brokerId} AND c.excused AND c.due_at > ${from.toISOString()}::timestamptz AND c.due_at <= ${to.toISOString()}::timestamptz
        ORDER BY c.needs_confirmation DESC, c.due_at DESC`;
      return rows.map((r) => ({ ...r, dueAt: new Date(r.dueAt).toISOString() }));
    },

    async excuseBroker(momentKey: string): Promise<string | null> {
      const [row] = await sql<Array<{ brokerId: string | null }>>`
        SELECT broker_id AS "brokerId" FROM coach.excuse_checks WHERE moment_key = ${momentKey} AND excused`;
      return row?.brokerId ?? null;
    },

    async decideExcuse(input: { momentKey: string; decision: "confirm" | "reject"; userId: string; userName: string }): Promise<void> {
      await sql`
        INSERT INTO coach.excuse_decisions (moment_key, decision, decided_by_user_id, decided_by_name)
        VALUES (${input.momentKey}, ${input.decision}, ${input.userId}, ${input.userName})`;
    },

    async pulse(brokerId: string, weekStart: string): Promise<PulseRow | null> {
      const [row] = await sql<PulseRow[]>`
        SELECT broker_id AS "brokerId", to_char(week_start, 'YYYY-MM-DD') AS "weekStart", engagement, attitude,
               support_needed AS "supportNeeded", reviewer_name AS "reviewerName", updated_at AS "updatedAt"
        FROM coach.manager_pulse WHERE broker_id = ${brokerId} AND week_start = ${weekStart}`;
      return row ? { ...row, updatedAt: new Date(row.updatedAt).toISOString() } : null;
    },

    async pulses(brokerId: string): Promise<PulseRow[]> {
      const rows = await sql<PulseRow[]>`
        SELECT broker_id AS "brokerId", to_char(week_start, 'YYYY-MM-DD') AS "weekStart", engagement, attitude,
               support_needed AS "supportNeeded", reviewer_name AS "reviewerName", updated_at AS "updatedAt"
        FROM coach.manager_pulse WHERE broker_id = ${brokerId} ORDER BY week_start DESC LIMIT 26`;
      return rows.map((r) => ({ ...r, updatedAt: new Date(r.updatedAt).toISOString() }));
    },

    async targets(): Promise<Array<{ metric: string; target: number; updatedByName: string; updatedAt: string }>> {
      const rows = await sql<Array<{ metric: string; target: number; updatedByName: string; updatedAt: Date }>>`
        SELECT metric, target::float8 AS target, updated_by_name AS "updatedByName", updated_at AS "updatedAt" FROM coach.metric_targets`;
      return rows.map((r) => ({ ...r, updatedAt: new Date(r.updatedAt).toISOString() }));
    },

    async targetChanges(limit: number): Promise<Array<{ metric: string; oldTarget: number | null; newTarget: number; changedByName: string; changedAt: string }>> {
      const rows = await sql<Array<{ metric: string; oldTarget: number | null; newTarget: number; changedByName: string; changedAt: Date }>>`
        SELECT metric, old_target::float8 AS "oldTarget", new_target::float8 AS "newTarget", changed_by_name AS "changedByName", changed_at AS "changedAt"
        FROM coach.metric_target_changes ORDER BY changed_at DESC, id DESC LIMIT ${limit}`;
      return rows.map((r) => ({ ...r, changedAt: new Date(r.changedAt).toISOString() }));
    },

    async setTarget(input: { metric: string; target: number; userId: string; userName: string }): Promise<{ oldTarget: number } | null> {
      return sql.begin(async (tx) => {
        const [row] = await tx<Array<{ target: number }>>`
          SELECT target::float8 AS target FROM coach.metric_targets WHERE metric = ${input.metric} FOR UPDATE`;
        if (!row) return null;
        await tx`
          UPDATE coach.metric_targets SET target = ${input.target}, updated_by_user_id = ${input.userId},
            updated_by_name = ${input.userName}, updated_at = now()
          WHERE metric = ${input.metric}`;
        await tx`
          INSERT INTO coach.metric_target_changes (metric, old_target, new_target, changed_by_user_id, changed_by_name)
          VALUES (${input.metric}, ${row.target}, ${input.target}, ${input.userId}, ${input.userName})`;
        return { oldTarget: row.target };
      });
    },

    async scoreSplit(): Promise<{ resultsPercent: number; updatedByName: string; updatedAt: string } | null> {
      if (!(await hasScoreSplit())) return null;
      const [row] = await sql<Array<{ resultsPercent: number; updatedByName: string; updatedAt: Date }>>`
        SELECT results_percent::float8 AS "resultsPercent", updated_by_name AS "updatedByName", updated_at AS "updatedAt" FROM coach.score_split`;
      return row ? { ...row, updatedAt: new Date(row.updatedAt).toISOString() } : null;
    },

    async scoreSplitChanges(limit: number): Promise<Array<{ oldResultsPercent: number | null; newResultsPercent: number; changedByName: string; changedAt: string }>> {
      if (!(await hasScoreSplit())) return [];
      const rows = await sql<Array<{ oldResultsPercent: number | null; newResultsPercent: number; changedByName: string; changedAt: Date }>>`
        SELECT old_results_percent::float8 AS "oldResultsPercent", new_results_percent::float8 AS "newResultsPercent",
               changed_by_name AS "changedByName", changed_at AS "changedAt"
        FROM coach.score_split_changes ORDER BY changed_at DESC, id DESC LIMIT ${limit}`;
      return rows.map((r) => ({ ...r, changedAt: new Date(r.changedAt).toISOString() }));
    },

    async setScoreSplit(input: { resultsPercent: number; userId: string; userName: string }): Promise<{ oldResultsPercent: number } | null> {
      return sql.begin(async (tx) => {
        const [row] = await tx<Array<{ resultsPercent: number }>>`
          SELECT results_percent::float8 AS "resultsPercent" FROM coach.score_split FOR UPDATE`;
        if (!row) return null;
        await tx`
          UPDATE coach.score_split SET results_percent = ${input.resultsPercent}, updated_by_user_id = ${input.userId},
            updated_by_name = ${input.userName}, updated_at = now()`;
        await tx`
          INSERT INTO coach.score_split_changes (old_results_percent, new_results_percent, changed_by_user_id, changed_by_name)
          VALUES (${row.resultsPercent}, ${input.resultsPercent}, ${input.userId}, ${input.userName})`;
        return { oldResultsPercent: row.resultsPercent };
      });
    },

    async cadence(): Promise<Array<{ tier: string; limitDays: number; graceDays: number; updatedByName: string; updatedAt: string }>> {
      if (!(await hasCadence())) return [];
      const rows = await sql<Array<{ tier: string; limitDays: number; graceDays: number; updatedByName: string; updatedAt: Date }>>`
        SELECT tier, limit_days AS "limitDays", grace_days AS "graceDays", updated_by_name AS "updatedByName", updated_at AS "updatedAt"
        FROM coach.consistency_cadence ORDER BY position, tier`;
      return rows.map((r) => ({ ...r, updatedAt: new Date(r.updatedAt).toISOString() }));
    },

    async cadenceChanges(limit: number): Promise<
      Array<{ tier: string; oldLimitDays: number | null; newLimitDays: number; oldGraceDays: number | null; newGraceDays: number; changedByName: string; changedAt: string }>
    > {
      if (!(await hasCadence())) return [];
      const rows = await sql<
        Array<{ tier: string; oldLimitDays: number | null; newLimitDays: number; oldGraceDays: number | null; newGraceDays: number; changedByName: string; changedAt: Date }>
      >`
        SELECT tier, old_limit_days AS "oldLimitDays", new_limit_days AS "newLimitDays", old_grace_days AS "oldGraceDays",
               new_grace_days AS "newGraceDays", changed_by_name AS "changedByName", changed_at AS "changedAt"
        FROM coach.consistency_cadence_changes ORDER BY changed_at DESC, id DESC LIMIT ${limit}`;
      return rows.map((r) => ({ ...r, changedAt: new Date(r.changedAt).toISOString() }));
    },

    async setCadence(input: { tier: string; limitDays: number; graceDays: number; userId: string; userName: string }): Promise<{ oldLimitDays: number; oldGraceDays: number } | null> {
      return sql.begin(async (tx) => {
        const [row] = await tx<Array<{ limitDays: number; graceDays: number }>>`
          SELECT limit_days AS "limitDays", grace_days AS "graceDays" FROM coach.consistency_cadence WHERE tier = ${input.tier} FOR UPDATE`;
        if (!row) return null;
        await tx`
          UPDATE coach.consistency_cadence SET limit_days = ${input.limitDays}, grace_days = ${input.graceDays},
            updated_by_user_id = ${input.userId}, updated_by_name = ${input.userName}, updated_at = now()
          WHERE tier = ${input.tier}`;
        await tx`
          INSERT INTO coach.consistency_cadence_changes (tier, old_limit_days, new_limit_days, old_grace_days, new_grace_days, changed_by_user_id, changed_by_name)
          VALUES (${input.tier}, ${row.limitDays}, ${input.limitDays}, ${row.graceDays}, ${input.graceDays}, ${input.userId}, ${input.userName})`;
        return { oldLimitDays: row.limitDays, oldGraceDays: row.graceDays };
      });
    },

    async topicOverrides(weekStarts: string[], brokerId?: string): Promise<TopicOverrideRow[]> {
      if (!weekStarts.length) return [];
      const rows = await sql<Array<Omit<TopicOverrideRow, "setAt"> & { setAt: Date }>>`
        SELECT DISTINCT ON (broker_id, week_start) broker_id AS "brokerId", to_char(week_start, 'YYYY-MM-DD') AS "weekStart",
               topic, note, set_by_name AS "setByName", set_at AS "setAt"
        FROM coach.topic_overrides
        WHERE week_start = ANY(${weekStarts}::text[]::date[]) AND (${brokerId ?? null}::uuid IS NULL OR broker_id = ${brokerId ?? null}::uuid)
        ORDER BY broker_id, week_start, set_at DESC, id DESC`;
      return rows.map((r) => ({ ...r, setAt: new Date(r.setAt).toISOString() }));
    },

    async brokerTopicOverrides(brokerId: string): Promise<TopicOverrideRow[]> {
      const rows = await sql<Array<Omit<TopicOverrideRow, "setAt"> & { setAt: Date }>>`
        SELECT DISTINCT ON (week_start) broker_id AS "brokerId", to_char(week_start, 'YYYY-MM-DD') AS "weekStart",
               topic, note, set_by_name AS "setByName", set_at AS "setAt"
        FROM coach.topic_overrides WHERE broker_id = ${brokerId}
        ORDER BY week_start, set_at DESC, id DESC`;
      return rows.map((r) => ({ ...r, setAt: new Date(r.setAt).toISOString() }));
    },

    async setTopicOverride(input: { brokerId: string; weekStart: string; topic: string | null; note: string; userId: string; userName: string }): Promise<void> {
      await sql`
        INSERT INTO coach.topic_overrides (broker_id, week_start, topic, note, set_by_user_id, set_by_name)
        VALUES (${input.brokerId}, ${input.weekStart}, ${input.topic}, ${input.note}, ${input.userId}, ${input.userName})`;
    },

    async savePulse(input: { brokerId: string; weekStart: string; userId: string; userName: string; engagement: number; attitude: number; supportNeeded: string }): Promise<void> {
      await sql`
        INSERT INTO coach.manager_pulse (broker_id, week_start, reviewer_user_id, reviewer_name, engagement, attitude, support_needed)
        VALUES (${input.brokerId}, ${input.weekStart}, ${input.userId}, ${input.userName}, ${input.engagement}, ${input.attitude}, ${input.supportNeeded})
        ON CONFLICT (broker_id, week_start) DO UPDATE SET reviewer_user_id = EXCLUDED.reviewer_user_id,
          reviewer_name = EXCLUDED.reviewer_name, engagement = EXCLUDED.engagement, attitude = EXCLUDED.attitude,
          support_needed = EXCLUDED.support_needed, updated_at = now()`;
    },

  };
}
