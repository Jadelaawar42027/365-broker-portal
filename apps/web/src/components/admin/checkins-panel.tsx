/**
 * File: apps/web/src/components/admin/checkins-panel.tsx
 * Purpose: The "Check-ins" panel on screen 3c: the 365 Yachts AI's welcome nudge and day 3, 30, 60 and 90 check-ins for
 * this broker, in send order, each with when it was sent, the broker's reply, the sentiment the AI read from it and an
 * "Escalated" badge when the AI flagged it to leadership. Kinds the AI hasn't reported yet show "Not sent yet".
 *
 * Functions:
 * - CheckinsPanel({ checkins }): renders the timeline.
 */
import { CHECKIN_SENTIMENT_LABELS, CHECKIN_SENTIMENT_TONES, checkinStatusText, checkinTimeline, type CheckinRecord } from "@bp/shared";
import { AlertIcon } from "@/components/ui/icons";
import { Pill } from "@/components/ui/pill";
import { formatDate } from "@/lib/format";

export function CheckinsPanel({ checkins }: { checkins: CheckinRecord[] }) {
  const timeline = checkinTimeline(checkins);
  return (
    <section aria-labelledby="checkins-title" className="rounded-2xl border border-line bg-white px-6 py-6">
      <h2 id="checkins-title" className="text-xl font-bold">
        Check-ins
      </h2>
      <p className="mt-1 text-base text-muted">What the 365 Yachts AI sent this broker by text, and how they replied.</p>
      <ol className="mt-5 space-y-5">
        {timeline.map((entry, index) => {
          const record = entry.record;
          const sent = Boolean(record?.sentAt);
          return (
            <li key={entry.kind} className="relative flex gap-4">
              <span aria-hidden="true" className="flex flex-col items-center">
                <span className={`mt-1.5 size-3 shrink-0 rounded-full ${sent ? "bg-brand" : "border-2 border-[#a9b8cf] bg-white"}`} />
                {index < timeline.length - 1 ? <span className="mt-1 w-px flex-1 bg-line" /> : null}
              </span>
              <div className="min-w-0 flex-1 pb-1">
                <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
                  <h3 className="text-lg font-bold">{entry.label}</h3>
                  {record?.sentiment ? <Pill tone={CHECKIN_SENTIMENT_TONES[record.sentiment]}>{CHECKIN_SENTIMENT_LABELS[record.sentiment]}</Pill> : null}
                  {record?.escalated ? (
                    <Pill tone="danger" className="gap-1.5">
                      <AlertIcon className="size-4" />
                      Escalated
                    </Pill>
                  ) : null}
                </div>
                <p className="mt-1 text-base text-muted">
                  {record?.sentAt ? `Sent ${formatDate(record.sentAt)} · ` : ""}
                  {checkinStatusText(record)}
                </p>
                {!record ? <p className="mt-1 text-base text-muted">{entry.description}</p> : null}
                {record?.replyText ? (
                  <blockquote className="mt-2 rounded-xl bg-page px-4 py-3 text-base leading-relaxed break-words whitespace-pre-line">“{record.replyText}”</blockquote>
                ) : null}
              </div>
            </li>
          );
        })}
      </ol>
    </section>
  );
}
