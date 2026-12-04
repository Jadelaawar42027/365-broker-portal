/**
 * File: apps/api/src/services/secrets.ts
 * Purpose: Constant-time checks for the shared secrets other services send instead of a session cookie (the lead-matching
 * key and the 365 Yachts AI's bot API secret), so a wrong guess takes as long to refuse as a nearly right one.
 *
 * Functions:
 * - secretsMatch(provided, expected): true when the two secrets are equal, compared in constant time over their SHA-256 hashes.
 * - bearerToken(request): the token in an "Authorization: Bearer <token>" header, or null.
 */
import type { FastifyRequest } from "fastify";
import { createHash, timingSafeEqual } from "node:crypto";

export function secretsMatch(provided: string, expected: string): boolean {
  const a = createHash("sha256").update(provided).digest();
  const b = createHash("sha256").update(expected).digest();
  return timingSafeEqual(a, b);
}

export function bearerToken(request: FastifyRequest): string | null {
  const authorization = request.headers.authorization;
  const bearer = authorization ? /^Bearer\s+(.+)$/i.exec(authorization.trim()) : null;
  return bearer ? bearer[1]!.trim() : null;
}
