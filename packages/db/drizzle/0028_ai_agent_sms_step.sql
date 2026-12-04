/*
 * File: packages/db/drizzle/0028_ai_agent_sms_step.sql
 * Purpose: Hand-written data migration for step 1 "ai_agent": SMS is now the 365 Yachts AI's main channel, so the step
 * asks the broker to text the AI to say hello and says the step ticks itself off once the AI receives the message (the
 * bot reports it on POST /v1/bot/brokers/:phone/first-contact). Updates the summary, intro, instructions, What to do
 * bullets and the confirm label (still shown while PORTAL_BOT_API_SECRET is unset). Every change only runs while the
 * step still has the exact earlier seeded value, so admin edits are left alone, and running it again changes nothing.
 * Writes audit_log rows. Keep in step with packages/db/src/seed/steps.ts and step-guidance.ts.
 *
 * Functions:
 * - none
 */
WITH updated AS (
  UPDATE onboarding_steps
  SET summary = $g$Text the 365 Yachts AI to say hello. The step ticks itself off once the AI receives your message.$g$, updated_at = now()
  WHERE key = 'ai_agent' AND summary = $g$Watch Aj introduce your personal AI agent. Takes about 5 minutes.$g$
  RETURNING id
)
INSERT INTO audit_log (action, entity_type, entity_id, before, after)
SELECT 'step.copy_updated', 'onboarding_step', id, jsonb_build_object('summary', $g$Watch Aj introduce your personal AI agent. Takes about 5 minutes.$g$), jsonb_build_object('summary', $g$Text the 365 Yachts AI to say hello. The step ticks itself off once the AI receives your message.$g$)
FROM updated;
--> statement-breakpoint
WITH updated AS (
  UPDATE onboarding_steps
  SET intro = $g$Part 2 of Start here: Aj introduces your personal AI agent. Then text the 365 Yachts AI to say hello: this step ticks itself off once the AI receives your message.$g$, updated_at = now()
  WHERE key = 'ai_agent' AND intro = $g$Part 2 of Start here: Aj introduces your personal AI agent.$g$
  RETURNING id
)
INSERT INTO audit_log (action, entity_type, entity_id, before, after)
SELECT 'step.copy_updated', 'onboarding_step', id, jsonb_build_object('intro', $g$Part 2 of Start here: Aj introduces your personal AI agent.$g$), jsonb_build_object('intro', $g$Part 2 of Start here: Aj introduces your personal AI agent. Then text the 365 Yachts AI to say hello: this step ticks itself off once the AI receives your message.$g$)
FROM updated;
--> statement-breakpoint
WITH updated AS (
  UPDATE onboarding_steps
  SET instructions_md = $g$1. Watch Part 2: Aj introduces your personal AI agent.
2. Tap Text the 365 Yachts AI and send the hello message that's filled in for you.
3. That's it: this step ticks itself off once the AI receives your message.$g$, updated_at = now()
  WHERE key = 'ai_agent' AND instructions_md = $g$1. Watch Part 2: Aj introduces your personal AI agent.
2. Tick the box to say you've watched it.$g$
  RETURNING id
)
INSERT INTO audit_log (action, entity_type, entity_id, before, after)
SELECT 'step.copy_updated', 'onboarding_step', id, jsonb_build_object('instructions_md', $g$1. Watch Part 2: Aj introduces your personal AI agent.
2. Tick the box to say you've watched it.$g$), jsonb_build_object('instructions_md', $g$1. Watch Part 2: Aj introduces your personal AI agent.
2. Tap Text the 365 Yachts AI and send the hello message that's filled in for you.
3. That's it: this step ticks itself off once the AI receives your message.$g$)
FROM updated;
--> statement-breakpoint
WITH updated AS (
  UPDATE onboarding_steps
  SET todo_items = ARRAY[$g$Watch the video above: Aj introduces your personal AI agent.$g$, $g$Tap Text the 365 Yachts AI and send the hello message. This step ticks itself off once the AI receives it.$g$, $g$Stuck? Tap Message Shelly on WhatsApp on any step.$g$]::text[], updated_at = now()
  WHERE key = 'ai_agent' AND todo_items = ARRAY[$g$Watch the video above: Aj introduces your personal AI agent.$g$, $g$Stuck? Tap Message Shelly on WhatsApp on any step.$g$, $g$Tick the box below once you've watched it.$g$]::text[]
  RETURNING id
)
INSERT INTO audit_log (action, entity_type, entity_id, before, after)
SELECT 'step.guidance_updated', 'onboarding_step', id, jsonb_build_object('todoItems', to_jsonb(ARRAY[$g$Watch the video above: Aj introduces your personal AI agent.$g$, $g$Stuck? Tap Message Shelly on WhatsApp on any step.$g$, $g$Tick the box below once you've watched it.$g$]::text[])), jsonb_build_object('todoItems', to_jsonb(ARRAY[$g$Watch the video above: Aj introduces your personal AI agent.$g$, $g$Tap Text the 365 Yachts AI and send the hello message. This step ticks itself off once the AI receives it.$g$, $g$Stuck? Tap Message Shelly on WhatsApp on any step.$g$]::text[]))
FROM updated;
--> statement-breakpoint
WITH updated AS (
  UPDATE onboarding_steps
  SET config = config || jsonb_build_object('confirmLabel', $g$I've texted the 365 Yachts AI$g$), updated_at = now()
  WHERE key = 'ai_agent' AND config ->> 'confirmLabel' = $g$I've watched the AI agent video$g$
  RETURNING id
)
INSERT INTO audit_log (action, entity_type, entity_id, before, after)
SELECT 'step.config_updated', 'onboarding_step', id, jsonb_build_object('confirmLabel', $g$I've watched the AI agent video$g$), jsonb_build_object('confirmLabel', $g$I've texted the 365 Yachts AI$g$)
FROM updated;
