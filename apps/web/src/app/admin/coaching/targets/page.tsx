/**
 * File: apps/web/src/app/admin/coaching/targets/page.tsx
 * Purpose: Leadership edits the score split (how much results and behaviour weigh in the score), the fixed coaching
 * targets (one per metric, grouped into behaviour and results, each saved on its own) and the follow-up cadence (per lead
 * tier: the expected contact rhythm and the grace limit in working days), with one change log of who changed what and
 * when (newest first). A target sets a metric's colour (green at target, amber within 20%, red
 * beyond) and so what's slipping and the 1:1 topic; a results target also sets that metric's points (coach rules v15). Changes show on the board from the next Monday
 * snapshot; past weeks keep the targets and split they had.
 *
 * Functions:
 * - CoachingTargetsPage(): loads the split, targets and change logs and renders the forms and the log.
 * - TargetGroup({ title, targets }): one group's rows.
 * - logEntries(data): target, split and cadence changes as one list, newest first.
 * - cadenceText(limitDays, graceDays): "every 7 working days, grace 10" for the change log.
 */
import {
  COACHING_METRIC_LABELS,
  coachingMetricGroup,
  formatCoachingTarget,
  type CoachingTarget,
  type CoachingTargetsResponse,
} from "@bp/shared";
import type { ReactNode } from "react";
import type { Metadata } from "next";
import Link from "next/link";
import { CadenceEditor } from "@/components/admin/coaching/cadence-editor";
import { NotConnected } from "@/components/admin/coaching/status";
import { ScoreSplitEditor } from "@/components/admin/coaching/score-split-editor";
import { TargetEditor } from "@/components/admin/coaching/target-editor";
import { Card } from "@/components/ui/misc";
import { formatDate, formatTime } from "@/lib/format";
import { serverGet } from "@/lib/server-api";

export const metadata: Metadata = { title: "Coaching targets, split and cadence · 365 Yachts admin" };

function TargetGroup({ title, targets }: { title: string; targets: CoachingTarget[] }) {
  return (
    <Card as="section" className="px-5 py-4">
      <h2 className="text-xl font-bold">{title}</h2>
      <div className="mt-1">
        {targets.map((t) => (
          <TargetEditor key={t.metric} metric={t.metric} target={t.target} updatedByName={t.updatedByName} updatedAt={t.updatedAt} />
        ))}
      </div>
    </Card>
  );
}

function cadenceText(limitDays: number, graceDays: number): string {
  return `every ${limitDays} working ${limitDays === 1 ? "day" : "days"}, grace ${graceDays}`;
}

function logEntries(data: CoachingTargetsResponse): Array<{ key: string; by: string; at: string; text: ReactNode }> {
  const targets = data.changes.map((c) => ({
    key: `t-${c.metric}-${c.changedAt}`,
    by: c.changedByName,
    at: c.changedAt,
    text: (
      <>
        {c.oldTarget === null ? "set" : "changed"} {COACHING_METRIC_LABELS[c.metric]}{" "}
        {c.oldTarget === null ? null : (
          <>
            from <span className="tabular-nums">{formatCoachingTarget(c.metric, c.oldTarget)}</span>{" "}
          </>
        )}
        to <span className="tabular-nums">{formatCoachingTarget(c.metric, c.newTarget)}</span>
      </>
    ),
  }));
  const split = (p: number) => `results ${p}% / behaviour ${100 - p}%`;
  const splits = data.splitChanges.map((c) => ({
    key: `s-${c.changedAt}`,
    by: c.changedByName,
    at: c.changedAt,
    text: (
      <>
        {c.oldResultsPercent === null ? "set" : "changed"} the score split{" "}
        {c.oldResultsPercent === null ? null : (
          <>
            from <span className="tabular-nums">{split(c.oldResultsPercent)}</span>{" "}
          </>
        )}
        to <span className="tabular-nums">{split(c.newResultsPercent)}</span>
      </>
    ),
  }));
  const cadence = data.cadenceChanges.map((c) => ({
    key: `c-${c.tier}-${c.changedAt}`,
    by: c.changedByName,
    at: c.changedAt,
    text: (
      <>
        {c.oldLimitDays === null || c.oldGraceDays === null ? "set" : "changed"} the {c.tier} follow-up cadence{" "}
        {c.oldLimitDays === null || c.oldGraceDays === null ? null : (
          <>
            from <span className="tabular-nums">{cadenceText(c.oldLimitDays, c.oldGraceDays)}</span>{" "}
          </>
        )}
        to <span className="tabular-nums">{cadenceText(c.newLimitDays, c.newGraceDays)}</span>
      </>
    ),
  }));
  return [...targets, ...splits, ...cadence].sort((a, b) => b.at.localeCompare(a.at));
}

