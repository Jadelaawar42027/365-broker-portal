/**
 * File: apps/web/src/components/admin/coaching/coaching-table.tsx
 * Purpose: The Coaching "All brokers" table: one row per broker (name, a Senior / Junior / New tag, the score as the
 * boldest figure with a small trend arrow and, under 100%, a coverage icon whose tooltip gives the %), then every metric
 * as a number with a small status dot. Off-target cells are lightly tinted, Unknown is a plain grey dash, and a metric
 * with no data that still counts in the score (team median or fixed points, coach rules v16) is muted with a "No data
 * yet" tooltip. Each header names the metric with its time window once ("Closes · 12 mo") and its target small and grey.
 * The header row and the broker column (and on wider screens the score) stay put while the table scrolls. Clicking a metric cell opens its drill-down.
 *
 * Functions:
 * - CoachingTable({ brokers, week }): renders the table and the drill-down dialog for the clicked cell.
 * - StatusDot({ status }): the small coloured dot beside a value (none for Unknown).
 * - CoachingDotLegend(): the key for the dots and tints.
 * - CoverageIcon({ coverage }): the coverage marker beside a score under 100%, with the % as a tooltip and for screen readers.
 * - cellTitle(metric, cell): the tooltip for a metric cell (status, a longer window, or "No data yet").
 * - cellLabel(name, metric, cell): the accessible name of a metric cell's button.
 * - TrendArrow({ trend }): the small arrow and points beside the score (nothing when unchanged).
 */
"use client";

import {
  COACHING_METRIC_LABELS,
  COACHING_TABLE_METRICS,
  COACHING_WINDOW_LABELS,
  coachingMetricGroup,
  formatCoachingTarget,
  formatCoachingValue,
  formatPoints,
  windowLabel,
  type CoachingMetricId,
  type CoachingOverviewBroker,
  type CoachingStatus,
} from "@bp/shared";
import Link from "next/link";
import { useRef, useState } from "react";
import { MetricDetailDialog } from "./metric-detail-dialog";

type Cell = CoachingOverviewBroker["metrics"][CoachingMetricId];

const DOT: Record<CoachingStatus, string | null> = { green: "bg-success", amber: "bg-warn", red: "bg-danger", unknown: null };
const TINT: Record<CoachingStatus, string> = { green: "", amber: "bg-warn-soft/70", red: "bg-danger-soft", unknown: "" };
const STATUS_TEXT: Record<CoachingStatus, string> = { green: "on target", amber: "within 20% of target", red: "off target", unknown: "not enough data" };
const BEHAVIOUR = COACHING_TABLE_METRICS.filter((m) => coachingMetricGroup(m) === "behaviour");
const RESULTS = COACHING_TABLE_METRICS.filter((m) => coachingMetricGroup(m) === "results");

export function StatusDot({ status }: { status: CoachingStatus }) {
  const dot = DOT[status];
  return dot ? <span aria-hidden="true" className={`inline-block size-2 shrink-0 rounded-full ${dot}`} /> : null;
}

export function CoachingDotLegend() {
  return (
    <ul aria-label="Key" className="flex flex-wrap items-center gap-x-4 gap-y-2 text-[14px] text-muted">
      {(["green", "amber", "red"] as const).map((status) => (
        <li key={status} className="flex items-center gap-2">
          <StatusDot status={status} />
          {STATUS_TEXT[status].replace(/^./, (c) => c.toUpperCase())}
        </li>
      ))}
      <li className="flex items-center gap-2">
        <span aria-hidden="true">—</span> Not enough data
      </li>
      <li className="flex items-center gap-2">
        <span aria-hidden="true" className="text-muted/80">55</span> No data yet, counted at the team median or 50 points
      </li>
    </ul>
  );
}

