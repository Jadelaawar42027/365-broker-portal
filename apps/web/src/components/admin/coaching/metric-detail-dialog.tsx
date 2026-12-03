/**
 * File: apps/web/src/components/admin/coaching/metric-detail-dialog.tsx
 * Purpose: The drill-down overlay for one broker's metric: a header with the broker, the metric and its window, the value
 * with numerator / denominator, the target and one plain sentence on what it measures; then every lead behind the number
 * as Missed (first, red) and Met (green) with counts, each with its name linking to GHL and the fact that decided it, and
 * the leads left out grouped by why ("Excluded: dormant"). A metric with no data that still counts in the score says
 * "No data yet" and how many leads or events it needs. A native modal dialog: Esc or a click outside closes it, focus
 * stays inside while open and returns to the cell (the caller refocuses it); on a phone it is a full-screen sheet.
 *
 * Functions:
 * - MetricDetailDialog({ brokerId, metric, week, onClose }): opens the dialog, loads the drill-down and renders it.
 * - valueLine(detail): "100% · 4 of 4", "61 · 11 calls", or "84% average across 12 leads" for follow-up consistency
 *   (partial credit since coach rules v17) for the header.
 * - needText(detail): the "No data yet" sentence for a metric that counts at filled points.
 * - LeadList({ title, tone, rows }): one titled list of leads with their deciding fact.
 * - excludedGroups(rows): the excluded leads grouped by reason, in a stable order.
 * - unit(metric, n): "3 calls" or "1 lead": a count with the metric's unit.
 */
"use client";

import { formatCoachingTarget, formatCoachingValue, formatPoints, type CoachingLeadRow, type CoachingMetricDetailResponse, type CoachingMetricId } from "@bp/shared";
import { useEffect, useRef, useState } from "react";
import { apiRequest } from "@/lib/api-client";

const UNITS: Record<CoachingMetricId, [string, string]> = {
  speed_to_follow: ["call", "calls"],
  on_time_touches: ["deadline", "deadlines"],
  follow_consistency: ["lead", "leads"],
  next_step_coverage: ["lead", "leads"],
  call_quality: ["reviewed call", "reviewed calls"],
  responsiveness: ["client message", "client messages"],
  promises_kept: ["promise", "promises"],
  showing_booked: ["consulted lead", "consulted leads"],
  closes: ["counted lead", "counted leads"],
  closed_value: ["counted lead", "counted leads"],
  pipeline_movement: ["open lead", "open leads"],
  showing_performed: ["booked showing", "booked showings"],
};

const REASONS: Record<string, string> = {
  dormant: "Excluded: dormant",
  excused: "Excluded: excused",
  pending: "Excluded: too early to tell",
  client: "Excluded: client cancelled or rebooked",
};

const unit = (metric: CoachingMetricId, n: number) => `${n} ${UNITS[metric][n === 1 ? 0 : 1]}`;

function valueLine(d: CoachingMetricDetailResponse): string {
  if (d.value === null) return "No data yet";
  const value = formatCoachingValue(d.metric, d.value);
  if (d.numerator !== null && d.denominator !== null && d.metric !== "closed_value") return `${value} · ${d.numerator} of ${d.denominator}`;
  if (d.metric === "follow_consistency") return `${value} average across ${unit(d.metric, d.sample)}`;
  return `${value} · ${unit(d.metric, d.sample)}`;
}

function needText(d: CoachingMetricDetailResponse): string | null {
  if (d.value !== null || !d.filled) return null;
  const counted = d.filled.from === "team_median" ? `the team median (${formatPoints(d.filled.points)} points)` : `${formatPoints(d.filled.points)} points`;
  const need = d.minSample !== null ? ` It needs at least ${unit(d.metric, d.minSample)} and has ${d.sample}.` : "";
  return `No data yet: this metric counts in the score at ${counted} until there is enough data.${need}`;
}

function excludedGroups(rows: CoachingLeadRow[]): Array<[string, CoachingLeadRow[]]> {
  const groups = new Map<string, CoachingLeadRow[]>();
  for (const r of rows) {
    const key = r.reason ?? "other";
    groups.set(key, [...(groups.get(key) ?? []), r]);
  }
  return [...groups.entries()].sort(([a], [b]) => Object.keys(REASONS).indexOf(a) - Object.keys(REASONS).indexOf(b));
}

