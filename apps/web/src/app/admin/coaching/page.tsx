/**
 * File: apps/web/src/app/admin/coaching/page.tsx
 * Purpose: The Coaching team overview for leadership (with a link to edit the targets): team totals, who needs a 1:1 this week (full scores only, highest
 * first, as collapsed bars that open to plain-language details), and the All brokers table (CoachingTable: score, trend,
 * coverage marker and the eleven metrics, each cell opening the leads behind it), full scores highest first, then
 * provisional ("prov."), then no score A-Z ("—"), with the key. Numbers come from the coach
 * service's frozen Monday snapshot for the chosen week.
 *
 * Functions:
 * - CoachingOverviewPage({ searchParams }): loads the overview for ?week= (default the newest) and renders the screen.
 * - pct(value): a 0-1 share as "82%", or "—".
 */
import {
  formatWorkMinutes,
  type CoachingOverviewResponse,
} from "@bp/shared";
import type { Metadata } from "next";
import Link from "next/link";
import { CoachingDotLegend, CoachingTable } from "@/components/admin/coaching/coaching-table";
import { OneOnOneList } from "@/components/admin/coaching/one-on-one-list";
import { NotConnected } from "@/components/admin/coaching/status";
import { WeekPicker } from "@/components/admin/coaching/week-picker";
import { StatCard } from "@/components/admin/stat-card";
import { Card } from "@/components/ui/misc";
import { serverGet } from "@/lib/server-api";

export const metadata: Metadata = { title: "Coaching · 365 Yachts admin" };

function pct(value: number | null): string {
  return value === null ? "—" : `${Math.round(value * 100)}%`;
}

export default async function CoachingOverviewPage({ searchParams }: { searchParams: Promise<{ week?: string }> }) {
  const { week } = await searchParams;
  const { status, data } = await serverGet<CoachingOverviewResponse>(`/v1/admin/coaching/overview${week ? `?week=${encodeURIComponent(week)}` : ""}`);

  return (
    <div className="space-y-6">
      <div className="flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <h1 className="text-[35px] leading-tight font-extrabold tracking-tight">Coaching</h1>
          <p className="mt-1 text-[17px] text-muted">What each broker controls, against target · last 28 days · highest score first</p>
        </div>
        <div className="flex flex-wrap items-end gap-3">
          <Link href="/admin/coaching/targets" className="inline-flex min-h-11 items-center text-base font-semibold text-brand underline-offset-2 hover:underline">
            Edit targets
          </Link>
          {data ? <WeekPicker weeks={data.weeks} current={data.week?.weekStart ?? null} /> : null}
        </div>
      </div>

      {status === 503 || !data ? (
        <NotConnected />
      ) : !data.week ? (
        <Card className="px-6 py-6">
          <p className="text-[17px] text-muted">No weekly snapshot yet. The first one is frozen on Monday at 06:00 ET.</p>
        </Card>
      ) : (
        <>
          <section aria-label="Team totals" className="grid gap-4 sm:grid-cols-2 xl:grid-cols-5">
            <StatCard label="Team score" value={data.totals.teamScore === null ? "—" : String(data.totals.teamScore)} detail="Average of non-provisional scores" />
            <StatCard label="Deadlines met on time" value={pct(data.totals.onTimeRate)} detail="New leads, after consultations and no-shows, agreed dates" />
            <StatCard label="Median follow-up" value={formatWorkMinutes(data.totals.medianFollowMinutes)} detail="Working time from a call's end to the next touch" />
            <StatCard label="Calls reviewed" value={data.totals.callsReviewed === null ? "—" : String(data.totals.callsReviewed)} detail="Calls in the last 28 days with a scored review" />
            <StatCard label="Excuses to confirm" value={String(data.totals.excusesToConfirm)} detail="Found only in a broker note" />
          </section>

          <section aria-labelledby="needs-1on1" className="space-y-3">
            <h2 id="needs-1on1" className="text-xl font-bold">
              Needs a 1:1 this week
            </h2>
            {data.needsOneOnOne.length === 0 ? (
              <Card className="px-6 py-5">
                <p className="text-[17px] text-muted">Nobody is off target or dropping this week.</p>
              </Card>
            ) : (
              <OneOnOneList items={data.needsOneOnOne} week={week ?? data.week?.weekStart ?? null} />
            )}
          </section>

          <Card as="section" className="space-y-4 px-5 py-5">
            <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
              <h2 className="text-xl font-bold">All brokers</h2>
              <CoachingDotLegend />
            </div>
            <CoachingTable brokers={data.brokers} week={week ?? data.week?.weekStart ?? null} />
          </Card>
        </>
      )}
    </div>
  );
}
