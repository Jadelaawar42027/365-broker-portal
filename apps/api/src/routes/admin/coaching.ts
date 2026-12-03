/**
 * File: apps/api/src/routes/admin/coaching.ts
 * Purpose: The leadership Coaching section: the team overview, one broker's coaching page, Shelly's confirm/reject of
 * AI excuses and her weekly pulse. Mounted inside the admin scope, so only admins and owners reach it. Data comes from
 * the coach service's database through the coach_portal role; every change is written to audit_log.
 *
 * Functions:
 * - requireCoach(app): returns the coach store, or fails with 503 when COACH_DATABASE_URL is not set.
 * - pickWeek(weeks, requested): the requested snapshot week if it exists, else the newest one, else null.
 * - loadPortalBrokers(db): every broker's id, name, level and status from the portal tables.
 * - registerAdminCoachingRoutes(app): mounts GET /v1/admin/coaching/overview, GET /v1/admin/coaching/brokers/:id,
 *   GET /v1/admin/coaching/brokers/:id/metrics/:metric (the drill-down: every lead behind one metric),
 *   POST /v1/admin/coaching/excuses/decision, PUT /v1/admin/coaching/brokers/:id/pulse, GET /v1/admin/coaching/targets
 *   (targets, score split and follow-up cadence with their change logs), PUT /v1/admin/coaching/targets/:metric (the typed
 *   value is range-checked, converted, saved with the change log and audit-logged; the new colour applies from the next
 *   engine run and Monday snapshot), PUT /v1/admin/coaching/cadence/:tier (one lead tier's expected rhythm and grace
 *   limit in working days, range-checked, saved with the change log and audit-logged), and
 *   PUT /v1/admin/coaching/brokers/:id/topic (sets or clears a broker's 1:1 topic for a week, with a note; appended and
 *   audit-logged).
 */
import { brokers, users, type DbOrTx } from "@bp/db";
import {
  COACHING_METRICS,
  coachingBrokerResponseSchema,
  coachingMetricDetailResponseSchema,
  coachingMetricSchema,
  coachingOverviewResponseSchema,
  coachingCadenceBodySchema,
  coachingScoreSplitBodySchema,
  coachingTargetBodySchema,
  coachingTargetsResponseSchema,
  excuseDecisionBodySchema,
  pulseBodySchema,
  topicOverrideBodySchema,
  targetFromInput,
  cadenceRangeError,
  splitRangeError,
  targetRangeError,
  type CoachingMetricId,
} from "@bp/shared";
import { eq } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import type { ZodTypeProvider } from "fastify-type-provider-zod";
import { z } from "zod";
import { badRequest, HttpError, notFound } from "../../errors";
import { currentActor } from "../../plugins/auth-guard";
import { writeAudit } from "../../services/audit";
import type { CoachStore } from "../../services/coaching/store";
import { buildBrokerPage, buildMetricDetail, buildOverview, evidenceLeadIds, metricLeadIds, staleLeadIds, type PortalBroker } from "../../services/coaching/view";

const DAY = 864e5;
const weekQuery = z.object({ week: z.iso.date().optional() });

function requireCoach(app: FastifyInstance): CoachStore {
  const coach = app.deps.coach;
  if (!coach) throw new HttpError(503, "coaching_not_configured", "Coaching isn't connected yet: set COACH_DATABASE_URL on the API service.");
  return coach;
}

function pickWeek<T extends { weekStart: string }>(weeks: T[], requested: string | undefined): T | null {
  return (requested ? weeks.find((w) => w.weekStart === requested) : undefined) ?? weeks[0] ?? null;
}

async function loadPortalBrokers(db: DbOrTx): Promise<Map<string, PortalBroker>> {
  const rows = await db
    .select({ brokerId: brokers.id, name: users.name, level: brokers.level, status: brokers.status })
    .from(brokers)
    .innerJoin(users, eq(users.id, brokers.userId));
  return new Map(rows.map((r) => [r.brokerId, { brokerId: r.brokerId, name: r.name, level: r.level, status: r.status }]));
}

