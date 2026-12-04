/**
 * File: packages/shared/src/index.ts
 * Purpose: Public entry of @bp/shared, the code both the web app and the API import (constants, schemas,
 * onboarding rules, step-video rules, metrics maths, permissions, chapters, WhatsApp and SMS links, training rules, account provisioning rules, the bot API and check-ins, lead-to-broker matching and contract). Safe to use in the browser.
 *
 * Functions:
 * - none
 */
export const PRODUCT_NAME = "365 Yachts Broker Portal";

export * from "./api";
export * from "./api-steps";
export * from "./api-training";
export * from "./api-coaching";
export * from "./coaching-one-on-one";
export * from "./coaching-targets";
export * from "./chapters";
export * from "./commission";
export * from "./contact";
export * from "./contracts";
export * from "./constants";
export * from "./files";
export * from "./guidance";
export * from "./matching";
export * from "./metrics";
export * from "./next-step";
export * from "./permissions";
export * from "./provisioning";
export * from "./api-provisioning";
export * from "./api-bot";
export * from "./checkins";
export * from "./sms";
export * from "./schemas";
export * from "./status-labels";
export * from "./step-machine";
export * from "./step-videos";
export * from "./training";
export * from "./whatsapp";
