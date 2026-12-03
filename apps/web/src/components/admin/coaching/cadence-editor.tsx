/**
 * File: apps/web/src/components/admin/coaching/cadence-editor.tsx
 * Purpose: One row of the follow-up cadence form on the coaching targets page: a lead tier (Buy Now, Active, ...), its
 * expected contact rhythm and its grace limit, both typed in working days, who changed it last, and a Save button.
 * Saves both numbers together to the API, which range-checks them, logs the change and audit-logs it, then refreshes
 * the page so the change log shows it.
 *
 * Functions:
 * - CadenceEditor({ tier, limitDays, graceDays, updatedByName, updatedAt }): renders the row and saves it.
 * - save(event): checks the typed days, sends them and shows "Saved", or shows the error and moves focus to the field to
 *   fix (the rhythm when it is not valid, else the grace limit).
 * - DaysField({ id, label, value, onChange, invalid, describedBy, inputRef }): one labelled working-days input.
 */
"use client";

import { cadenceRangeError } from "@bp/shared";
import { useRouter } from "next/navigation";
import { useRef, useState, type FormEvent, type RefObject } from "react";
import { buttonClasses } from "@/components/ui/button";
import { inputClasses } from "@/components/ui/misc";
import { apiRequest, ApiError } from "@/lib/api-client";
import { formatDate } from "@/lib/format";

function DaysField({
  id,
  label,
  value,
  onChange,
  invalid,
  describedBy,
  inputRef,
}: {
  id: string;
  label: string;
  value: string;
  onChange: (value: string) => void;
  invalid: boolean;
  describedBy: string | undefined;
  inputRef?: RefObject<HTMLInputElement | null>;
}) {
  return (
    <span className="flex items-center gap-2">
      <label htmlFor={id} className="w-20 text-[15px] text-muted sm:w-auto">
        {label}
      </label>
      <span className="w-16 shrink-0">
        <input
          ref={inputRef}
          id={id}
          name={id}
          inputMode="numeric"
          autoComplete="off"
          spellCheck={false}
          value={value}
          onChange={(event) => onChange(event.target.value)}
          aria-invalid={invalid ? true : undefined}
          aria-describedby={describedBy}
          className={`${inputClasses()} text-right tabular-nums`}
        />
      </span>
      <span className="text-[15px] text-muted">working days</span>
    </span>
  );
}

export function CadenceEditor({
  tier,
  limitDays,
  graceDays,
  updatedByName,
  updatedAt,
}: {
  tier: string;
  limitDays: number;
  graceDays: number;
  updatedByName: string;
  updatedAt: string;
}) {
  const router = useRouter();
  const [limit, setLimit] = useState(String(limitDays));
  const [grace, setGrace] = useState(String(graceDays));
  const limitRef = useRef<HTMLInputElement>(null);
  const graceRef = useRef<HTMLInputElement>(null);
  const [state, setState] = useState<"idle" | "saving" | "saved">("idle");
  const [error, setError] = useState<string | null>(null);
  const key = tier.toLowerCase().replace(/[^a-z0-9]+/g, "-");
  const errorId = `cadence-error-${key}`;

  async function save(event: FormEvent) {
    event.preventDefault();
    const typedLimit = Number(limit.trim());
    const typedGrace = Number(grace.trim());
    const problem = limit.trim() === "" || grace.trim() === "" ? "Enter both numbers of working days." : cadenceRangeError(typedLimit, typedGrace);
    if (problem) {
      setError(problem);
      const limitOk = limit.trim() !== "" && Number.isInteger(typedLimit) && cadenceRangeError(typedLimit, typedLimit) === null;
      (limitOk ? graceRef : limitRef).current?.focus();
      return;
    }
    setState("saving");
    setError(null);
    try {
      await apiRequest(`/v1/admin/coaching/cadence/${encodeURIComponent(tier)}`, { method: "PUT", body: { limitDays: typedLimit, graceDays: typedGrace } });
      setState("saved");
      router.refresh();
    } catch (caught) {
      setError(caught instanceof ApiError ? caught.message : "Couldn't save the cadence. Please try again.");
      limitRef.current?.focus();
      setState("idle");
    }
  }

  const change = (set: (v: string) => void) => (v: string) => (set(v), setState("idle"), setError(null));
  return (
    <form
      onSubmit={save}
      aria-label={`${tier} follow-up cadence`}
      className="grid gap-x-4 gap-y-2 border-b border-line py-4 last:border-b-0 sm:grid-cols-[minmax(0,14rem)_minmax(0,1fr)_auto] sm:items-center"
    >
      <div>
        <p className="text-[17px] font-bold">{tier}</p>
        <p className="text-[14px] text-muted">
          Last changed by {updatedByName} on {formatDate(updatedAt)}
        </p>
      </div>
      <div className="flex flex-wrap items-center gap-x-5 gap-y-2">
        <DaysField
          id={`cadence-limit-${key}`}
          label="Every"
          value={limit}
          onChange={change(setLimit)}
          invalid={!!error}
          describedBy={error ? errorId : undefined}
          inputRef={limitRef}
        />
        <DaysField
          id={`cadence-grace-${key}`}
          label="Grace"
          value={grace}
          onChange={change(setGrace)}
          invalid={!!error}
          describedBy={error ? errorId : undefined}
          inputRef={graceRef}
        />
      </div>
      <div className="flex items-center gap-3">
        <button type="submit" disabled={state === "saving"} aria-label={`Save ${tier} cadence`} className={buttonClasses("navy")}>
          {state === "saving" ? "Saving…" : "Save"}
        </button>
        <span role="status" className="min-w-12 text-base font-semibold text-success">
          {state === "saved" ? "Saved" : ""}
        </span>
      </div>
      {error ? (
        <p id={errorId} role="alert" className="text-[15px] text-danger sm:col-span-3">
          {error}
        </p>
      ) : null}
    </form>
  );
}
