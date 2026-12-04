/**
 * File: packages/shared/test/sms.test.ts
 * Purpose: Tests for the sms: links the AI agent step uses (AI_AGENT_SMS_NUMBER): the number is cleaned to E.164, the
 * message is URL-encoded after "?&body=" (the form both iOS and Android read), a missing or invalid number gives no
 * link, and the AI agent link carries the broker's hello message.
 *
 * Functions:
 * - none
 */
import { describe, expect, it } from "vitest";
import { buildAiAgentSmsLink, buildSmsLink, normalizeSmsNumber } from "../src/sms";

describe("normalizeSmsNumber", () => {
  it("keeps an E.164 number and strips spaces and punctuation", () => {
    expect(normalizeSmsNumber("+19547381542")).toBe("+19547381542");
    expect(normalizeSmsNumber(" +1 (954) 738-1542 ")).toBe("+19547381542");
  });

  it("refuses a missing, local or malformed number", () => {
    for (const value of [null, undefined, "", "   ", "19547381542", "+1954", "+1 954 ABC 1542", "+11234567890"]) {
      expect(normalizeSmsNumber(value)).toBeNull();
    }
  });
});

describe("buildSmsLink", () => {
  it("builds sms:+number?&body= with the message encoded", () => {
    expect(buildSmsLink({ number: "+19547381542", message: "Hi & hello? 100%" })).toBe("sms:+19547381542?&body=Hi%20%26%20hello%3F%20100%25");
  });

  it("gives no link without a valid number", () => {
    expect(buildSmsLink({ number: null, message: "Hi" })).toBeNull();
    expect(buildSmsLink({ number: "954", message: "Hi" })).toBeNull();
  });
});

describe("buildAiAgentSmsLink", () => {
  it("texts the AI's number the broker's hello message", () => {
    expect(buildAiAgentSmsLink({ number: "+19547381542", brokerName: "Daniel Reyes" })).toBe(
      "sms:+19547381542?&body=Hey%20365%20Yachts%20AI%2C%20it's%20Daniel%20Reyes.%20I'm%20new%20here%20and%20doing%20my%20onboarding.",
    );
  });

  it("works without a name and gives nothing without a number", () => {
    expect(buildAiAgentSmsLink({ number: "+19547381542" })).toBe("sms:+19547381542?&body=Hey%20365%20Yachts%20AI.%20I'm%20new%20here%20and%20doing%20my%20onboarding.");
    expect(buildAiAgentSmsLink({ number: undefined, brokerName: "Daniel Reyes" })).toBeNull();
  });
});
