import "server-only";

import { createHash, randomBytes } from "node:crypto";
import { cookies } from "next/headers";

const UUID_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SESSION_TOKEN_HEX_REGEX = /^[0-9a-f]{64}$/i;
const COOKIE_PREFIX = "classroom_session_";

// Default cookie validity: 24 hours in seconds
const DEFAULT_COOKIE_MAX_AGE_SECONDS = 86400;

/**
 * Validates that a string is a standard UUID.
 */
export function isValidParticipantId(participantId: string): boolean {
  return typeof participantId === "string" && UUID_REGEX.test(participantId.trim());
}

/**
 * Validates that a raw session token is a valid 64-character hexadecimal string.
 */
export function isValidSessionToken(rawToken: string): boolean {
  return typeof rawToken === "string" && SESSION_TOKEN_HEX_REGEX.test(rawToken.trim());
}

/**
 * Generates a cryptographically secure 256-bit random session token (64 hex characters).
 */
export function generateSessionToken(): string {
  return randomBytes(32).toString("hex");
}

/**
 * Computes the SHA-256 hash of a raw session token (returns 64 lowercase hex characters).
 * Stored in classroom_participants.session_token_hash; passed to Supabase RPCs.
 */
export function hashSessionToken(rawToken: string): string {
  if (!isValidSessionToken(rawToken)) {
    throw new Error("Cannot hash invalid session token; expected 64-character hex string.");
  }
  return createHash("sha256").update(rawToken.trim().toLowerCase()).digest("hex");
}

/**
 * Derives the participant-scoped cookie name.
 * Each participant has a distinct cookie name to guarantee cross-session isolation on shared browsers.
 */
export function getSessionCookieName(participantId: string): string {
  if (!isValidParticipantId(participantId)) {
    throw new Error(`Invalid participant UUID: "${participantId}"`);
  }
  return `${COOKIE_PREFIX}${participantId.trim().toLowerCase()}`;
}

/**
 * Reads the participant's raw session token from their participant-scoped HttpOnly cookie.
 * Returns null if the cookie is missing or invalid.
 */
export async function getParticipantSessionToken(
  participantId: string,
): Promise<string | null> {
  if (!isValidParticipantId(participantId)) {
    return null;
  }
  const cookieStore = await cookies();
  const cookieName = getSessionCookieName(participantId);
  const cookie = cookieStore.get(cookieName);
  if (!cookie?.value || !isValidSessionToken(cookie.value)) {
    return null;
  }
  return cookie.value.trim().toLowerCase();
}

/**
 * Sets the participant-scoped HttpOnly cookie containing the raw session token.
 * Uses Secure in production, SameSite=Lax, and root path.
 */
export async function setParticipantSessionToken(
  participantId: string,
  rawToken: string,
  maxAgeSeconds: number = DEFAULT_COOKIE_MAX_AGE_SECONDS,
): Promise<void> {
  if (!isValidParticipantId(participantId)) {
    throw new Error(`Cannot set session cookie: invalid participant ID "${participantId}".`);
  }
  if (!isValidSessionToken(rawToken)) {
    throw new Error("Cannot set session cookie: invalid raw token format (must be 64-char hex).");
  }

  const cookieStore = await cookies();
  const cookieName = getSessionCookieName(participantId);

  cookieStore.set(cookieName, rawToken.trim().toLowerCase(), {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax",
    path: "/",
    maxAge: maxAgeSeconds,
  });
}

/**
 * Clears the participant-scoped session cookie (e.g. upon finalization or invalidation).
 */
export async function clearParticipantSessionToken(
  participantId: string,
): Promise<void> {
  if (!isValidParticipantId(participantId)) {
    return;
  }
  const cookieStore = await cookies();
  const cookieName = getSessionCookieName(participantId);
  cookieStore.delete(cookieName);
}

export interface ResolvedParticipantSession {
  token: string;
  tokenHash: string;
  isExisting: boolean;
}

/**
 * Inspects incoming request cookies for an existing valid session token for this participant.
 * - If found: reuses the existing token (supports resuming an ongoing session).
 * - If not found: generates a fresh cryptographically secure token.
 *
 * NOTE: The cookie is NOT automatically set/persisted until the caller confirms the database
 * transaction succeeded and calls setParticipantSessionToken().
 */
export async function resolveSessionTokenForParticipant(
  participantId: string,
): Promise<ResolvedParticipantSession> {
  if (!isValidParticipantId(participantId)) {
    throw new Error(`Cannot resolve session token for invalid participant ID "${participantId}".`);
  }

  const existingToken = await getParticipantSessionToken(participantId);
  if (existingToken) {
    return {
      token: existingToken,
      tokenHash: hashSessionToken(existingToken),
      isExisting: true,
    };
  }

  const freshToken = generateSessionToken();
  return {
    token: freshToken,
    tokenHash: hashSessionToken(freshToken),
    isExisting: false,
  };
}