function LeadList({ title, tone, rows }: { title: string; tone: "danger" | "success" | "muted"; rows: CoachingLeadRow[] }) {
  if (!rows.length) return null;
  const dot = tone === "danger" ? "bg-danger" : tone === "success" ? "bg-success" : "bg-muted/50";
  return (
    <section className="space-y-2">
      <h3 className={`flex items-center gap-2 text-[16px] font-bold ${tone === "danger" ? "text-danger" : tone === "success" ? "text-success" : "text-muted"}`}>
        <span aria-hidden="true" className={`size-2.5 rounded-full ${dot}`} />
        {title} <span className="tabular-nums">({rows.length})</span>
      </h3>
      <ul className="divide-y divide-line rounded-xl bg-page">
        {rows.map((r, i) => (
          <li key={`${r.leadId}-${i}`} className="flex flex-col gap-0.5 px-4 py-2.5 sm:flex-row sm:items-baseline sm:gap-3">
            {r.ghlUrl ? (
              <a href={r.ghlUrl} target="_blank" rel="noreferrer" className="shrink-0 font-semibold text-brand underline-offset-2 hover:underline sm:w-48 sm:truncate">
                {r.name ?? "Unnamed lead"}
                <span className="sr-only"> in GHL (opens in a new tab)</span>
              </a>
            ) : (
              <span className="shrink-0 font-semibold sm:w-48 sm:truncate">{r.name ?? (r.leadId ? "Unnamed lead" : "Deal without a contact")}</span>
            )}
            <span className="text-[15px] text-ink">{r.note}</span>
          </li>
        ))}
      </ul>
    </section>
  );
}

export function MetricDetailDialog({ brokerId, metric, week, onClose }: { brokerId: string; metric: CoachingMetricId; week: string | null; onClose: () => void }) {
  const ref = useRef<HTMLDialogElement | null>(null);
  const [detail, setDetail] = useState<CoachingMetricDetailResponse | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    if (!dialog.open) dialog.showModal();
    const outside = (e: MouseEvent) => {
      if (e.target === dialog) dialog.close();
    };
    dialog.addEventListener("click", outside);
    return () => dialog.removeEventListener("click", outside);
  }, []);

  useEffect(() => {
    let live = true;
    apiRequest<CoachingMetricDetailResponse>(`/v1/admin/coaching/brokers/${brokerId}/metrics/${metric}${week ? `?week=${encodeURIComponent(week)}` : ""}`)
      .then((d) => live && setDetail(d))
      .catch(() => live && setFailed(true));
    return () => {
      live = false;
    };
  }, [brokerId, metric, week]);

  const need = detail ? needText(detail) : null;
  return (
    <dialog
      ref={ref}
      aria-labelledby="metric-detail-title"
      onClose={onClose}
      className="m-0 h-dvh max-h-none w-screen max-w-none bg-white p-0 text-ink backdrop:bg-navy/45 sm:m-auto sm:h-auto sm:max-h-[86vh] sm:w-[min(760px,92vw)] sm:rounded-2xl sm:shadow-2xl"
    >
      <div className="flex h-full flex-col sm:max-h-[86vh]">
        <header className="flex items-start gap-4 border-b border-line px-5 py-4 sm:px-6">
          <div className="min-w-0 flex-1">
            <p className="text-[15px] text-muted">{detail?.broker.name ?? "Loading…"}</p>
            <h2 id="metric-detail-title" className="text-[22px] leading-tight font-extrabold">
              {detail ? (
                <>
                  {detail.label} <span className="font-semibold whitespace-nowrap text-muted">· {detail.window}</span>
                </>
              ) : (
                "Leads behind this number"
              )}
            </h2>
            {detail ? (
              <>
                <p className="mt-2 flex flex-wrap items-baseline gap-x-4 gap-y-1">
                  <span className="text-[20px] font-extrabold tabular-nums">{valueLine(detail)}</span>
                  <span className="text-[15px] text-muted tabular-nums">Target {formatCoachingTarget(detail.metric, detail.target)}</span>
                </p>
                <p className="mt-1 text-[15px] text-muted">{detail.measures}</p>
              </>
            ) : null}
          </div>
          <button
            type="button"
            onClick={() => ref.current?.close()}
            className="inline-flex size-11 shrink-0 items-center justify-center rounded-full text-[22px] text-muted hover:bg-neutral-soft focus-visible:bg-neutral-soft"
          >
            <span aria-hidden="true">×</span>
            <span className="sr-only">Close</span>
          </button>
        </header>
        <div className="min-h-0 flex-1 space-y-5 overflow-y-auto overscroll-contain px-5 py-5 sm:px-6">
          {failed ? <p className="text-[16px] text-danger">The leads could not be loaded. Close this and try again.</p> : null}
          {!detail && !failed ? <p className="text-[16px] text-muted">Loading the leads…</p> : null}
          {detail && need ? <p className="rounded-xl bg-neutral-soft px-4 py-3 text-[16px]">{need}</p> : null}
          {detail && !detail.available ? <p className="text-[16px] text-muted">Lead details are not stored for this week.</p> : null}
          {detail && detail.available && !detail.missed.length && !detail.met.length && !detail.excluded.length ? (
            <p className="text-[16px] text-muted">No leads behind this number this week.</p>
          ) : null}
          {detail ? (
            <>
              <LeadList title="Missed" tone="danger" rows={detail.missed} />
              <LeadList title="Met" tone="success" rows={detail.met} />
              {excludedGroups(detail.excluded).map(([reason, rows]) => (
                <LeadList key={reason} title={REASONS[reason] ?? "Excluded"} tone="muted" rows={rows} />
              ))}
            </>
          ) : null}
        </div>
      </div>
    </dialog>
  );
}