export function CoverageIcon({ coverage }: { coverage: number }) {
  if (coverage >= 1) return null;
  const pct = Math.round(coverage * 100);
  return (
    <span title={`Data coverage ${pct}%`} className="inline-flex items-center text-muted">
      <svg aria-hidden="true" viewBox="0 0 16 16" className="size-3.5">
        <circle cx="8" cy="8" r="6.5" fill="none" stroke="currentColor" strokeWidth="1.5" />
        <path d={`M8 8 L8 1.5 A6.5 6.5 0 ${coverage > 0.5 ? 1 : 0} 1 ${8 + 6.5 * Math.sin(2 * Math.PI * coverage)} ${8 - 6.5 * Math.cos(2 * Math.PI * coverage)} Z`} fill="currentColor" />
      </svg>
      <span className="sr-only">Data coverage {pct}%</span>
    </span>
  );
}

function cellTitle(metric: CoachingMetricId, cell: Cell | undefined): string {
  if (!cell) return "Not enough data";
  if (cell.value === null && cell.filledPoints !== null) return `No data yet: counts as ${formatPoints(cell.filledPoints)} points in the score`;
  if (cell.value === null) return "Not enough data";
  const longer = windowLabel(cell.windowDays);
  const status = STATUS_TEXT[cell.status].replace(/^./, (c) => c.toUpperCase());
  return longer && COACHING_WINDOW_LABELS[metric] === "28 d" ? `${status} · measured over 90 days (too little in 28)` : status;
}

function cellLabel(name: string, metric: CoachingMetricId, cell: Cell | undefined): string {
  const value = !cell || cell.value === null ? (cell?.filledPoints !== null && cell ? `no data yet, counts as ${formatPoints(cell.filledPoints)} points` : "not enough data") : `${formatCoachingValue(metric, cell.value)}, ${STATUS_TEXT[cell.status]}`;
  return `${name}, ${COACHING_METRIC_LABELS[metric]}: ${value}. Show the leads behind it`;
}

