/**
 * File: apps/web/src/components/broker/ai-agent-chat.tsx
 * Purpose: The "Text the 365 Yachts AI" card on the AI agent step (step 1). SMS is the AI's main channel: the button is
 * an sms: link to AI_AGENT_SMS_NUMBER with the broker's hello message filled in. A small WhatsApp link to the AI is kept
 * as a second way only while SUPPORT_WHATSAPP_NUMBER is set (and is the main button when no SMS number is set). When the
 * 365 Yachts AI ticks the step off itself, the card says so; once the step is done it says the AI got the message.
 *
 * Functions:
 * - AiAgentChat({ brokerName, aiAgent, whatsAppEnabled, done }): renders the card, or null when neither link can be built.
 */
import { buildAiAgentMessage, buildAiAgentSmsLink, buildAiAgentWhatsAppLink, type MeResponse } from "@bp/shared";
import { buttonClasses } from "@/components/ui/button";
import { CheckIcon, MessageIcon, WhatsAppIcon } from "@/components/ui/icons";

export function AiAgentChat({
  brokerName,
  aiAgent,
  whatsAppEnabled,
  done,
}: {
  brokerName: string | null;
  aiAgent: MeResponse["aiAgent"];
  whatsAppEnabled: boolean;
  done: boolean;
}) {
  const smsHref = buildAiAgentSmsLink({ number: aiAgent.smsNumber, brokerName });
  const whatsAppHref = whatsAppEnabled ? buildAiAgentWhatsAppLink({ brokerName }) : null;
  if (!smsHref && !whatsAppHref) return null;
  const message = buildAiAgentMessage({ brokerName });
  return (
    <section aria-labelledby="ai-agent-chat-title" className="rounded-2xl border border-line bg-white px-6 py-6 sm:px-7">
      <h2 id="ai-agent-chat-title" className="text-xl font-bold">
        Text the 365 Yachts AI to say hello
      </h2>
      <p className="mt-2 text-lg leading-relaxed text-muted">
        {smsHref ? "Your messages app" : "WhatsApp"} opens with this message ready to send: “{message}”
      </p>
      {done ? (
        <p role="status" className="mt-4 flex items-center gap-2 text-lg font-semibold text-success">
          <CheckIcon className="size-5 shrink-0" />
          The 365 Yachts AI got your message. This step is done.
        </p>
      ) : aiAgent.autoCompletes ? (
        <p className="mt-3 text-lg leading-relaxed">This step ticks itself off once the AI receives your message.</p>
      ) : null}
      {smsHref ? (
        <a href={smsHref} className={`${buttonClasses("primary", "lg")} mt-5 w-full sm:w-auto`}>
          <MessageIcon className="size-6" />
          Text the 365 Yachts AI
        </a>
      ) : (
        <a href={whatsAppHref!} target="_blank" rel="noopener noreferrer" className={`${buttonClasses("whatsapp", "lg")} mt-5 w-full sm:w-auto`}>
          <WhatsAppIcon className="size-6" />
          Message the 365 Yachts AI on WhatsApp
          <span className="sr-only">(opens WhatsApp in a new tab)</span>
        </a>
      )}
      {smsHref && whatsAppHref ? (
        <p className="mt-4 text-base">
          <a
            href={whatsAppHref}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex min-h-11 items-center gap-2 font-semibold text-brand underline underline-offset-4 hover:text-brand-dark focus-visible:rounded focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand"
          >
            <WhatsAppIcon className="size-5" />
            Or message the AI on WhatsApp
            <span className="sr-only">(opens WhatsApp in a new tab)</span>
          </a>
        </p>
      ) : null}
    </section>
  );
}