export function registerAdminCoachingRoutes(app: FastifyInstance): void {
  const r = app.withTypeProvider<ZodTypeProvider>();

  r.get(
    "/v1/admin/coaching/overview",
    { schema: { querystring: weekQuery, response: { 200: coachingOverviewResponseSchema } } },
    async (request) => {
      const coach = requireCoach(app);
      const weeks = await coach.weeks();
      const week = pickWeek(weeks, request.query.week);
      const at = week ? weeks.indexOf(week) : -1;
      const earlier = (n: number) => (at >= 0 && weeks[at + n] ? coach.snapshots(weeks[at + n]!.weekStart) : Promise.resolve([]));
      const shownWeeks = at >= 0 ? weeks.slice(at, at + 3).map((w) => w.weekStart) : [];
      const [snapshots, previousSnapshots, twoBackSnapshots, portalBrokers, excusesToConfirm, playbook, overrides] = await Promise.all([
        week ? coach.snapshots(week.weekStart) : Promise.resolve([]),
        earlier(1),
        earlier(2),
        loadPortalBrokers(app.deps.db),
        coach.excusesToConfirm(),
        coach.playbook(),
        coach.topicOverrides(shownWeeks),
      ]);
      const leadNames = await coach.leadNames(evidenceLeadIds(snapshots));
      return buildOverview({
        weeks, week, snapshots, brokers: portalBrokers, excusesToConfirm,
        previousSnapshots, twoBackSnapshots, playbook, leadNames, ghlLocationId: app.deps.env.GHL_LOCATION_ID, overrides,
      });
    },
  );

  r.get(
    "/v1/admin/coaching/brokers/:id",
    { schema: { params: z.object({ id: z.uuid() }), querystring: weekQuery, response: { 200: coachingBrokerResponseSchema } } },
    async (request) => {
      const coach = requireCoach(app);
      const broker = (await loadPortalBrokers(app.deps.db)).get(request.params.id);
      if (!broker) throw notFound("No broker with that id.");
      const weeks = await coach.weeks();
      const week = pickWeek(weeks, request.query.week);
      const weekEnd = week ? new Date(Date.parse(week.weekStart) + 7 * DAY) : app.deps.now();
      const [history, excuses, pulse, pulses, playbook, overrides] = await Promise.all([
        week ? coach.brokerHistory(broker.brokerId, week.weekStart, 8) : Promise.resolve([]),
        coach.excuses(broker.brokerId, new Date(weekEnd.getTime() - 28 * DAY), weekEnd),
        week ? coach.pulse(broker.brokerId, week.weekStart) : Promise.resolve(null),
        coach.pulses(broker.brokerId),
        coach.playbook(),
        coach.brokerTopicOverrides(broker.brokerId),
      ]);
      const leadNames = await coach.leadNames(staleLeadIds(history.find((h) => h.weekStart === week?.weekStart)));
      return buildBrokerPage({ weeks, week, broker, history, excuses, pulse, pulses, ghlLocationId: app.deps.env.GHL_LOCATION_ID, playbook, overrides, leadNames });
    },
  );

  r.get(
    "/v1/admin/coaching/brokers/:id/metrics/:metric",
    { schema: { params: z.object({ id: z.uuid(), metric: coachingMetricSchema }), querystring: weekQuery, response: { 200: coachingMetricDetailResponseSchema } } },
    async (request) => {
      const coach = requireCoach(app);
      const broker = (await loadPortalBrokers(app.deps.db)).get(request.params.id);
      if (!broker) throw notFound("No broker with that id.");
      const week = pickWeek(await coach.weeks(), request.query.week);
      if (!week) throw notFound("No weekly snapshot yet.");
      const [snapshot] = await coach.brokerHistory(broker.brokerId, week.weekStart, 1);
      const current = snapshot && snapshot.weekStart === week.weekStart ? snapshot : null;
      const leadNames = await coach.leadNames(metricLeadIds(current, request.params.metric));
      return buildMetricDetail({ broker, week, snapshot: current, metric: request.params.metric, leadNames, ghlLocationId: app.deps.env.GHL_LOCATION_ID });
    },
  );

  r.post(
    "/v1/admin/coaching/excuses/decision",
    { schema: { body: excuseDecisionBodySchema, response: { 200: z.object({ ok: z.literal(true) }) } } },
    async (request) => {
      const coach = requireCoach(app);
      const actor = currentActor(request);
      const brokerId = await coach.excuseBroker(request.body.momentKey);
      if (!brokerId) throw notFound("No excused miss with that key.");
      await coach.decideExcuse({ momentKey: request.body.momentKey, decision: request.body.decision, userId: actor.userId, userName: actor.name });
      await writeAudit(app.deps.db, {
        actorUserId: actor.userId,
        action: request.body.decision === "confirm" ? "coaching.excuse_confirmed" : "coaching.excuse_rejected",
        entityType: "broker",
        entityId: brokerId,
        after: { momentKey: request.body.momentKey, decision: request.body.decision },
      });
      return { ok: true as const };
    },
  );

  r.put(
    "/v1/admin/coaching/brokers/:id/pulse",
    { schema: { params: z.object({ id: z.uuid() }), body: pulseBodySchema, response: { 200: z.object({ ok: z.literal(true) }) } } },
    async (request) => {
      const coach = requireCoach(app);
      const actor = currentActor(request);
      const broker = (await loadPortalBrokers(app.deps.db)).get(request.params.id);
      if (!broker) throw notFound("No broker with that id.");
      const before = await coach.pulse(broker.brokerId, request.body.weekStart);
      await coach.savePulse({ brokerId: broker.brokerId, userId: actor.userId, userName: actor.name, ...request.body });
      await writeAudit(app.deps.db, {
        actorUserId: actor.userId,
        action: "coaching.pulse_saved",
        entityType: "broker",
        entityId: broker.brokerId,
        before: before ? { engagement: before.engagement, attitude: before.attitude, supportNeeded: before.supportNeeded } : null,
        after: { weekStart: request.body.weekStart, engagement: request.body.engagement, attitude: request.body.attitude, supportNeeded: request.body.supportNeeded },
      });
      return { ok: true as const };
    },
  );

  r.put(
    "/v1/admin/coaching/brokers/:id/topic",
    { schema: { params: z.object({ id: z.uuid() }), body: topicOverrideBodySchema, response: { 200: z.object({ ok: z.literal(true) }) } } },
    async (request) => {
      const coach = requireCoach(app);
      const actor = currentActor(request);
      const broker = (await loadPortalBrokers(app.deps.db)).get(request.params.id);
      if (!broker) throw notFound("No broker with that id.");
      const { weekStart, topic, note } = request.body;
      if (!(await coach.weeks()).some((w) => w.weekStart === weekStart)) throw notFound("No snapshot for that week.");
      const [before] = await coach.topicOverrides([weekStart], broker.brokerId);
      await coach.setTopicOverride({ brokerId: broker.brokerId, weekStart, topic, note: topic ? note : "", userId: actor.userId, userName: actor.name });
      await writeAudit(app.deps.db, {
        actorUserId: actor.userId,
        action: topic ? "coaching.topic_set" : "coaching.topic_cleared",
        entityType: "broker",
        entityId: broker.brokerId,
        before: before?.topic ? { weekStart, topic: before.topic, note: before.note } : null,
        after: { weekStart, topic, note: topic ? note : "" },
      });
      return { ok: true as const };
    },
  );

  r.get("/v1/admin/coaching/targets", { schema: { response: { 200: coachingTargetsResponseSchema } } }, async () => {
    const coach = requireCoach(app);
    const known = new Set<string>(COACHING_METRICS);
    const [targets, changes, split, splitChanges, cadence, cadenceChanges] = await Promise.all([
      coach.targets(),
      coach.targetChanges(50),
      coach.scoreSplit(),
      coach.scoreSplitChanges(50),
      coach.cadence(),
      coach.cadenceChanges(50),
    ]);
    const order = (m: string) => COACHING_METRICS.indexOf(m as CoachingMetricId);
    return {
      targets: targets.filter((t) => known.has(t.metric)).sort((a, b) => order(a.metric) - order(b.metric)) as Array<(typeof targets)[number] & { metric: CoachingMetricId }>,
      changes: changes.filter((c) => known.has(c.metric)) as Array<(typeof changes)[number] & { metric: CoachingMetricId }>,
      split,
      splitChanges,
      cadence,
      cadenceChanges,
    };
  });

  r.put(
    "/v1/admin/coaching/cadence/:tier",
    {
      schema: {
        params: z.object({ tier: z.string().trim().min(1).max(60) }),
        body: coachingCadenceBodySchema,
        response: { 200: z.object({ ok: z.literal(true), limitDays: z.number(), graceDays: z.number() }) },
      },
    },
    async (request) => {
      const coach = requireCoach(app);
      const actor = currentActor(request);
      const { tier } = request.params;
      const { limitDays, graceDays } = request.body;
      const problem = cadenceRangeError(limitDays, graceDays);
      if (problem) throw badRequest(problem);
      const saved = await coach.setCadence({ tier, limitDays, graceDays, userId: actor.userId, userName: actor.name });
      if (!saved) throw notFound("That lead tier has no follow-up cadence to change.");
      await writeAudit(app.deps.db, {
        actorUserId: actor.userId,
        action: "coaching.cadence_changed",
        entityType: "user",
        entityId: actor.userId,
        before: { tier, limitDays: saved.oldLimitDays, graceDays: saved.oldGraceDays },
        after: { tier, limitDays, graceDays },
      });
      return { ok: true as const, limitDays, graceDays };
    },
  );

  r.put(
    "/v1/admin/coaching/score-split",
    { schema: { body: coachingScoreSplitBodySchema, response: { 200: z.object({ ok: z.literal(true), resultsPercent: z.number() }) } } },
    async (request) => {
      const coach = requireCoach(app);
      const actor = currentActor(request);
      const { resultsPercent } = request.body;
      const problem = splitRangeError(resultsPercent);
      if (problem) throw badRequest(problem);
      const saved = await coach.setScoreSplit({ resultsPercent, userId: actor.userId, userName: actor.name });
      if (!saved) throw notFound("The coach service has no score split yet.");
      await writeAudit(app.deps.db, {
        actorUserId: actor.userId,
        action: "coaching.score_split_changed",
        entityType: "user",
        entityId: actor.userId,
        before: { resultsPercent: saved.oldResultsPercent, behaviourPercent: 100 - saved.oldResultsPercent },
        after: { resultsPercent, behaviourPercent: 100 - resultsPercent },
      });
      return { ok: true as const, resultsPercent };
    },
  );

  r.put(
    "/v1/admin/coaching/targets/:metric",
    { schema: { params: z.object({ metric: coachingMetricSchema }), body: coachingTargetBodySchema, response: { 200: z.object({ ok: z.literal(true), target: z.number() }) } } },
    async (request) => {
      const coach = requireCoach(app);
      const actor = currentActor(request);
      const { metric } = request.params;
      const problem = targetRangeError(metric, request.body.value);
      if (problem) throw badRequest(problem);
      const target = targetFromInput(metric, request.body.value);
      const saved = await coach.setTarget({ metric, target, userId: actor.userId, userName: actor.name });
      if (!saved) throw notFound("That metric has no target to change.");
      await writeAudit(app.deps.db, {
        actorUserId: actor.userId,
        action: "coaching.target_changed",
        entityType: "user",
        entityId: actor.userId,
        before: { metric, target: saved.oldTarget },
        after: { metric, target },
      });
      return { ok: true as const, target };
    },
  );
}