export function CoachingTable({ brokers, week }: { brokers: CoachingOverviewBroker[]; week: string | null }) {
  const [open, setOpen] = useState<{ brokerId: string; metric: CoachingMetricId } | null>(null);
  const trigger = useRef<HTMLButtonElement | null>(null);
  const header = (metric: CoachingMetricId, first: boolean) => {
    const target = brokers.find((b) => b.metrics[metric]?.target !== null)?.metrics[metric]?.target ?? null;
    return (
      <th key={metric} scope="col" className={`sticky top-9 z-20 min-w-[112px] border-b border-line bg-white px-2 pt-1 pb-2.5 text-left align-bottom ${first ? "border-l pl-3" : ""}`}>
        <span className="block text-[14px] leading-tight font-semibold text-ink">
          {COACHING_METRIC_LABELS[metric]} <span className="font-normal whitespace-nowrap text-muted">· {COACHING_WINDOW_LABELS[metric]}</span>
        </span>
        <span className="mt-0.5 block text-[12px] font-normal text-muted tabular-nums">{formatCoachingTarget(metric, target)}</span>
      </th>
    );
  };

  return (
    <>
      <div className="relative max-h-[78vh] overflow-auto rounded-xl border border-line">
        <table className="w-full min-w-[1520px] border-separate border-spacing-0 text-left">
          <thead>
            <tr className="text-[13px] font-semibold text-muted">
              <th scope="col" className="sticky top-0 left-0 z-30 h-9 w-[150px] max-w-[150px] min-w-[150px] sm:w-[210px] sm:max-w-[210px] sm:min-w-[210px] bg-white" />
              <th scope="col" className="sticky top-0 z-30 h-9 bg-white sm:left-[210px]" />
              <th scope="colgroup" colSpan={BEHAVIOUR.length} className="sticky top-0 z-20 h-9 bg-white px-2 align-bottom font-semibold">
                Behaviour
              </th>
              <th scope="colgroup" colSpan={RESULTS.length} className="sticky top-0 z-20 h-9 border-l border-line bg-white px-3 align-bottom font-semibold">
                Results
              </th>
            </tr>
            <tr className="text-[14px]">
              <th scope="col" className="sticky top-9 left-0 z-30 w-[150px] max-w-[150px] min-w-[150px] sm:w-[210px] sm:max-w-[210px] sm:min-w-[210px] border-b border-line bg-white px-4 pt-1 pb-2.5 align-bottom font-semibold">
                Broker
              </th>
              <th scope="col" className="sticky top-9 z-30 border-b border-line bg-white px-3 pt-1 pb-2.5 align-bottom font-semibold sm:left-[210px] sm:border-r">
                Score
              </th>
              {BEHAVIOUR.map((m) => header(m, false))}
              {RESULTS.map((m, i) => header(m, i === 0))}
            </tr>
          </thead>
          <tbody>
            {brokers.map((row) => (
              <tr key={row.brokerId} className="group">
                <th scope="row" className="sticky left-0 z-10 w-[150px] max-w-[150px] min-w-[150px] sm:w-[210px] sm:max-w-[210px] sm:min-w-[210px] border-b border-line bg-white px-4 py-2.5 text-left font-normal group-last:border-b-0">
                  <Link
                    href={`/admin/coaching/${row.brokerId}${week ? `?week=${encodeURIComponent(week)}` : ""}`}
                    className="block truncate font-bold text-brand underline-offset-2 hover:underline"
                  >
                    {row.name}
                  </Link>
                  <span className="mt-1 inline-block rounded-full bg-neutral-soft px-2 py-0.5 text-[12px] font-semibold text-muted">{row.tag}</span>
                </th>
                <td className="z-10 border-b border-line bg-white px-3 py-2.5 whitespace-nowrap group-last:border-b-0 sm:sticky sm:left-[210px] sm:border-r">
                  <span className="flex items-baseline gap-2">
                    <span className="text-[20px] leading-none font-extrabold text-ink tabular-nums">{row.score === null ? "—" : Math.round(row.score)}</span>
                    {row.provisional && row.score !== null ? <span className="text-[12px] font-semibold text-muted">prov.</span> : null}
                    <TrendArrow trend={row.trend} />
                    <CoverageIcon coverage={row.coverage} />
                  </span>
                </td>
                {COACHING_TABLE_METRICS.map((metric) => {
                  const cell = row.metrics[metric];
                  const filled = cell && cell.value === null && cell.filledPoints !== null;
                  const status = cell?.status ?? "unknown";
                  return (
                    <td key={metric} className={`border-b border-line p-1 group-last:border-b-0 ${metric === RESULTS[0] ? "border-l" : ""}`}>
                      <button
                        type="button"
                        title={cellTitle(metric, cell)}
                        aria-label={cellLabel(row.name, metric, cell)}
                        onClick={(e) => {
                          trigger.current = e.currentTarget;
                          setOpen({ brokerId: row.brokerId, metric });
                        }}
                        className={`flex min-h-11 w-full items-center gap-1.5 rounded-md px-2 text-[15px] whitespace-nowrap tabular-nums transition-colors hover:bg-brand-soft focus-visible:bg-brand-soft ${filled || !cell || cell.value === null ? "" : TINT[status]}`}
                      >
                        {filled ? (
                          <span className="text-muted/80">{formatPoints(cell.filledPoints)}</span>
                        ) : !cell || cell.value === null ? (
                          <span className="text-muted">—</span>
                        ) : (
                          <>
                            <StatusDot status={status} />
                            <span className="font-semibold text-ink">{formatCoachingValue(metric, cell.value)}</span>
                          </>
                        )}
                      </button>
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {open ? (
        <MetricDetailDialog
          brokerId={open.brokerId}
          metric={open.metric}
          week={week}
          onClose={() => {
            setOpen(null);
            trigger.current?.focus();
          }}
        />
      ) : null}
    </>
  );
}

function TrendArrow({ trend }: { trend: number | null }) {
  if (trend === null || Math.round(trend) === 0) return null;
  const up = trend > 0;
  return (
    <span className={`text-[12px] font-semibold tabular-nums ${up ? "text-success" : "text-danger"}`}>
      <span aria-hidden="true">{up ? "▲" : "▼"}</span>
      {Math.abs(Math.round(trend))}
      <span className="sr-only"> {up ? "up" : "down"} on the 4-week average</span>
    </span>
  );
}