export default async function CoachingTargetsPage() {
  const { status, data } = await serverGet<CoachingTargetsResponse>("/v1/admin/coaching/targets");

  return (
    <div className="max-w-4xl space-y-6">
      <Link href="/admin/coaching" className="inline-flex min-h-11 items-center text-base font-semibold text-brand underline-offset-2 hover:underline">
        ← Team overview
      </Link>
      <div>
        <h1 className="text-[35px] leading-tight font-extrabold tracking-tight">Coaching targets, score split and cadence</h1>
        <p className="mt-2 text-[17px] text-muted">
          A target sets a metric&apos;s colour: green at or past it, amber within 20%, red beyond. That decides what&apos;s slipping and the
          1:1 topic. A results target also sets that metric&apos;s points (full points at the target); behaviour points don&apos;t use targets.
          A change to a target, the split or a cadence shows from the next Monday snapshot; past weeks keep what they had.
        </p>
      </div>

      {status === 503 || !data ? (
        <NotConnected />
      ) : (
        <>
          {data.split ? (
            <Card as="section" className="px-5 py-4">
              <h2 className="text-xl font-bold">Score split</h2>
              <p className="mt-1 text-[15px] text-muted">
                How much results and behaviour weigh in the score. Inside each half, the metrics keep their weights relative to each other.
              </p>
              <ScoreSplitEditor resultsPercent={data.split.resultsPercent} updatedByName={data.split.updatedByName} updatedAt={data.split.updatedAt} />
            </Card>
          ) : null}
          <TargetGroup title="Behaviour" targets={data.targets.filter((t) => coachingMetricGroup(t.metric) === "behaviour")} />
          <TargetGroup title="Results" targets={data.targets.filter((t) => coachingMetricGroup(t.metric) === "results")} />
          {data.cadence.length ? (
            <Card as="section" className="px-5 py-4">
              <h2 id="cadence-title" className="text-xl font-bold">
                Follow-up cadence
              </h2>
              <p className="mt-1 text-[15px] text-muted">
                How often each kind of lead should hear from its broker, in working days (weekends and US federal holidays don&apos;t count).
                &ldquo;Every&rdquo; is the rhythm brokers are told; time only counts against follow-up consistency once a lead is past its
                grace limit. Untagged leads count as Active, or by their stage when it is Long Term or Needs More Time.
              </p>
              <div className="mt-1">
                {data.cadence.map((c) => (
                  <CadenceEditor key={c.tier} tier={c.tier} limitDays={c.limitDays} graceDays={c.graceDays} updatedByName={c.updatedByName} updatedAt={c.updatedAt} />
                ))}
              </div>
            </Card>
          ) : null}

          <Card as="section" className="px-5 py-4">
            <h2 id="target-log" className="text-xl font-bold">
              Change log
            </h2>
            {data.changes.length + data.splitChanges.length + data.cadenceChanges.length === 0 ? (
              <p className="mt-2 text-[17px] text-muted">No changes yet.</p>
            ) : (
              <ul className="mt-2 divide-y divide-line">
                {logEntries(data).map((e) => (
                  <li key={e.key} className="py-3 text-[17px]">
                    <span className="font-semibold">{e.by}</span> {e.text}
                    <span className="block text-[15px] text-muted">
                      {formatDate(e.at)} at {formatTime(e.at)} ET
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </Card>
        </>
      )}
    </div>
  );
}
