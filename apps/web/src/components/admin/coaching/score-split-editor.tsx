/**
 * File: apps/web/src/components/admin/coaching/score-split-editor.tsx
 * Purpose: The score split on the coaching targets page: how much results weigh in the score, typed as a whole
 * percentage, with behaviour shown as the rest, who changed it last, and a Save button. Saves to the API, which
 * range-checks, logs the change and audit-logs it, then refreshes the page so the change log shows it.
 *
 * Functions:
 * - ScoreSplitEditor({ resultsPercent, updatedByName, updatedAt }): renders the split and saves it.
 * - save(event): checks the typed value, sends it and shows "Saved", or shows the error and moves focus back to the field.
 */
"use client";

import { splitRangeError } from "@bp/shared";
import { useRouter } from "next/navigation";
import { useRef, useState, type FormEvent } from "react";
import { buttonClasses } from "@/components/ui/button";
import { inputClasses } from "@/components/ui/misc";
import { apiRequest, ApiError } from "@/lib/api-client";
import { formatDate } from "@/lib/format";

export function ScoreSplitEditor({ resultsPercent, updatedByName, updatedAt }: { resultsPercent: number; updatedByName: string; updatedAt: string }) {
  const router = useRouter();
  const [value, setValue] = useState(String(resultsPercent));
  const inputRef = useRef<HTMLInputElement>(null);
  const [state, setState] = useState<"idle" | "saving" | "saved">("idle");
  const [error, setError] = useState<string | null>(null);
  const typed = Number(value.replace(/[\s%]/g, ""));
  const behaviour = value.trim() !== "" && splitRangeError(typed) === null ? 100 - typed : null;

  async function save(event: FormEvent) {
    event.preventDefault();
    const problem = value.trim() === "" ? "Enter a percentage." : splitRangeError(typed);
    if (problem) {
      setError(problem);
      inputRef.current?.focus();
      return;
    }
    setState("saving");
    setError(null);
    try {
      await apiRequest("/v1/admin/coaching/score-split", { method: "PUT", body: { resultsPercent: typed } });
      setState("saved");
      router.refresh();
    } catch (caught) {
      setError(caught instanceof ApiError ? caught.message : "Couldn't save the split. Please try again.");
      inputRef.current?.focus();
      setState("idle");
    }
  }

  return (
    <form onSubmit={save} className="grid gap-x-4 gap-y-2 py-4 sm:grid-cols-[minmax(0,14rem)_minmax(0,1fr)_auto] sm:items-center">
      <div>
        <label htmlFor="score-split-results" className="text-[17px] font-bold">
          Results
        </label>
        <p className="text-[14px] text-muted">
          Last changed by {updatedByName} on {formatDate(updatedAt)}
        </p>
      </div>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <span className="flex items-center gap-2">
          <span className="w-20 shrink-0">
            <input
              ref={inputRef}
              id="score-split-results"
              name="resultsPercent"
              inputMode="numeric"
              autoComplete="off"
              spellCheck={false}
              value={value}
              onChange={(event) => (setValue(event.target.value), setState("idle"), setError(null))}
              aria-invalid={error ? true : undefined}
              aria-describedby={error ? "score-split-error score-split-rest" : "score-split-rest"}
              className={`${inputClasses()} text-right tabular-nums`}
            />
          </span>
          <span className="text-[17px] text-muted">%</span>
        </span>
        <span id="score-split-rest" className="text-[17px]">
          Behaviour <span className="font-semibold tabular-nums">{behaviour === null ? "—" : `${behaviour}%`}</span>
        </span>
      </div>
      <div className="flex items-center gap-3">
        <button type="submit" disabled={state === "saving"} aria-label="Save score split" className={buttonClasses("navy")}>
          {state === "saving" ? "Saving…" : "Save"}
        </button>
        <span role="status" className="min-w-12 text-base font-semibold text-success">
          {state === "saved" ? "Saved" : ""}
        </span>
      </div>
      {error ? (
        <p id="score-split-error" role="alert" className="text-[15px] text-danger sm:col-span-3">
          {error}
        </p>
      ) : null}
    </form>
  );
}
